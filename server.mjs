import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { people, goals } from './public/budget.js';

const pins = { anya: process.env.ANYA_PIN ?? '', valera: process.env.VALERA_PIN ?? '' };
if (Object.values(pins).some(pin => !/^\d{6}$/.test(pin)) || pins.anya === pins.valera) {
  throw new Error('ANYA_PIN and VALERA_PIN must be different six-digit strings.');
}

const db = new DatabaseSync('/data/contributions.sqlite');
db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; BEGIN IMMEDIATE;');
try {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version === 0) {
    const previousTable = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'contributions'").get();
    if (previousTable) db.exec('ALTER TABLE contributions RENAME TO contributions_legacy;');
    db.exec(`
      CREATE TABLE contributions (
        id INTEGER PRIMARY KEY,
        request_id TEXT UNIQUE NOT NULL,
        goal TEXT NOT NULL CHECK (goal IN ('travel', 'home', 'improvements')),
        person TEXT NOT NULL CHECK (person IN ('anya', 'valera')),
        cents INTEGER NOT NULL CHECK (cents BETWEEN 1 AND 99999999999),
        period TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    if (previousTable) {
      db.exec(`
        INSERT INTO contributions (id, request_id, goal, person, cents, period, created_at)
        SELECT id, request_id, goal, person, cents, period, created_at FROM contributions_legacy;
        DROP TABLE contributions_legacy;
      `);
    }
    db.exec('CREATE INDEX contributions_period ON contributions(period, id);');
  }
  if (version < 2) db.exec('ALTER TABLE contributions ADD COLUMN deleted_at TEXT;');
  if (version < 3) {
    db.exec(`
      ALTER TABLE contributions ADD COLUMN kind TEXT NOT NULL DEFAULT 'deposit' CHECK (kind IN ('deposit', 'expense'));
      ALTER TABLE contributions ADD COLUMN comment TEXT NOT NULL DEFAULT ''
        CHECK (kind = 'deposit' OR length(trim(comment)) BETWEEN 1 AND 300);
      CREATE VIEW goal_balances AS
        SELECT goal, SUM(CASE kind WHEN 'expense' THEN -cents ELSE cents END) AS cents
        FROM contributions WHERE deleted_at IS NULL GROUP BY goal;
      PRAGMA user_version = 3;
    `);
  }
  db.exec('COMMIT;');
} catch (error) {
  db.exec('ROLLBACK;');
  throw error;
}

const queries = {
  totals: db.prepare('SELECT goal, cents FROM goal_balances'),
  years: db.prepare('SELECT DISTINCT substr(period, 1, 4) AS year FROM contributions ORDER BY year DESC'),
  history: db.prepare('SELECT id, goal, person, cents, kind, comment, created_at, deleted_at FROM contributions WHERE period = ? ORDER BY id DESC'),
  annual: db.prepare(`SELECT substr(period, 6, 2) AS month, goal, person, SUM(cents) AS cents
    FROM contributions WHERE period BETWEEN ? AND ? AND kind = 'deposit' AND deleted_at IS NULL GROUP BY month, goal, person`),
  annualExpenses: db.prepare(`SELECT COALESCE(SUM(cents), 0) AS cents FROM contributions
    WHERE period BETWEEN ? AND ? AND kind = 'expense' AND deleted_at IS NULL`),
  insert: db.prepare(`INSERT INTO contributions (request_id, goal, person, cents, period, created_at, kind, comment)
    SELECT $requestId, $goal, $person, $amount, $period, $createdAt, $kind, $comment
    WHERE $kind = 'deposit' OR $amount <= COALESCE((SELECT cents FROM goal_balances WHERE goal = $goal), 0)
    ON CONFLICT(request_id) DO NOTHING`),
  existing: db.prepare('SELECT goal, person, cents, kind, comment, period FROM contributions WHERE request_id = ?'),
  owned: db.prepare('SELECT 1 FROM contributions WHERE id = ? AND person = ?'),
  markDeleted: db.prepare(`UPDATE contributions SET deleted_at = COALESCE(deleted_at, ?)
    WHERE id = ? AND person = ? AND (deleted_at IS NOT NULL OR kind = 'expense' OR
      cents <= (SELECT cents FROM goal_balances WHERE goal = contributions.goal))`),
};

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/budget.js', ['budget.js', 'text/javascript; charset=utf-8']],
].map(([path, [file, type]]) => [path, { type, content: readFileSync(new URL(`./public/${file}`, import.meta.url)) }]));

const sessions = new Map();
const sessionDuration = 7 * 24 * 60 * 60 * 1000;
const loginWindow = 15 * 60 * 1000;
const failedLogins = new Map();
let processFailures = [];
const timeZone = process.env.TZ ?? 'Asia/Barnaul';
const periodFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone, year: 'numeric', month: '2-digit',
});

setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions) if (session.expires <= now) sessions.delete(token);
  for (const [address, attempts] of failedLogins) {
    const recent = attempts.filter(time => now - time < loginWindow);
    if (recent.length) failedLogins.set(address, recent);
    else failedLogins.delete(address);
  }
}, 60_000).unref();

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function sessionCookie(token, age) {
  const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  return `budget_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
}

async function body(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, 'Ожидается запрос в формате JSON.');
  }
  let raw = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 2048) throw new RequestError(413, 'Запрос слишком большой.');
  }
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // The response below also covers invalid JSON syntax.
  }
  throw new RequestError(400, 'Не удалось прочитать запрос.');
}

