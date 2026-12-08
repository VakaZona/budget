import { allocate, baseIncome, categories, goals, parseMoney, people, profiles } from './budget.js';

const $ = id => document.getElementById(id);
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2, minimumFractionDigits: 0 });
const rubleNumbers = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const percentages = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 2 });
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });
const months = Array.from({ length: 12 }, (_, index) => {
  const name = monthFormat.format(Date.UTC(2020, index, 1));
  return name[0].toUpperCase() + name.slice(1);
});

const money = cents => rubles.format(cents / 100);
const escapeText = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const goalIds = Object.keys(goals);
const personIds = Object.keys(people);
const annualColumns = goalIds.flatMap(goal => personIds.map(id => ({ goal, person: id })));
const annualGoal = $('annual-goal');
const annualYear = $('annual-year');
const historyYear = $('history-year');
const historyMonth = $('history-month');
const dialog = $('contribution-dialog');
const deleteDialog = $('delete-dialog');
const loginForm = $('login-form');
const expenseComment = $('expense-comment');
let person = null;
let period = '';
let currentPeriod = '';
let saving = false;
let pendingContribution;
let latestLoad = 0;
let annualReport = null;
let deleting = false;
let selectedContribution;
let operationKind = 'deposit';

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
    if (deleteDialog.open) deleteDialog.close();
    $('reports').hidden = true;
    $('goal-cards').replaceChildren();
    $('history-content').replaceChildren();
    $('annual-rows').replaceChildren();
    $('annual-total').replaceChildren();
    $('annual-compact-rows').replaceChildren();
    $('annual-compact-total').replaceChildren();
    $('annual-summary').replaceChildren();
    annualReport = null;
    annualGoal.value = 'all';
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

const sum = values => values.reduce((total, value) => total + value, 0);

function annualRow(label, values, format = money) {
  const cells = [...values, sum(values)].map(value => `<td>${value ? format(value) : '—'}</td>`).join('');
  return `<tr><th scope="row">${label}</th>${cells}</tr>`;
}

function totalsByPerson(values, goal = 'all') {
  return personIds.map(id => sum(values.filter((_, index) => {
    const column = annualColumns[index];
    return column.person === id && (goal === 'all' || column.goal === goal);
  })));
}

function renderCompactAnnual() {
  if (!annualReport) return;
  const format = cents => rubleNumbers.format(cents / 100);
  $('annual-compact-rows').innerHTML = annualReport.rows.map((values, index) =>
    annualRow(months[index], totalsByPerson(values, annualGoal.value), format)
  ).join('');
  $('annual-compact-total').innerHTML = annualRow('Итого', totalsByPerson(annualReport.totals, annualGoal.value), format);
}

function renderSavings(data) {
  period = data.period;
  currentPeriod = data.currentPeriod;
  const [year, month] = period.split('-');
  historyYear.replaceChildren(...data.years.map(value => new Option(value, value)));
  annualYear.replaceChildren(...data.years.map(value => new Option(`Итоги за ${value} год`, value)));
  historyYear.value = annualYear.value = year;
  historyMonth.value = month;
  $('goal-cards').innerHTML = goalIds.map(id => {
    const goal = goals[id];
    const balance = data.totals[id] ?? 0;
    return `<article class="goal-card ${id}">
      <span class="goal-icon" aria-hidden="true">${goal.icon}</span>
      <div class="goal-details"><h2>${goal.title}</h2><p>Остаток</p></div>
      <div class="goal-amount">
        <strong>${money(balance)}</strong>
        <button class="spend-button" type="button" data-expense-goal="${id}" aria-label="Списать: ${goal.title}" ${balance <= 0 ? 'disabled' : ''}>Списать</button>
      </div>
    </article>`;
  }).join('');

  const date = new Intl.DateTimeFormat('ru-RU', { year: 'numeric', month: 'short', day: 'numeric', timeZone: data.timeZone });
  $('history-content').innerHTML = data.history.length ? `
    <table class="history-table">
      <thead><tr><th scope="col" class="history-date">Дата</th><th scope="col" class="history-person">Кто</th><th scope="col">Операция</th><th scope="col">Сумма</th></tr></thead>
      <tbody>${data.history.map(row => {
        const day = date.format(new Date(row.created_at));
        const name = people[row.person];
        const title = goals[row.goal].title;
        const expense = row.kind === 'expense';
        const type = expense ? 'Расход' : 'Пополнение';
        const amount = expense ? `−${money(row.cents)}` : `+${money(row.cents)}`;
        const comment = expense ? `<span class="history-comment">${escapeText(row.comment)}</span>` : '';
        const amountClass = row.deleted_at ? 'deleted-amount' : expense ? 'expense-amount' : '';
        const action = row.deleted_at ? '<span class="deleted-status">Удалена</span>' : row.person === person ?
          `<button class="delete-entry" type="button" data-delete-id="${row.id}" data-details="${type} · ${title} · ${amount} · ${day}" aria-label="Удалить запись: ${title}, ${amount}, ${day}">Удалить</button>` : '';
        return `<tr><td class="history-date">${day}</td><td class="history-person">${name}</td><td><span class="history-type">${type}</span>${title}${comment}<span class="history-meta">${name} · ${day}</span></td><td><span class="${amountClass}">${amount}</span>${action}</td></tr>`;
      }).join('')}</tbody>
    </table>` : '<p class="empty">В этом месяце пока нет операций.</p>';

  const sums = new Map(data.annual.map(row => [`${row.month}-${row.goal}-${row.person}`, row.cents]));
  const totals = annualColumns.map(() => 0);
  const rows = months.map((_, index) => {
    const number = String(index + 1).padStart(2, '0');
    const values = annualColumns.map(column => sums.get(`${number}-${column.goal}-${column.person}`) ?? 0);
    values.forEach((value, i) => { totals[i] += value; });
    return values;
  });
  annualReport = { rows, totals };
  $('annual-rows').innerHTML = rows.map((values, index) => annualRow(months[index], values)).join('');
  $('annual-total').innerHTML = annualRow('Итого', totals);
  $('annual-title').setAttribute('aria-label', `Итоги за ${year} год`);
  $('annual-summary').innerHTML = totalsByPerson(totals).map((value, index) =>
    `<p><span>Взносы · ${people[personIds[index]]}</span><strong>${money(value)}</strong></p>`
  ).join('') + `<p class="annual-expenses"><span>Потрачено за год</span><strong>${money(data.annualExpenses ?? 0)}</strong></p>`;
  renderCompactAnnual();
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
      const [year, month] = period.split('-');
      historyYear.value = annualYear.value = year;
      historyMonth.value = month;
    }
    $('savings-status').textContent = error.message;
  }
}

