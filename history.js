// A supplier's orders, all of them (owner, 2027-01-01), as the phone's core/OrderHistory.kt: what was
// ordered, what came of it and what goes missing. Pure functions over the goods receipt (receiving.js).
import { dayOf, gotOf, receiving } from './receiving.js?v=211';
import { normalize } from './orders.js?v=211';

/** An order is on its way this long; one nobody marked since is not known to have come. */
const ON_WAY_DAYS = 14;
const round2 = (x) => Math.round(x * 100) / 100;
const sum = (list) => round2(list.reduce((t, x) => t + (x ?? 0), 0));

/** How many came of a row: what was marked, else (none of what the supplier was out of) what the invoice says; null: not known. */
export const cameOf = (d, x) => (x.settled === 'arrived' && x.ordered != null ? x.ordered : d.came ? x.arrived : x.absent ? gotOf(x, false) : x.unsure ? null : x.billed);
/** How many of a row didn't come: of what was ordered, or for one that wasn't, of what was charged. */
export const missingOf = (d, x) => {
  const due = x.line ? x.ordered : x.billed, got = cameOf(d, x);
  return due != null && got != null && got < due ? round2(due - got) : 0;
};

/** What became of a delivery: {kind: 'way' | 'short' | 'full' | 'billed' | 'unknown', n}; 'billed': nobody marked it, the invoice has it all. */
export function outcomeOf(d, now = Date.now()) {
  const billed = d.invoices.length > 0, n = sum(d.rows.map((x) => missingOf(d, x)));
  const told = d.came || billed || d.rows.some((x) => x.settled === 'arrived' || x.absent);
  if (!d.came && !d.closed && d.day >= dayOf(now - ON_WAY_DAYS * 864e5) && !d.rows.every((x) => x.settled)) return { kind: 'way', n: null };
  if (!told || d.rows.every((x) => cameOf(d, x) == null)) return { kind: 'unknown', n: null };
  if (n) return { kind: 'short', n };
  return { kind: d.came || !billed ? 'full' : 'billed', n: null };
}

/** How many units an order was of: as ordered, or without that as invoiced, or as counted. */
export const unitsOf = (d) => {
  const pick = ['ordered', 'billed', 'arrived'].find((k) => d.rows.some((x) => x[k]));
  return pick ? sum(d.rows.map((x) => x[pick])) : null;
};

/**
 * All the deliveries of supplier [sid], the newest first. [s] the shared list, whose reports (also of
 * other suppliers: a product may have been ordered again from another) are joined with [past], the server's "history".
 */
export function historyOf(s, sid, past, catalog, aliases = new Map(), now = Date.now()) {
  const had = new Set(past.reports.map((r) => r.id));
  const all = Object.assign(Object.create(s), { reports: [...past.reports, ...s.reports.filter((r) => !had.has(r.id))] });
  return receiving(all, catalog, aliases, now, past.receipts ?? [], past.moves ?? {}, true).deliveries
    .filter((d) => d.sid === sid).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/** The orders a product was in, by a part of its name: [{d, rows}]; without a [query] all of them. */
export function findIn(list, query) {
  const words = normalize(query).split(' ').filter(Boolean);
  return list.map((d) => ({ d, rows: words.length ? d.rows.filter((x) => { const t = normalize(x.title); return words.every((w) => t.includes(w)); }) : [] })).filter((x) => !words.length || x.rows.length);
}

/**
 * The numbers over [list]: how many orders; of how many it is known what came ([known]) and how many came
 * whole ([full]); [days]: how long the goods take, the middle one of those marked as arrived, null: none;
 * [repeats]: the products missing from two orders or more, [{title, pid, times, ordered, came}].
 */
export function numbersOf(list, now = Date.now()) {
  const kinds = list.map((d) => outcomeOf(d, now).kind), known = list.filter((_, i) => ['short', 'full', 'billed'].includes(kinds[i]));
  const days = list.filter((d) => d.came).map((d) => Math.round((Date.parse(dayOf(d.came.at)) - Date.parse(d.day)) / 864e5)).filter((n) => n >= 0).sort((a, b) => a - b);
  const products = new Map();
  for (const d of known) for (const x of d.rows) {
    if (!x.line || x.ordered == null || cameOf(d, x) == null) continue;
    const key = x.pid ?? normalize(x.title), p = products.get(key) ?? { title: x.title, pid: x.pid ?? null, times: 0, ordered: 0, came: 0 };
    products.set(key, p);
    p.ordered = round2(p.ordered + x.ordered); p.came = round2(p.came + cameOf(d, x));
    if (missingOf(d, x)) p.times += 1;
  }
  return {
    orders: list.length, known: known.length, full: kinds.filter((k) => k === 'full' || k === 'billed').length,
    days: days.length ? days[Math.floor((days.length - 1) / 2)] : null,
    repeats: [...products.values()].filter((p) => p.times > 1).sort((a, b) => b.times - a.times || (b.ordered - b.came) - (a.ordered - a.came)),
  };
}
