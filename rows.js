// The products as the lists show them, by supplier and by category alike (owner, 2027-01-01), as the
// phone's core/ProductRows.kt and core/Sizes.kt: one row for each model, its sizes and colors inside
// it. Pure functions, no page here.
//
// An item is one product: {bought: as the invoices know it, shared: as the shared list does (a product
// of S.stateOf), name, supplier, groupId}; one of the two may be null. One added by hand is on no invoice.
import { normalize, oneEach, root, seriesLabel, shown, sizeRank } from './orders.js?v=210';

/** The model [p] is a size or color of; null for a product with none: flavors stay a row each. */
const modelOf = (p) => (p?.attrVals?.length && p.series ? `${p.series}|${p.cat}` : null);

const units = (it) => it.bought?.totalQuantity ?? 0;
const sum = (list, f) => list.reduce((t, x) => t + f(x), 0);
/** The best of [list] by the numbers or texts [by] gives, the first ones first; the earliest on a tie. */
const best = (list, by) => list.reduce((a, b) => { const x = by(a), y = by(b), i = x.findIndex((v, k) => v !== y[k]); return i >= 0 && y[i] > x[i] ? b : a; });

function row(items) {
  const isModel = items.length > 1;
  // What a click opens, and whose picture is shown: one with a picture first, the one bought most.
  const main = best(items, (x) => [x.shared?.image ? 1 : 0, units(x), x.shared?.count ?? 0]);
  return {
    items, isModel, main,
    name: isModel ? seriesLabel(main.shared.series) : main.name,
    /** The latest bought: its cost is the model's. */
    latest: best(items, (x) => [x.bought?.lastDate ?? '']),
    suppliers: [...new Set(items.map((x) => x.supplier).filter(Boolean))],
    purchases: sum(items, (x) => x.bought?.purchaseCount ?? 0),
    quantity: sum(items, units),
  };
}

/** [items] as rows, each model where its first size stood. A product twice (linked from another supplier) counts once in its model. */
export function rowsOf(items) {
  const groups = new Map();
  items.forEach((it, i) => { const k = modelOf(it.shared) ?? i; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); });
  return [...groups].map(([k, list]) => {
    if (typeof k === 'number') return row(list);
    const names = new Set();
    return row([...list].sort((a, b) => !!b.bought - !!a.bought).filter((x) => { const n = normalize(x.name); return !names.has(n) && names.add(n); }));
  });
}

/** A folder of the categories whose products are all sizes of one model: it is one row, not a folder. */
export const isSized = (products) => products.length > 0 && modelOf(products[0]) != null && products.every((p) => modelOf(p) === modelOf(products[0]));

/**
 * What the shared list has of the supplier [sid] and its invoices ([ids]) don't: added by hand. A flavor
 * added to a product on the invoices is on that product's page, not beside it, unless [all].
 */
export function byHand(s, sid, ids, all = false) {
  const general = new Set(s.products.filter((p) => p.sid === sid && !p.manual && ids.has(p.id)).map((p) => p.name.trim()));
  return s.products.filter((p) => p.sid === sid && p.manual && !p.hidden && !p.byVariants && !ids.has(p.id) && (all || modelOf(p) != null || !general.has(root(p))));
}

/** The open report of [p], or of a product that stands for it. */
export const openReport = (s, p) => s.reports.find((r) => !r.closed && r.pid != null && s.product(r.pid)?.id === p.id) ?? null;

/** The open reports (those out first) and the orders on their way among the row's products. */
export function markOf(s, r) {
  const all = [...new Map(r.items.filter((x) => x.shared).map((x) => [x.shared.id, x.shared])).values()];
  return {
    missing: all.map((p) => ({ p, out: openReport(s, p)?.level })).filter((x) => x.out).map((x) => ({ p: x.p, out: x.out === 'out' })).sort((a, b) => b.out - a.out),
    onWay: all.map((p) => ({ p, way: s.onWay(p) })).filter((x) => x.way),
  };
}

const offered = (p) => !p.hidden && !p.byVariants;
/** All the products of [p]'s series, itself included: those one price is set for at once. */
export const lineOf = (s, p) => (!p.series ? [p] : s.products.filter((x) => x.id === p.id || (offered(x) && x.series === p.series && x.cat === p.cat)));

/** The other sizes, colors or flavors of [p]'s series, itself included, small to big; empty when it is alone. */
export function siblings(s, p) {
  if (!p.series) return [];
  const own = normalize(shown(p));
  // The one looked at stands for those named like it.
  const list = oneEach(lineOf(s, p)).map((x) => (normalize(shown(x)) === own ? p : x));
  if (list.length < 2) return [];
  const place = (x) => s.attrTypes.map((t) => { const i = x.attrs[t.name] == null ? -1 : t.values.indexOf(x.attrs[t.name]); return i < 0 ? 999 : i; });
  return list.sort((a, b) => {
    const x = place(a), y = place(b), i = x.findIndex((v, k) => v !== y[k]);
    return i >= 0 ? x[i] - y[i] : sizeRank(shown(a)) - sizeRank(shown(b)) || shown(a).localeCompare(shown(b));
  });
}

/**
 * [list] as lines of buttons: the kind with the most values on the buttons, a line for each of the
 * others' values ("שחור": S, M, L). With no attributes one line, by the flavor in parentheses.
 */
export function sizeLines(types, list) {
  const count = (t) => new Set(list.map((p) => p.attrs[t.name]).filter(Boolean)).size;
  const kinds = types.filter(count), across = kinds.length ? kinds.reduce((a, b) => (count(b) > count(a) ? b : a)) : null;
  const lines = new Map();
  for (const p of list) {
    const title = kinds.filter((t) => t !== across).map((t) => p.attrs[t.name]).filter(Boolean).join(' · ');
    if (!lines.has(title)) lines.set(title, []);
    lines.get(title).push({ p, label: (across && p.attrs[across.name]) || p.name.match(/\(([^()]*)\)\s*$/)?.[1]?.trim() || shown(p) });
  }
  return [...lines].map(([title, chips]) => ({ title, chips }));
}
