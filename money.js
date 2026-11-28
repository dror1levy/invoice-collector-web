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
  for (const i of o?.items ?? []) items[i.id] = { amount: null, dueDay: null, note: null, link: null, every: 1, paidFor: null, sort: 0, at: 0, ...i };
  for (const c of o?.charges ?? []) charges[`${c.link}|${c.date}|${c.amount}`] = c;
  return { days, items, charges };
}
export const toJson = (b) => ({
  version: 1,
  days: Object.values(b.days).sort((x, y) => x.date.localeCompare(y.date)),
  charges: Object.values(b.charges).sort((x, y) => x.date.localeCompare(y.date)),
  items: Object.values(b.items).sort((x, y) => x.sort - y.sort),
});

const newest = (a, b) => (!a ? b : !b ? a : (b.at ?? 0) > (a.at ?? 0) ? b : a);
export function merge(a, b) {
  const days = {}, items = {};
  for (const k of new Set([...Object.keys(a.days), ...Object.keys(b.days)])) days[k] = newest(a.days[k], b.days[k]);
  for (const k of new Set([...Object.keys(a.items), ...Object.keys(b.items)])) items[k] = newest(a.items[k], b.items[k]);
  return { days, items, charges: { ...a.charges, ...b.charges } };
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
export const cycleKey = (item, today) => cycle(item, today)[0].slice(0, 7);
export const chargedByCard = (b, link, from, to) => Object.values(b.charges).some((c) => c.link === link && c.date >= from && c.date <= to);

/** 'hand' | 'invoice' | 'card' | null. paid(link, from, to): an invoice of the fixed expense in the cycle. */
export function isPaid(b, item, today, paid) {
  if (item.paidFor && item.paidFor === cycleKey(item, today)) return 'hand';
  if (!item.link) return null;
  const [from, to] = cycle(item, today);
  if (paid(item.link, from, to)) return 'invoice';
  return chargedByCard(b, item.link, from, to) ? 'card' : null;
}
export const remaining = (b, item, today, paid) => (isPaid(b, item, today, paid) ? 0 : item.amount ?? 0);
export const outgoing = (b, scope, today, paid) => liveItems(b).filter((i) => section(i.section)?.scope === scope && !section(i.section).incoming).map((i) => [i, remaining(b, i, today, paid)]);
export const balance = (b, scope, today, paid) => incoming(b, scope) - outgoing(b, scope, today, paid).reduce((s, [, r]) => s + r, 0);
