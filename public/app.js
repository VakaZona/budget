import { allocate, baseIncome, categories, goals, parseMoney, people, profiles } from './budget.js';

const $ = id => document.getElementById(id);
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2, minimumFractionDigits: 0 });
const percentages = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 2 });
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });
const months = Array.from({ length: 12 }, (_, index) => {
  const name = monthFormat.format(Date.UTC(2020, index, 1));
  return name[0].toUpperCase() + name.slice(1);
});

const money = cents => rubles.format(cents / 100);
const goalIds = Object.keys(goals);
const personIds = Object.keys(people);
const annualColumns = goalIds.flatMap(goal => personIds.map(id => ({ goal, person: id })));
const dialog = $('contribution-dialog');
const loginForm = $('login-form');
let person = null;
let period = '';
let currentPeriod = '';
let saving = false;
let pendingContribution;
let latestLoad = 0;

async function api(path, payload) {
  const options = payload === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Budget-Request': '1' },
    body: JSON.stringify(payload),
  };
  const response = await fetch('/api/' + path, options);
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== 'login') setPerson(null);
    throw new Error(data.error);
  }
  return data;
}

function renderPage() {
  const page = location.hash === '#savings' ? 'savings' : 'calculator';
  for (const id of ['calculator', 'savings']) $(id).hidden = !person || id !== page;
  document.querySelectorAll('[data-page]').forEach(link => {
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (person && page === 'savings') void loadSavings();
}

function setPerson(id) {
  latestLoad++;
  person = id;
  $('startup').hidden = true;
  $('login').hidden = Boolean(id);
  $('account').hidden = !id;
  $('navigation').hidden = !id;
  $('person-name').textContent = people[id] ?? '';
  loginForm.reset();
  if (!id) {
    if (dialog.open) dialog.close();
    $('reports').hidden = true;
    $('goal-cards').replaceChildren();
    $('history-content').replaceChildren();
    $('annual-rows').replaceChildren();
    $('annual-total').replaceChildren();
    $('annual-summary').textContent = '';
    $('savings-status').textContent = '';
    $('contributor').textContent = '';
    $('add-contribution').disabled = true;
    period = '';
    currentPeriod = '';
  }
  renderPage();
}

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = loginForm.querySelector('button');
  button.disabled = true;
  $('login-status').textContent = '';
  try {
    const data = await api('login', { pin: $('pin').value });
    setPerson(data.person);
  } catch (error) {
    $('login-status').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$('logout').addEventListener('click', async () => {
  $('logout').disabled = true;
  try {
    await api('logout', {});
    setPerson(null);
  } catch (error) {
    const status = $('savings').hidden ? $('calculator-status') : $('savings-status');
    status.textContent = error.message;
  } finally {
    $('logout').disabled = false;
  }
});
window.addEventListener('hashchange', renderPage);

function renderCalculator() {
  const cents = parseMoney($('income').value);
  const profile = document.querySelector('input[name="profile"]:checked').value;
  $('income').setAttribute('aria-invalid', String(cents === null));
  $('calculator-status').textContent = cents === null ? 'Введите сумму дохода в рублях.' : '';
  $('income-total').textContent = cents === null ? '—' : money(cents);
  const amounts = cents === null ? [] : allocate(cents, profile);
  $('allocation-rows').innerHTML = categories.map((name, index) => {
    const rate = percentages.format(profiles[profile].allocations[index] / baseIncome);
    return `<tr><th scope="row">${name}</th><td>${rate}</td><td>${amounts.length ? money(amounts[index]) : '—'}</td></tr>`;
  }).join('');
}
$('income').addEventListener('input', renderCalculator);
document.querySelectorAll('input[name="profile"]').forEach(input => input.addEventListener('change', renderCalculator));
renderCalculator();

function renderSavings(data) {
  period = data.period;
  currentPeriod = data.currentPeriod;
  const [year, month] = period.split('-');
  $('history-year').replaceChildren(...data.years.map(value => new Option(value, value)));
  $('history-year').value = year;
  $('history-month').value = month;
  $('goal-cards').innerHTML = goalIds.map(id => {
    const goal = goals[id];
    return `<article class="goal-card ${id}">
      <span class="goal-icon" aria-hidden="true">${goal.icon}</span>
      <h2>${goal.title}</h2><strong>${money(data.totals[id] ?? 0)}</strong>
      <p>Накоплено за всё время</p>
    </article>`;
  }).join('');

  const date = new Intl.DateTimeFormat('ru-RU', { year: 'numeric', month: 'short', day: 'numeric', timeZone: data.timeZone });
  $('history-content').innerHTML = data.history.length ? `
    <div class="table-scroll"><table class="history-table">
      <thead><tr><th scope="col">Дата</th><th scope="col">Кто внёс</th><th scope="col">Категория</th><th scope="col">Сумма</th></tr></thead>
      <tbody>${data.history.map(row => `<tr><td>${date.format(new Date(row.created_at))}</td><td>${people[row.person]}</td><td>${goals[row.goal].title}</td><td>${money(row.cents)}</td></tr>`).join('')}</tbody>
    </table></div>` : '<p class="empty">В этом месяце пока нет пополнений.</p>';

  const sums = new Map(data.annual.map(row => [`${row.month}-${row.goal}-${row.person}`, row.cents]));
  const totals = annualColumns.map(() => 0);
  const cells = values => values.map(value => `<td>${value ? money(value) : '—'}</td>`).join('');
  $('annual-rows').innerHTML = months.map((name, index) => {
    const number = String(index + 1).padStart(2, '0');
    const values = annualColumns.map(column => sums.get(`${number}-${column.goal}-${column.person}`) ?? 0);
    values.forEach((value, i) => { totals[i] += value; });
    return `<tr><th scope="row">${name}</th>${cells([...values, values.reduce((a, b) => a + b, 0)])}</tr>`;
  }).join('');
  $('annual-total').innerHTML = `<tr><th scope="row">Итого</th>${cells([...totals, totals.reduce((a, b) => a + b, 0)])}</tr>`;
  $('annual-title').textContent = `Итоги за ${year} год`;
  const byPerson = personIds.map(id => {
    const total = annualColumns.reduce((sum, column, index) => column.person === id ? sum + totals[index] : sum, 0);
    return `${people[id]} ${money(total)}`;
  });
  $('annual-summary').textContent = `Всего за год внесли · ${byPerson.join(' · ')}`;
  $('reports').hidden = false;
  $('add-contribution').disabled = false;
}

async function loadSavings(nextPeriod = period, message = '') {
  const load = ++latestLoad;
  $('savings-status').textContent = 'Загружаем накопления…';
  try {
    const data = await api('savings' + (nextPeriod ? `?period=${encodeURIComponent(nextPeriod)}` : ''));
    if (load !== latestLoad) return;
    renderSavings(data);
    $('savings-status').textContent = message;
  } catch (error) {
    if (load !== latestLoad) return;
    if (period) {
      [$('history-year').value, $('history-month').value] = period.split('-');
    }
    $('savings-status').textContent = error.message;
  }
}

$('history-month').replaceChildren(...months.map((name, index) => new Option(name, String(index + 1).padStart(2, '0'))));
const annualHead = $('annual-head');
annualHead.insertAdjacentHTML('beforebegin', `<colgroup span="1"></colgroup>${goalIds.map(() => `<colgroup span="${personIds.length}"></colgroup>`).join('')}<colgroup span="1"></colgroup>`);
annualHead.innerHTML = `
  <tr><th scope="col" rowspan="2">Месяц</th>${goalIds.map(id => `<th scope="colgroup" colspan="${personIds.length}">${goals[id].reportTitle}</th>`).join('')}<th scope="col" rowspan="2">Общий итог</th></tr>
  <tr>${annualColumns.map(column => `<th scope="col">${people[column.person]}</th>`).join('')}</tr>
`;
for (const control of [$('history-month'), $('history-year')]) {
  control.addEventListener('change', () => loadSavings(`${$('history-year').value}-${$('history-month').value}`));
}
$('contribution-goal').replaceChildren(...goalIds.map(id => new Option(goals[id].title, id)));
$('add-contribution').addEventListener('click', () => {
  const [year, month] = currentPeriod.split('-');
  $('contributor').textContent = `${people[person]} · ${months[Number(month) - 1]} ${year}`;
  $('contribution-status').textContent = '';
  $('contribution-form').reset();
  pendingContribution = undefined;
  dialog.showModal();
  $('contribution-amount').focus();
});
$('close-dialog').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });

$('contribution-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (saving) return;
  const amount = parseMoney($('contribution-amount').value);
  const goal = $('contribution-goal').value;
  if (!amount) {
    $('contribution-status').textContent = 'Введите сумму больше нуля с точностью до копеек.';
    return;
  }
  if (pendingContribution?.goal !== goal || pendingContribution?.amount !== amount) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const requestId = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
    pendingContribution = { goal, amount, requestId };
  }
  saving = true;
  $('contribution-status').textContent = '';
  for (const control of $('contribution-form').elements) control.disabled = true;
  try {
    const result = await api('contributions', pendingContribution);
    dialog.close();
    await loadSavings(result.period, 'Пополнение сохранено.');
  } catch (error) {
    $('contribution-status').textContent = error.message;
  } finally {
    saving = false;
    for (const control of $('contribution-form').elements) control.disabled = false;
  }
});

api('session').then(data => setPerson(data.person)).catch(error => {
  $('startup').textContent = `Не удалось загрузить бюджет. ${error.message}`;
});
