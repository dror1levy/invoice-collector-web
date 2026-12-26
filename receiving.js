// Goods receipt, as the phone's core/Receiving.kt: each supplier invoice compared to what was ordered
// from that supplier, and what was ordered and hasn't arrived. Pure functions, no page here.
//
// An order is the reports sent to a supplier together (web/orders.js); an invoice's products come from
// the invoices' catalog (logic.js). The two are matched by the product: the shared list's id is the
// supplier's group and the catalog's key.
import { normalize, root, shown, shortName } from './orders.js?v=143';

/** How far back the orders are read and compared. */
export const RECEIVING_DAYS = 90;

const ISRAEL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The day in Israel ("2026-12-26") of a time. */
export const dayOf = (ms) => ISRAEL_DAY.format(new Date(ms));

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The products on each invoice of a supplier: document id -> unit id -> {name, quantity (as the invoice counts), units, packs}. */
function arrivalsOf(sup, s, aliases) {
  const out = new Map(), names = new Map();
  for (const p of [...sup.products, ...(sup.pending ?? [])]) {
    const ids = [p.key, ...(p.formerKeys ?? [])].flatMap((k) => [aliases?.get(k), k]).filter(Boolean).map((k) => `${sup.groupId}:${String(k).slice(0, 100)}`);
    const known = ids.map((id) => s.product(id)).find(Boolean);
    // Not a product (shipping, a deposit): nothing to compare.
    if (known?.ignored) continue;
    const unit = known?.id ?? ids[0];
    names.set(normalize(p.name), unit);
    for (const b of p.purchases) {
      // An order email is not goods that came; a credit is goods that went back.
      if (b.orderNumber || (b.quantity != null && b.quantity <= 0)) continue;
      if (!out.has(b.documentId)) out.set(b.documentId, new Map());
      const items = out.get(b.documentId);
      const pack = b.pack ?? 1;
      const was = items.get(unit);
      const quantity = b.quantity == null ? null : b.quantity / pack;
      items.set(unit, {
        unit, title: known ? shown(known) : shortName(p.name),
        quantity: was ? (was.quantity == null || quantity == null ? null : was.quantity + quantity) : quantity,
        units: was ? (was.units == null || b.quantity == null ? null : was.units + b.quantity) : b.quantity,
        packNow: Math.max(p.packNow ?? 1, was?.packNow ?? 1),
      });
    }
  }
  return { byDocument: out, names };
}

/**
 * How many came, in the order's own count: a pack may be counted as one or by its units, in the
 * order and on the invoice alike, so any count that is just what was ordered is taken as it.
 */
function countAs(item, need) {
  if (item.quantity == null) return null;
  const ways = [item.quantity, item.units, ...(item.packNow > 1 && item.units % item.packNow === 0 ? [item.units / item.packNow] : [])];
  return need != null && ways.includes(need) ? need : item.quantity;
}

/** What was ordered: a line for each report sent, oldest first. */
function demandsOf(s) {
  return s.reports.filter((r) => r.closed && r.orderedAt != null).map((r) => {
    const product = s.product(r.pid);
    const qty = r.sentQty ?? r.qty ?? null;
    return {
      id: r.id, report: r, product, title: product ? shown(product) : r.text, qty, left: qty, at: r.orderedAt, day: dayOf(r.orderedAt),
      sid: r.sentTo && s.supplier(r.sentTo) ? r.sentTo : s.reportSupplier(r),
      settled: r.settled ?? null, settledDay: r.settled ? dayOf(r.settledAt ?? r.orderedAt) : null,
      unit: null, unnamed: false, done: false, missed: null,
    };
  }).sort((a, b) => a.at - b.at || cmp(a.id, b.id));
}

/** The product an ordered line is looked for by on the supplier's invoices: [unit], and whether they don't name its version. */
function findUnit(d, s, names) {
  const p = d.product;
  d.unit = p?.id ?? `text:${d.id}`;
  if (p && !p.manual) return;
  // Written by hand, before any invoice of it: by the same name.
  const same = names.get(normalize(p ? p.name : d.report.text));
  if (same) { d.unit = same; return; }
  if (!p || s.linkedTo(p).some((x) => x.sid === d.sid)) return;
  // A version (flavor, color, size) added by hand to a product the invoices name only in general.
  const base = root(p) === p.name.trim() ? null : names.get(normalize(root(p)));
  if (base) { d.unit = base; d.unnamed = true; }
}

/** Whether [d] was ordered again since: from another supplier, or after an invoice came without it. */
const orderedAgain = (d, all, today) => all.some((x) => x !== d && x.at > d.at && x.day <= today && x.product?.id != null && x.product.id === d.product?.id
  && (x.sid !== d.sid || (d.missed != null && d.missed <= x.day)));

/** [inv] came without [d], or without all of it: the first such invoice counts for ordering again, the last is told. */
function miss(d, inv) { d.missed ??= inv.date; d.missedDate = inv.date; d.missedNumber = inv.number; }

