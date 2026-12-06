export const people = { anya: 'Аня', valera: 'Валера' };
export const goals = {
  travel: { title: 'На путешествия', reportTitle: 'Путешествия', icon: '✳' },
  home: { title: 'На дом / квартиру', reportTitle: 'Дом / квартира', icon: '⌂' },
  improvements: { title: 'На домашние улучшения', reportTitle: 'Домашние улучшения', icon: '⚒' },
};
export const categories = [
  'Подушка',
  'Хотелки',
  'Долги',
  goals.improvements.title,
  'Траты на месяц',
  goals.travel.title,
  goals.home.title,
];
export const profiles = {
  debt: { title: 'С долгами', allocations: [22500, 10000, 30000, 5000, 37500, 15000, 30000] },
  clear: { title: 'Без долгов', allocations: [33000, 15000, 0, 5000, 49500, 17500, 30000] },
};
export const baseIncome = 150_000;
const maxCents = 99_999_999_999;

export function parseMoney(value) {
  const match = /^([0-9]{1,9})(?:[,.]([0-9]{1,2}))?$/.exec(value.trim().replace(/[ \u00a0\u202f]/g, ''));
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents <= maxCents ? cents : null;
}

export function allocate(cents, profile) {
  const shares = profiles[profile].allocations.map((amount, index) => {
    const weighted = cents * amount;
    return { index, cents: Math.floor(weighted / baseIncome), remainder: weighted % baseIncome };
  });
  const unallocated = cents - shares.reduce((sum, share) => sum + share.cents, 0);
  const byRemainder = [...shares].sort((a, b) => b.remainder - a.remainder);
  for (const share of byRemainder.slice(0, unallocated)) share.cents++;
  return shares.map(share => share.cents);
}