historyMonth.replaceChildren(...months.map((name, index) => new Option(name, String(index + 1).padStart(2, '0'))));
annualGoal.replaceChildren(new Option('Все категории', 'all'), ...goalIds.map(id => new Option(goals[id].reportTitle, id)));
annualGoal.addEventListener('change', renderCompactAnnual);
const annualHead = $('annual-head');
annualHead.insertAdjacentHTML('beforebegin', `<colgroup span="1"></colgroup>${goalIds.map(() => `<colgroup span="${personIds.length}"></colgroup>`).join('')}<colgroup span="1"></colgroup>`);
annualHead.innerHTML = `
  <tr><th scope="col" rowspan="2">Месяц</th>${goalIds.map(id => `<th scope="colgroup" colspan="${personIds.length}">${goals[id].reportTitle}</th>`).join('')}<th scope="col" rowspan="2">Общий итог</th></tr>
  <tr>${annualColumns.map(column => `<th scope="col">${people[column.person]}</th>`).join('')}</tr>
`;
function selectReportPeriod(year) {
  historyYear.value = annualYear.value = year;
  void loadSavings(`${year}-${historyMonth.value}`);
}
historyMonth.addEventListener('change', () => selectReportPeriod(historyYear.value));
historyYear.addEventListener('change', () => selectReportPeriod(historyYear.value));
annualYear.addEventListener('change', () => selectReportPeriod(annualYear.value));
$('contribution-goal').replaceChildren(...goalIds.map(id => new Option(goals[id].title, id)));
function openOperation(kind, goal) {
  if (saving) return;
  operationKind = kind;
  const expense = kind === 'expense';
  const [year, month] = currentPeriod.split('-');
  $('contributor').textContent = `${people[person]} · ${months[Number(month) - 1]} ${year}`;
  $('contribution-status').textContent = '';
  $('contribution-form').reset();
  $('dialog-title').textContent = expense ? 'Списать из накоплений' : 'Новое пополнение';
  $('save-contribution').textContent = expense ? 'Записать расход' : 'Сохранить пополнение';
  $('expense-details').hidden = !expense;
  expenseComment.required = expense;
  if (goal) $('contribution-goal').value = goal;
  pendingContribution = undefined;
  dialog.showModal();
}
$('add-contribution').addEventListener('click', () => openOperation('deposit'));
$('goal-cards').addEventListener('click', event => {
  const button = event.target.closest('button[data-expense-goal]');
  if (button) openOperation('expense', button.dataset.expenseGoal);
});
$('close-dialog').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });

$('history-content').addEventListener('click', event => {
  const button = event.target.closest('button[data-delete-id]');
  if (!button || deleting) return;
  selectedContribution = Number(button.dataset.deleteId);
  $('delete-details').textContent = button.dataset.details;
  $('delete-status').textContent = '';
  deleteDialog.showModal();
});
$('cancel-delete').addEventListener('click', () => deleteDialog.close());
deleteDialog.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });

$('delete-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (deleting) return;
  deleting = true;
  $('cancel-delete').disabled = $('confirm-delete').disabled = true;
  $('delete-status').textContent = '';
  try {
    await api('contributions/delete', { id: selectedContribution });
    deleteDialog.close();
    await loadSavings(period, 'Запись удалена.');
  } catch (error) {
    $('delete-status').textContent = error.message;
  } finally {
    deleting = false;
    $('cancel-delete').disabled = $('confirm-delete').disabled = false;
  }
});

$('contribution-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (saving) return;
  const amount = parseMoney($('contribution-amount').value);
  const goal = $('contribution-goal').value;
  const kind = operationKind;
  const comment = kind === 'expense' ? expenseComment.value.trim() : '';
  if (!amount) {
    $('contribution-status').textContent = 'Введите сумму больше нуля с точностью до копеек.';
    return;
  }
  if (kind === 'expense' && !comment) {
    $('contribution-status').textContent = 'Укажи, на что потратили деньги.';
    expenseComment.focus();
    return;
  }
  if (pendingContribution?.goal !== goal || pendingContribution?.amount !== amount || pendingContribution?.comment !== comment) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const requestId = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
    pendingContribution = { goal, amount, kind, comment, requestId };
  }
  saving = true;
  $('contribution-status').textContent = '';
  for (const control of $('contribution-form').elements) control.disabled = true;
  try {
    const result = await api('contributions', pendingContribution);
    dialog.close();
    await loadSavings(result.period, kind === 'expense' ? 'Расход записан.' : 'Пополнение сохранено.');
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