/** One invoice against the lines still waiting for [sid]; null when it answers no order. Marks what came. */
function compareInvoice(sup, inv, items, mine, all) {
  const before = mine.filter((d) => d.day <= inv.date && !d.done && !(d.settled && d.settledDay < inv.date));
  if (!before.length) return null;
  const base = { documentId: inv.documentId, number: inv.number, date: inv.date, sid: String(sup.groupId), supplier: sup.title };
  // Its lines were not read (or it lists none): nothing is told by it.
  if (!items?.size) return { ...base, unread: true, orderDays: [], ok: [], extra: [], differs: [], missing: [] };
  // An order sent on the invoice's own day is this invoice's only when something of it is there.
  const sameDay = new Set(before.filter((d) => d.day === inv.date && items.has(d.unit)).map((d) => d.at));
  const open = before.filter((d) => d.day < inv.date || sameDay.has(d.at));
  const matched = open.filter((d) => items.has(d.unit));
  // Nothing of it was ordered, and every order here was already answered by another invoice: it was
  // ordered some other way (a call to the supplier).
  if (!matched.length && !open.some((d) => d.missed == null)) return null;

  const ok = [], extra = [], differs = [];
  for (const item of items.values()) {
    const lines = matched.filter((d) => d.unit === item.unit);
    if (!lines.length) { extra.push({ title: item.title, got: item.quantity, ordered: null }); continue; }
    // What was ordered again since is not expected from the first order, but may still come by it.
    const [late, due] = [[], []];
    for (const d of lines) (orderedAgain(d, all, inv.date) ? late : due).push(d);
    const need = (list) => (list.some((d) => d.left == null) ? null : list.reduce((n, d) => n + d.left, 0));
    const expected = need(due.length ? due : late);
    const got = countAs(item, expected);
    const most = due.length && late.length && expected != null ? need(lines) : expected;
    const row = {
      title: item.title, got, ordered: expected, unnamed: lines.some((d) => d.unnamed),
      versions: lines.filter((d) => d.unnamed).map((d) => ({ title: d.title, quantity: d.left })),
    };
    if (got == null || expected == null || (got >= expected && got <= (most ?? got))) ok.push(row);
    else differs.push(row);
    let rest = got == null || expected == null ? Infinity : got;
    for (const d of [...due, ...late]) {
      if (rest <= 0) { miss(d, inv); continue; }
      if (d.left == null || rest >= d.left) { rest -= d.left ?? 0; d.left = 0; d.done = true; } else {
        d.left -= rest; rest = 0; miss(d, inv);
      }
    }
  }
  const missing = open.filter((d) => !items.has(d.unit) && !orderedAgain(d, all, inv.date)).map((d) => ({ title: d.title, ordered: d.left, settled: d.settled, handwritten: !d.product }));
  for (const d of open) if (!items.has(d.unit)) { miss(d, inv); }
  const byTitle = (a, b) => cmp(a.title, b.title);
  return {
    ...base, unread: false, orderDays: [...new Set(open.map((d) => d.day))].sort(),
    ok: ok.sort(byTitle), extra: extra.sort(byTitle), differs: differs.sort(byTitle), missing: missing.sort(byTitle),
  };
}

/**
 * The goods receipt, of the suppliers whose comparison is on (orders.js compares): [s] the shared list (orders.js stateOf), [catalog] the invoices' suppliers and
 * products (data.js catalog), [aliases] the keys merged into products (group id -> key -> its product's).
 *   invoices: the invoices that answer an order, newest first (compareInvoice);
 *   waiting:  what was ordered and hasn't come, by supplier, the oldest order first;
 *   blind:    suppliers with orders whose invoices never list products: nothing to compare.
 */
export function receiving(s, catalog, aliases = new Map(), now = Date.now()) {
  const all = demandsOf(s);
  const today = dayOf(now), since = dayOf(now - RECEIVING_DAYS * 864e5);
  const invoices = [], blind = [];
  const blindIds = new Set();
  const on = new Set(s.suppliers.filter((x) => x.compares).map((x) => x.id));
  for (const sup of catalog) {
    const sid = String(sup.groupId);
    if (!on.has(sid)) continue;
    const mine = all.filter((d) => d.sid === sid);
    if (!mine.length) continue;
    const { byDocument, names } = arrivalsOf(sup, s, aliases.get(sup.groupId));
    if (!byDocument.size && sup.invoices.length) { blind.push({ sid, title: sup.title }); blindIds.add(sid); continue; }
    for (const d of mine) findUnit(d, s, names);
    for (const inv of sup.invoices.filter((x) => x.date && x.date >= since && !(x.total < 0)).sort((a, b) => cmp(a.date, b.date) || a.documentId - b.documentId)) {
      const r = compareInvoice(sup, inv, byDocument.get(inv.documentId), mine, all);
      if (r) invoices.push(r);
    }
  }
  const groups = new Map();
  for (const d of all) {
    if (d.done || d.settled || !on.has(d.sid) || blindIds.has(d.sid) || orderedAgain(d, all, today)) continue;
    if (!groups.has(d.sid)) groups.set(d.sid, { sid: d.sid, title: s.supplier(d.sid)?.title ?? null, lines: [] });
    groups.get(d.sid).lines.push({
      id: d.id, title: d.title, ordered: d.qty, left: d.left, at: d.at, unnamed: d.unnamed, handwritten: !d.product,
      // An invoice came since without it (or without all of it); null: none came yet.
      missedDate: d.missedDate ?? null, missedNumber: d.missedNumber ?? null,
      // Some of it already came.
      partly: d.qty != null && d.left < d.qty,
      again: s.reports.some((r) => !r.closed && (d.product ? s.product(r.pid)?.id === d.product.id : !r.pid && r.text === d.report.text)),
    });
  }
  return {
    invoices: invoices.sort((a, b) => cmp(b.date, a.date) || b.documentId - a.documentId),
    waiting: [...groups.values()].sort((a, b) => ((a.title == null) - (b.title == null)) || cmp(a.title ?? '', b.title ?? '')),
    blind: blind.sort((a, b) => cmp(a.title, b.title)),
  };
}

/** Whether an invoice's comparison has something to look at. */
export const hasExceptions = (c) => c.extra.length + c.differs.length + c.missing.length > 0;
