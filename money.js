// The money book (replaces the owner's Excel "ניהול העסק"), the same as core/Money.kt on the
// phone: the day's takings (קופה = all that came in, חובות = debts paid back, on top), the
// balances (by hand) and the payments still to come off, business and private. One file in
// Drive (money.json, role=money) shared with the phone; merging keeps the newest of each record.

export const BUSINESS = 'business', PRIVATE = 'private';
export const SECTIONS = [
  { id: 'accounts', scope: BUSINESS, title: 'מצב חשבון', incoming: true },
  { id: 'fixed', scope: BUSINESS, title: 'הוצאות עסק קבועות', incoming: false },
  { id: 'cards', scope: BUSINESS, title: 'כרטיסי אשראי', incoming: false },
  { id: 'orders', scope: BUSINESS, title: 'הזמנות מספקים', incoming: false },
  { id: 'employee', scope: BUSINESS, title: 'הוצאות עובד', incoming: false },
  { id: 'private_income', scope: PRIVATE, title: 'הכנסות פרטיות', incoming: true },
  { id: 'private_expense', scope: PRIVATE, title: 'הוצאות פרטיות', incoming: false },
];
export const section = (id) => SECTIONS.find((s) => s.id === id);

// --- the file -------------------------------------------------------------------------------
export function fromJson(o) {
  const days = {}, items = {}, charges = {};
  for (const d of o?.days ?? []) days[d.date] = { register: null, debts: null, note: null, at: 0, ...d };
  for (const i of o?.items ?? []) items[i.id] = { amount: null, dueDay: null, note: null, link: null, every: 1, paidFor: null, quick: false, sort: 0, at: 0, ...i };
  for (const c of o?.charges ?? []) charges[`${c.link}|${c.date}|${c.amount}`] = c;
  const rates = {};
  for (const r of o?.rates ?? []) rates[r.group] = { vat: r.vat ?? 100, tax: r.tax ?? 100, at: r.at ?? 0 };
  // The phone's daily balances (its history): kept as they are (owner, 2026-12-05).
  const balances = {};
  for (const b of o?.balances ?? []) balances[b.date] = b;
  return { days, items, charges, rates, balances };
}
export const toJson = (b) => ({
  version: 1,
  days: Object.values(b.days).sort((x, y) => x.date.localeCompare(y.date)),
  charges: Object.values(b.charges).sort((x, y) => x.date.localeCompare(y.date)),
  rates: Object.entries(b.rates ?? {}).map(([group, r]) => ({ group, vat: r.vat, tax: r.tax, at: r.at })),
  balances: Object.values(b.balances ?? {}).sort((x, y) => x.date.localeCompare(y.date)),
  items: Object.values(b.items).sort((x, y) => x.sort - y.sort),
});

const newest = (a, b) => (!a ? b : !b ? a : (b.at ?? 0) > (a.at ?? 0) ? b : a);
export function merge(a, b) {
  const days = {}, items = {};
  for (const k of new Set([...Object.keys(a.days), ...Object.keys(b.days)])) days[k] = newest(a.days[k], b.days[k]);
  for (const k of new Set([...Object.keys(a.items), ...Object.keys(b.items)])) items[k] = newest(a.items[k], b.items[k]);
  const rates = {};
  for (const k of new Set([...Object.keys(a.rates ?? {}), ...Object.keys(b.rates ?? {})])) rates[k] = newest(a.rates?.[k], b.rates?.[k]);
  const balances = {};
  for (const k of new Set([...Object.keys(a.balances ?? {}), ...Object.keys(b.balances ?? {})])) balances[k] = newest(a.balances?.[k], b.balances?.[k]);
  return { days, items, charges: { ...a.charges, ...b.charges }, rates, balances };
}

export const liveDays = (b) => Object.values(b.days).filter((d) => !d.deleted && (d.register != null || d.debts != null || d.note)).sort((x, y) => x.date.localeCompare(y.date));
export const liveItems = (b) => Object.values(b.items).filter((i) => !i.deleted).sort((x, y) => x.sort - y.sort || x.title.localeCompare(y.title, 'he'));
export const dayTotal = (d) => (d.register ?? 0) + (d.debts ?? 0);

// --- dates (ISO strings, UTC arithmetic) -----------------------------------------------------
const DAY = 86400000;
const parse = (iso) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)));
export const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (s, n) => iso(new Date(parse(s).getTime() + n * DAY));
export const todayIso = () => { const t = new Date(); return iso(new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()))); };
/** The Sunday of the week (Sunday to Saturday, as in the Excel). */
export const weekStart = (s) => addDays(s, -parse(s).getUTCDay());
const monthEnd = (ym) => iso(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)));