function login(request, response, pin, oldToken) {
  const now = Date.now();
  const address = request.socket.remoteAddress;
  const recent = (failedLogins.get(address) ?? []).filter(time => now - time < loginWindow);
  processFailures = processFailures.filter(time => now - time < loginWindow);
  if (recent.length >= 8 || processFailures.length >= 25) {
    throw new RequestError(429, 'Слишком много попыток. Попробуйте через 15 минут.');
  }

  let person;
  if (typeof pin === 'string' && /^\d{6}$/.test(pin)) {
    const supplied = Buffer.from(pin);
    for (const [id, expected] of Object.entries(pins)) {
      if (timingSafeEqual(supplied, Buffer.from(expected))) person = id;
    }
  }
  if (!person) {
    failedLogins.set(address, [...recent, now]);
    processFailures.push(now);
    throw new RequestError(401, 'Неверный код доступа.');
  }

  failedLogins.delete(address);
  sessions.delete(oldToken);
  const token = randomBytes(32).toString('hex');
  sessions.set(token, { person, expires: now + sessionDuration });
  response.setHeader('Set-Cookie', sessionCookie(token, sessionDuration / 1000));
  send(response, 200, { person });
}

async function handle(request, response) {
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  const method = request.method;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if ((method === 'GET' || method === 'HEAD') && assets.has(path)) {
    const { type, content } = assets.get(path);
    response.writeHead(200, { 'Content-Type': type });
    response.end(method === 'HEAD' ? undefined : content);
    return;
  }
  if (!path.startsWith('/api/')) throw new RequestError(404, 'Страница не найдена.');
  if (method === 'POST' && request.headers['x-budget-request'] !== '1') {
    throw new RequestError(403, 'Запрос отклонён.');
  }

  const token = /(?:^|; *)budget_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie ?? '')?.[1];
  const session = sessions.get(token);
  const person = session?.expires > Date.now() ? session.person : null;
  if (method === 'GET' && path === '/api/session') return send(response, 200, { person });
  if (method === 'POST' && path === '/api/login') {
    const { pin } = await body(request);
    return login(request, response, pin, token);
  }
  if (!person) throw new RequestError(401, 'Войдите, чтобы продолжить.');
  if (method === 'POST' && path === '/api/logout') {
    sessions.delete(token);
    response.setHeader('Set-Cookie', sessionCookie('', 0));
    return send(response, 200, {});
  }

  const now = new Date();
  const currentPeriod = periodFormat.format(now);
  if (method === 'GET' && path === '/api/savings') {
    const period = url.searchParams.get('period') ?? currentPeriod;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new RequestError(400, 'Выберите месяц.');
    const year = period.slice(0, 4);
    const years = [...new Set([currentPeriod.slice(0, 4), ...queries.years.all().map(row => row.year)])];
    const annualRange = [`${year}-01`, `${year}-12`];
    return send(response, 200, {
      period, currentPeriod, years, timeZone,
      totals: Object.fromEntries(queries.totals.all().map(row => [row.goal, row.cents])),
      history: queries.history.all(period),
      annual: queries.annual.all(...annualRange),
      annualExpenses: queries.annualExpenses.get(...annualRange).cents,
    });
  }

  if (method === 'POST' && path === '/api/contributions') {
    const { goal, amount, requestId, kind = 'deposit', comment: rawComment = '' } = await body(request);
    if (typeof goal !== 'string' || !Object.hasOwn(goals, goal) || !Number.isSafeInteger(amount) ||
        amount < 1 || amount > 99_999_999_999 || typeof requestId !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId)) {
      throw new RequestError(400, 'Проверьте категорию и сумму операции.');
    }
    if (kind !== 'deposit' && kind !== 'expense') throw new RequestError(400, 'Выберите тип операции.');
    const comment = typeof rawComment === 'string' ? rawComment.trim() : '';
    if (kind === 'expense' && (!comment || comment.length > 300 || comment.includes('\0'))) {
      throw new RequestError(400, 'Добавьте комментарий длиной до 300 символов.');
    }
    const savedComment = kind === 'expense' ? comment : '';
    const result = queries.insert.run({ requestId, goal, person, amount, period: currentPeriod, createdAt: now.toISOString(), kind, comment: savedComment });
    if (!result.changes) {
      const existing = queries.existing.get(requestId);
      if (!existing) throw new RequestError(409, 'В этой категории недостаточно средств.');
      if (existing.person !== person || existing.goal !== goal || existing.cents !== amount ||
          existing.kind !== kind || existing.comment !== savedComment) {
        throw new RequestError(409, 'Запрос уже использован для другой операции.');
      }
      return send(response, 200, { period: existing.period });
    }
    return send(response, 201, { period: currentPeriod });
  }

  if (method === 'POST' && path === '/api/contributions/delete') {
    const { id } = await body(request);
    if (!Number.isSafeInteger(id) || id < 1) throw new RequestError(400, 'Проверьте номер записи.');
    if (!queries.markDeleted.run(now.toISOString(), id, person).changes) {
      if (!queries.owned.get(id, person)) throw new RequestError(404, 'Запись не найдена среди ваших операций.');
      throw new RequestError(409, 'Удаление сделает остаток по категории отрицательным.');
    }
    return send(response, 200, {});
  }

  throw new RequestError(404, 'Страница не найдена.');
}

createServer((request, response) => {
  handle(request, response).catch(error => {
    if (response.destroyed) return;
    if (error instanceof RequestError) return send(response, error.status, { error: error.message });
    console.error(error);
    send(response, 500, { error: 'Ошибка сервера. Попробуйте ещё раз.' });
  });
}).listen(3000, '0.0.0.0', () => console.log(`Budget server ready for ${Object.values(people).join(' / ')}`));