// --- summaries ------------------------------------------------------------------------------
const totals = (days) => { const register = days.reduce((s, d) => s + (d.register ?? 0), 0), debts = days.reduce((s, d) => s + (d.debts ?? 0), 0); return { register, debts, total: register + debts }; };
export const month = (b, ym) => totals(liveDays(b).filter((d) => d.date.startsWith(ym)));

function byWeek(b) {
  const m = new Map();
  for (const d of liveDays(b)) { const w = weekStart(d.date); m.set(w, [...(m.get(w) ?? []), d]); }
  return m;
}
/** The weeks with days in month ym ('2026-11'), newest first. */
export function weeksOf(b, ym) {
  const all = byWeek(b), out = [];
  for (let s = weekStart(`${ym}-01`); s <= monthEnd(ym); s = addDays(s, 7)) out.push({ start: s, totals: totals(all.get(s) ?? []), days: all.get(s) ?? [] });
  return out.reverse();
}
/** The last n weeks up to today, oldest first. */
export function recentWeeks(b, today, n) {
  const all = byWeek(b), last = weekStart(today);
  return Array.from({ length: n }, (_, i) => addDays(last, -7 * (n - 1 - i))).map((s) => ({ start: s, totals: totals(all.get(s) ?? []), days: all.get(s) ?? [] }));
}
export const months = (b, today) => [...new Set([...liveDays(b).map((d) => d.date.slice(0, 7)), today.slice(0, 7)])].sort().reverse();

// --- balances -------------------------------------------------------------------------------
export const incoming = (b, scope) => liveItems(b).filter((i) => section(i.section)?.scope === scope && section(i.section).incoming).reduce((s, i) => s + (i.amount ?? 0), 0);

/** A linked payment's current cycle: this month, or this two-month period (ארנונה). */
export function cycle(item, today) {
  const y = +today.slice(0, 4), m = +today.slice(5, 7);
  if ((item.every ?? 1) < 2) { const ym = today.slice(0, 7); return [`${ym}-01`, monthEnd(ym)]; }
  const first = Math.floor((m - 1) / 2) * 2 + 1;
  return [`${y}-${String(first).padStart(2, '0')}-01`, monthEnd(`${y}-${String(first + 1).padStart(2, '0')}`)];
}
/** How far ahead the balance looks: every charge of the next 30 days comes off, each once (owner, 2026-11-28). */
export const HORIZON_DAYS = 30;
/** A payment's next charge from today on (today included); every two months in Jan, Mar, ...; null without a day. */
export function nextDue(item, today) {
  if (!item.dueDay) return null;
  let y = +today.slice(0, 4), m = +today.slice(5, 7);
  for (let k = 0; k < 26; k++) {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const date = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(Math.max(item.dueDay, 1), last)).padStart(2, '0')}`;
    if (((item.every ?? 1) < 2 || (m - 1) % 2 === 0) && date >= today) return date;
    m++; if (m > 12) { m = 1; y++; }
  }
  return null;
}
/** The charge "paid" refers to: the next charge's date, or this month without a charge day. */
export const cycleKey = (item, today) => nextDue(item, today) ?? today.slice(0, 7);
export const chargedByCard = (b, link, from, to) => Object.values(b.charges).some((c) => c.link === link && c.date >= from && c.date <= to);

/** 'hand' | 'invoice' | null, as Money.isPaid. paid(link, from, to): an invoice of the fixed expense in the cycle. */
export function isPaid(b, item, today, paid) {
  if (item.paidFor && item.paidFor === cycleKey(item, today)) return 'hand';
  if (!item.link) return null;
  const [from, to] = cycle(item, nextDue(item, today) ?? today);
  return paid(item.link, from, to) ? 'invoice' : null;
}

// --- the money reminder (upload/MoneyReminder.kt) --------------------------------------------
/** Whether a day has no takings (קופה) written yet; debts alone are not required. */
export const missing = (b, day) => { const d = b.days[day]; return !d || d.deleted || d.register == null; };
/** How many days back it looks. */
export const MISSING_BACK = 14;
/**
 * The days of the last two weeks (not today) without takings, newest first. shut: the dates the store
 * was closed on, by the holidays and the shifts (the server's "shutDays"; owner, 2026-12-26: someone in
 * a shift outweighs both); null when not known, then the Saturdays.
 */
export const missingDays = (b, today, shut = null) => {
  const off = (d) => (shut ? shut.includes(d) : parse(d).getUTCDay() === 6);
  return Array.from({ length: MISSING_BACK }, (_, i) => addDays(today, -(i + 1))).filter((d) => !off(d) && missing(b, d));
};
/** What the next charge comes to: computed for an auto payment (VAT), else its amount. auto(item, due) -> number | null. */
export function amountDue(item, today, auto) {
  if (!item.auto) return item.amount;
  const next = nextDue(item, today);
  const v = next && auto ? auto(item, next) : null;
  return v == null ? item.amount : Math.max(0, v);
}
export function remaining(b, item, today, paid, auto) {
  const next = nextDue(item, today);
  if (next && next > addDays(today, HORIZON_DAYS)) return 0;
  return isPaid(b, item, today, paid) ? 0 : amountDue(item, today, auto) ?? 0;
}
export const outgoing = (b, scope, today, paid, auto) => liveItems(b).filter((i) => section(i.section)?.scope === scope && !section(i.section).incoming).map((i) => [i, remaining(b, i, today, paid, auto)]);
export const balance = (b, scope, today, paid, auto) => incoming(b, scope) - outgoing(b, scope, today, paid, auto).reduce((s, [, r]) => s + r, 0);

// --- VAT (same as Money.kt) ----------------------------------------------------------------
export const AUTO_VAT = 'vat';
export const AUTO_INCOME_TAX = 'income_tax';
/** Kept with the rates: the income tax advance rate (percent, in .vat). */
export const ADVANCE_KEY = '__income_tax_advance';
export const advanceRate = (b) => b.rates?.[ADVANCE_KEY]?.vat ?? null;
/** [turnover without VAT of two months from 'YYYY-MM' (קופה only), forecast while running; complete]. */
export function turnover(b, from, today) {
  const y = +from.slice(0, 4), m = +from.slice(5, 7);
  const to = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const start = `${from}-01`, end = monthEnd(to);
  const net = liveDays(b).filter((d) => d.date >= start && d.date <= end && d.date <= today)
    .reduce((s, d) => { const r = +d.date.slice(0, 4) < 2025 ? 17 : 18; return s + (d.register ?? 0) * 100 / (100 + r); }, 0);
  return [net, today > end]; // so far only, no forecast
}
export const advance = (b, from, today) => { const r = advanceRate(b); return r == null ? null : turnover(b, from, today)[0] * r / 100; };
const VEHICLE = ['דלק', 'כביש 6', 'מנהרות הכרמל', 'איתוראן', 'ituran', 'חוצה ישראל', 'דרך ארץ', 'כרמלטון', 'חניה', 'מוסך', 'צמיגים'];
/** Common rates, to be checked with the accountant: a private car used for the business 2/3 VAT, 45% tax; the rest in full. */
export const defaultRate = (title, kind) => (kind === 'running' || (title && VEHICLE.some((v) => title.toLowerCase().includes(v.toLowerCase()))) ? { vat: 200 / 3, tax: 45 } : { vat: 100, tax: 100 });
export const rate = (b, title, kind) => (title && b.rates?.[title]) || defaultRate(title, kind);
/** The two months a VAT payment on due is for: the two before its month. Returns 'YYYY-MM' of the first. */
export function vatPeriodFor(due) {
  let y = +due.slice(0, 4), m = +due.slice(5, 7) - 2;
  if (m < 1) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, '0')}`;
}
const vatRate = (date) => (+date.slice(0, 4) < 2025 ? 17 : 18);
/** {from, to, sales, salesForecast, purchases, complete, payable}; purchases: [{groupTitle, kind, vat}] of the period's report. */
export function vat(b, from, purchases, today) {
  const y = +from.slice(0, 4), m = +from.slice(5, 7);
  const to = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const start = `${from}-01`, end = monthEnd(to);
  const days = liveDays(b).filter((d) => d.date >= start && d.date <= end && d.date <= today);
  const sales = days.reduce((s, d) => { const r = vatRate(d.date); return s + (d.register ?? 0) * r / (100 + r); }, 0);
  const complete = today > end;
  const salesForecast = sales; // so far only (owner, 2026-11-28): no forecast
  const input = purchases.reduce((s, p) => s + (p.vat ?? 0) * rate(b, p.groupTitle, p.kind).vat / 100, 0);
  const inputForecast = input;
  return { from, to, sales, salesForecast, purchasesSoFar: input, purchases: inputForecast, complete, payable: salesForecast - inputForecast };
}

/** The store's usual closing by the day of the week (cloud/stock/shifts.js CLOSES), in minutes. */
const CLOSES = [1200, 1200, 1200, 1200, 1260, 930, 1200];
/**
 * What was read of [day] from the register's system at [readAt] won't change any more (owner, 2027-01-01;
 * core/FinalDay.kt): the day was over, or the employees closed it ([closedAt], ms) from an hour before the
 * usual closing on, and it was read ten minutes after that. A close in the middle of the day isn't the day's.
 */
export function isFinal(day, closedAt, readAt) {
  if (!readAt) return false;
  const start = new Date(`${day}T00:00:00`), next = new Date(start);
  next.setDate(next.getDate() + 1);
  if (readAt >= +next) return true;
  const usual = new Date(start);
  usual.setMinutes(CLOSES[start.getDay()] - 60);
  return !!closedAt && closedAt >= +usual && readAt >= closedAt + 10 * 60e3;
}
