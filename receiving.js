// Goods receipt, as the phone's core/Receiving.kt: each supplier invoice compared to what was ordered
// from that supplier, and what was ordered and hasn't arrived. Pure functions, no page here.
//
// An order is the reports sent to a supplier together (web/orders.js); an invoice's products come from
// the invoices' catalog (logic.js). The two are matched by the product: the shared list's id is the
// supplier's group and the catalog's key.
//
// A delivery note whose invoice didn't come yet (data.js waitingNotes) stands for it (owner, 2026-12-28);
// once the invoice is there, connected to the note, it answers the same order.
//
// An invoice that answers no order opens a delivery by itself (owner, 2027-01-01: ordered by phone or on
// WhatsApp): it is counted by the invoice, and what was ordered stays empty until the owner fills it in. A supplier
// that is switched off has no goods receipt, but for those the owner opens by hand.
import { packsOf, unitsOf } from './logic.js?v=217';
import { normalize, root, shown, shortName } from './orders.js?v=217';

/** How far back the orders are read and compared. */
export const RECEIVING_DAYS = 90;

const ISRAEL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The day in Israel ("2026-12-26") of a time. */
export const dayOf = (ms) => ISRAEL_DAY.format(new Date(ms));

/** Invoices from this day on open a delivery when nothing was ordered by the app: the goods of older ones came long ago. */
export const BY_BILL_FROM = '2027-01-01';
const BY_BILL = /^([^:_]+):([bn]\d+)_\d{4}-\d{2}-\d{2}$/;
/** The supplier of a delivery opened by its invoice (cloud/stock/deliveries.js); null for an order's. */
export const byBill = (id) => BY_BILL.exec(id ?? '')?.[1] ?? null;
/** The supplier of one the owner opened by hand, with no order; null for the others. */
export const byHand = (id) => /^([^:_]+):m\d+_\d{4}-\d{2}-\d{2}$/.exec(id ?? '')?.[1] ?? null;
/** The id of the delivery an invoice opens by itself; that of a delivery note: its id, negative. */
export const ownDelivery = (sid, inv) => `${sid}:${inv.documentId < 0 ? 'n' : 'b'}${Math.abs(inv.documentId)}_${inv.date}`;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The products on each invoice of a supplier: document id -> unit id -> {name, quantity (as the invoice counts), units, packs}. */
function arrivalsOf(sup, s, aliases) {
  const out = new Map(), names = new Map(), units = new Map();
  const billed = [...sup.products, ...(sup.pending ?? [])];
  for (const [n, p] of [...billed, ...(sup.waiting?.products ?? [])].entries()) {
    const ids = [p.key, ...(p.formerKeys ?? [])].flatMap((k) => [aliases?.get(k), k]).filter(Boolean).map((k) => `${sup.groupId}:${String(k).slice(0, 100)}`);
    // On a note: the product the invoices already know it as, by its key or its name.
    const same = n < billed.length ? null : ids.map((id) => units.get(id)).find(Boolean) ?? names.get(normalize(p.name));
    const known = ids.map((id) => s.product(id)).find(Boolean) ?? (same ? s.product(same) : null);
    // Not a product (shipping, a deposit): nothing to compare.
    if (known?.ignored) continue;
    const unit = known?.id ?? same ?? ids[0];
    for (const id of ids) if (!units.has(id)) units.set(id, unit);
    if (!same) names.set(normalize(p.name), unit);
    for (const b of p.purchases) {
      // An order email is not goods that came; a credit is goods that went back.
      if (b.orderNumber || (b.quantity != null && b.quantity <= 0)) continue;
      if (!out.has(b.documentId)) out.set(b.documentId, new Map());
      const items = out.get(b.documentId);
      const was = items.get(unit);
      const quantity = packsOf(b), count = unitsOf(b);
      items.set(unit, {
        unit, title: known ? shown(known) : shortName(p.name),
        quantity: was ? (was.quantity == null || quantity == null ? null : was.quantity + quantity) : quantity,
        units: was ? (was.units == null || count == null ? null : was.units + count) : count,
        packNow: Math.max(p.packNow ?? 1, b.box ?? 1, was?.packNow ?? 1),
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
      // Written by hand: the products an invoice may name it by, the closest first.
      general: [],
      // On the invoices: null until one answers its order; unsure: it is there, the number wasn't read.
      billed: null, unsure: false,
    };
  }).sort((a, b) => a.at - b.at || cmp(a.id, b.id));
}

/** A name's words as people write them by hand: "פליז" and "פליס" are the same. */
const wordsOf = (t) => normalize(t).replace(/ז/g, 'ס').split(' ').filter(Boolean);
/** Whether a line written by hand ("חם צוואר פרווה שחור") is a kind of what an invoice names in general ("חם צוואר"); one word is too little to tell. */
const isKindOf = (line, name) => name.length > 1 && line.length > name.length && name.every((w, i) => w === line[i]);

/** The product an ordered line is looked for by on the supplier's invoices: [unit], and whether they don't name its version. */
function findUnit(d, s, names) {
  const p = d.product;
  d.unit = p?.id ?? `text:${d.id}`;
  if (p && !p.manual) return;
  // Filled in from the invoice's own row, a product that is not in the shared list.
  if (!p && d.report.delivery && d.report.pid) { d.unit = d.report.pid; return; }
  // Written by hand, before any invoice of it: by the same name.
  // Or by the short name the owner gave it (owner, 2026-12-28: "סיכות (סיכת שייטת)" is "סיכת שייטת" on the invoice).
  const same = names.get(normalize(p ? p.name : d.report.text)) ?? (p?.nick ? names.get(normalize(p.nick)) : null);
  if (same) { d.unit = same; return; }
  if (!p) {
    const line = wordsOf(d.report.text);
    d.general = [...names].map(([name, unit]) => [wordsOf(name), unit]).filter(([name]) => isKindOf(line, name)).sort((a, b) => b[0].length - a[0].length).map(([, unit]) => unit);
    return;
  }
  if (s.linkedTo(p).some((x) => x.sid === d.sid)) return;
  // A version (flavor, color, size) added by hand to a product the invoices name only in general.
  const base = root(p) === p.name.trim() ? null : names.get(normalize(root(p)));
  if (base) { d.unit = base; d.unnamed = true; }
}

/** Whether [d] was ordered again since: from another supplier, or after an invoice came without it. */
const orderedAgain = (d, all, today) => all.some((x) => x !== d && x.at > d.at && x.day <= today && x.product?.id != null && x.product.id === d.product?.id
  && (x.sid !== d.sid || (d.missed != null && d.missed <= x.day)));

/** An invoice of [date] came without [d], or without all of it: the first such invoice counts for ordering again. */
function miss(d, date) { d.missed ??= date; }

/** The day the goods of an invoice were sent: that of its last delivery note; null when it has none. */
const sentOn = (inv) => (inv.notes ?? []).filter((n) => n.goods && n.date).map((n) => n.date).sort().at(-1) ?? null;
/** Where the owner said an invoice belongs, also when that was said of its delivery note, before the invoice came. */
const movedTo = (inv, moves) => moves[inv.documentId] ?? (inv.notes ?? []).map((n) => moves[-n.id]).find(Boolean);
/** A note may come this long before its invoice, or this long after it (the phone's DeliveryNoteMatcher). */
const NOTE_BEFORE = 21, NOTE_AFTER = 4;
/** A note that was not connected to its invoice, though one that lists the same came: not counted twice. */
function isBilled(note, invoices, byDocument) {
  const items = [...(byDocument.get(note.documentId)?.keys() ?? [])];
  return invoices.some((inv) => {
    const days = Math.round((Date.parse(inv.date) - Date.parse(note.date)) / 864e5), on = byDocument.get(inv.documentId);
    return !inv.notes?.length && days >= -NOTE_AFTER && days <= NOTE_BEFORE && !!on && items.filter((i) => on.has(i)).length * 2 > items.length;
  });
}

/**
 * One invoice against the lines still waiting for its supplier ([mine]), as of [date]; [forced]: the owner said
 * it is of these. Marks what is on it. By the day of a delivery note ([noted]) it is only of an order something
 * of it was in. One that can open a delivery by itself ([own]) is of an order it has nothing of only when that
 * may be for the names: a line written by hand. Returns whether it answered an order.
 */
function applyInvoice(inv, items, mine, all, forced, date = inv.date, noted = false, own = false) {
  const before = mine.filter((d) => !d.done && (forced || (d.day <= date && !(d.settled && d.settledDay < date))));
  if (!before.length) return false;
  // Its lines were not read (or it lists none): nothing is told by it.
  if (!items?.size) {
    if (noted) return false;
    const of = before.findLast((d) => !d.shipment.invoices.length);
    if (of) of.shipment.unread = { documentId: inv.documentId, number: inv.number, date: inv.date };
    return false;
  }
  for (const d of before) {
    const unit = items.has(d.unit) ? null : d.general.find((u) => items.has(u));
    if (unit) { d.unit = unit; d.unnamed = true; }
  }
  // An order sent on the invoice's own day is this invoice's only when something of it is there.
  const sameDay = new Set(before.filter((d) => d.day === date && items.has(d.unit)).map((d) => d.at));
  const open = forced ? before : before.filter((d) => d.day < date || sameDay.has(d.at));
  const matched = open.filter((d) => items.has(d.unit));
  // Nothing of it was ordered, and every order here was already answered by another invoice: it was
  // ordered some other way (a call to the supplier).
  if (!matched.length && (noted || !(forced ? open.length : open.some((d) => d.missed == null && (!own || !d.product || d.product.manual))))) return false;

  // The orders it answers: those that got something of it, else the oldest not answered yet.
  const shipments = new Set(), extra = [];
  for (const item of items.values()) {
    const lines = matched.filter((d) => d.unit === item.unit);
    if (!lines.length) { extra.push(item); continue; }
    // What was ordered again since is not expected from the first order, but may still come by it.
    const [late, due] = [[], []];
    for (const d of lines) (orderedAgain(d, all, date) ? late : due).push(d);
    const need = (list) => (list.some((d) => d.left == null) ? null : list.reduce((n, d) => n + d.left, 0));
    const expected = need(due.length ? due : late);
    const got = countAs(item, expected);
    let rest = got == null || expected == null ? Infinity : got;
    for (const d of [...due, ...late]) {
      if (rest <= 0) { miss(d, date); continue; }
      shipments.add(d.shipment);
      if (got == null) { d.unsure = true; d.billed += d.left ?? 0; } else d.billed += d.left == null ? got : Math.min(rest, d.left);
      if (d.left == null || rest >= d.left) { rest -= d.left ?? 0; d.left = 0; d.done = true; } else {
        d.left -= rest; rest = 0; miss(d, date);
      }
    }
    // More than was ordered.
    if (rest > 0 && rest !== Infinity) (due.at(-1) ?? late.at(-1)).billed += rest;
  }
  if (!shipments.size) shipments.add((open.find((d) => d.missed == null) ?? open[0]).shipment);
  for (const x of shipments) x.invoices.push({ documentId: inv.documentId, number: inv.number, date: inv.date, ...(inv.documentId < 0 ? { note: true } : {}) });
  for (const d of open) if (shipments.has(d.shipment)) d.billed ??= 0;
  const last = [...shipments].sort((a, b) => cmp(a.day, b.day)).at(-1);
  for (const item of extra) {
    const was = last.extra.get(item.unit);
    last.extra.set(item.unit, { title: item.title, billed: was ? (was.billed == null || item.quantity == null ? null : was.billed + item.quantity) : item.quantity });
  }
  for (const d of open) if (!items.has(d.unit)) miss(d, date);
  return true;
}

/** An invoice of a delivery it opened, or that the owner put there: what was not ordered by what the owner filled in is listed beside it. */
function applyOwn(x, inv, items, all) {
  if (x.lines.length && applyInvoice(inv, items, x.lines, all, true)) return;
  if (!items?.size) { x.unread = { documentId: inv.documentId, number: inv.number, date: inv.date }; return; }
  x.invoices.push({ documentId: inv.documentId, number: inv.number, date: inv.date, ...(inv.documentId < 0 ? { note: true } : {}) });
  for (const item of items.values()) {
    const was = x.extra.get(item.unit);
    x.extra.set(item.unit, { title: item.title, billed: was ? (was.billed == null || item.quantity == null ? null : was.billed + item.quantity) : item.quantity });
  }
}

/** What a product's three numbers say: {kind, n}; good: nothing to look at. [ordered] null: not ordered, or ([line]) its quantity wasn't kept. */
export function verdictOf({ line, ordered, billed, arrived, unsure }) {
  const say = (kind, n = null) => ({ kind, n, good: false }), good = (kind) => ({ kind, n: null, good: true });
  const diff = (a, b) => Math.round((a - b) * 100) / 100;
  if (billed == null && arrived == null) return good('waiting');
  if (billed != null && arrived != null && !unsure && arrived !== billed) {
    if (arrived < billed) return say('charged', diff(billed, arrived));
    return billed ? say('moreThanBill', diff(arrived, billed)) : say(line ? 'notOnBill' : 'neither');
  }
  // From here one number is enough: what came, else what the invoice says.
  const got = arrived ?? billed, both = arrived != null && billed != null;
  if (!line) return got ? say(both ? 'extraBoth' : arrived != null ? 'extraCame' : 'extraBill') : good('ok');
  if (ordered == null || (arrived == null && unsure) || got === ordered) return good(arrived != null ? 'ok' : 'asOrdered');
  if (!got) return say(both ? 'notSent' : arrived != null ? 'notCame' : 'notOnInvoice');
  const n = Math.abs(diff(ordered, got));
  return got < ordered ? say(both ? 'sentLess' : arrived != null ? 'missing' : 'billLess', n) : say(both ? 'sentMore' : arrived != null ? 'cameMore' : 'billMore', n);
}

/**
 * A row's label: {kind: 'short' | 'exact' | 'over', n}, as [verdictOf] tells it (against the invoice when
 * what came differs from it, else against the order). Null: nothing to say yet, or a number is not known.
 */
export function markOf(row) {
  const { kind, n, good } = row.verdict, got = row.arrived ?? (row.unsure ? null : row.billed);
  if (good) return row.line && row.ordered != null && got === row.ordered ? { kind: 'exact', n: null } : null;
  if (['charged', 'notSent', 'sentLess', 'notOnInvoice', 'billLess', 'notCame', 'missing'].includes(kind)) return { kind: 'short', n: n ?? row.ordered };
  return { kind: 'over', n: n ?? row.arrived ?? row.billed };
}

const round2 = (x) => Math.round(x * 100) / 100;
/** What the "came" column holds of [row] (owner, 2026-12-28): what was marked; before that what the invoice says, or without one the order. Null: not known. */
export const gotOf = (row, came) => (came ? row.arrived : row.absent ? (!row.unsure && row.billed < row.ordered ? row.billed : null) ?? 0 : row.unsure ? null : row.billed ?? row.ordered);
/** How many to order again (owner, 2026-12-28): always what was ordered less what came ([got]). */
export const shortOf = (row, got) => (row.line && row.ordered != null && got != null && got < row.ordered ? round2(row.ordered - got) : 0);
/** How many of those are not in the open order yet (owner, 2026-12-29): what is offered to order again; 0 when it is settled. */
export const leftOf = (row, got) => (!row.settled || row.follow || row.settled === 'nostock' ? round2(Math.max(0, shortOf(row, got) - (row.next?.quantity ?? 0))) : 0);

/** A product's name without its version: "מעיל Aztec (שחור 3XL)", "מעיל Aztec · שחור"; null when it names none. */
const modelOf = (title) => { const m = /^(.*\S)\s*(?:\([^()]*\)|·[^·]*)$/.exec(title); return m ? m[1] : null; };
/**
 * The rows as the table shows them: the versions (colors, sizes) of a product under one row,
 * [{model, rows}]; model null: a row of its own. [same]: all of them came, or none did, so they can stay folded.
 */
export function modelsOf(rows) {
  const out = [], byModel = new Map();
  for (const row of rows) {
    const model = modelOf(row.title);
    let g = model && byModel.get(model);
    if (!g) { g = { model, rows: [] }; out.push(g); if (model) byModel.set(model, g); }
    g.rows.push(row);
  }
  for (const g of out) {
    if (g.rows.length < 2) g.model = null;
    const kind = (r) => (r.settled ? r.settled : r.verdict.good ? 'good' : r.line && !(r.arrived ?? r.billed) ? 'none' : r.key);
    g.same = g.rows.every((r) => kind(r) === kind(g.rows[0]));
  }
  return out;
}

/** What was counted by a product of the invoice before it was known to be one ordered: shared between its lines (cloud/stock/deliveries.js recount). */
function recounted(x, items) {
  const out = new Map();
  for (const i of items) {
    const lines = x.lines.filter((d) => i.key === `u:${d.unit}`);
    let rest = i.qty;
    lines.forEach((d, n) => {
      const part = rest == null ? null : n === lines.length - 1 ? rest : Math.min(rest, d.billed ?? d.qty ?? rest), was = out.get(d.id);
      out.set(d.id, { key: d.id, title: d.title, qty: was ? (was.qty == null || part == null ? null : was.qty + part) : part });
      if (rest != null) rest -= part;
    });
    if (!lines.length) out.set(i.key, i);
  }
  return out;
}

/** A delivery's products, those to look at first: what was ordered, what the invoices say and what came. */
function rowsOf(x, s, all, today) {
  const came = x.receipt?.came ?? null, bill = x.fallback;
  const arrived = recounted(x, came?.items ?? []);
  // An invoice was read, by this side or by the server: a product not on it is 0 there.
  const billed = new Map((bill?.rows ?? []).map((r) => [r.key, r]));
  const out = x.lines.map((d) => {
    const b = billed.get(d.id);
    const same = (r) => (d.product ? s.product(r.pid)?.id === d.product.id : !r.pid && r.text === d.report.text);
    const inOrder = s.reports.find((r) => !r.closed && same(r));
    // Ordered again by hand, or out at the supplier; no order of it was sent since.
    const by = d.settled === 'again', out = d.settled === 'nostock', since = by || out ? d.report.settledAt : null;
    const open = since != null && !s.reports.some((r) => r.closed && r.id !== d.id && (r.orderedAt ?? 0) >= since && same(r));
    const row = {
      key: d.id, line: true, title: d.title, ordered: d.qty,
      // Its page: the product's, or that of the one the invoices name so.
      pid: d.unnamed || d.unit?.startsWith('text:') ? d.product?.id ?? null : d.unit,
      billed: bill ? (b ? b.qty ?? d.qty ?? 0 : 0) : d.billed, unsure: bill ? !!b && b.qty == null : d.unsure,
      // Not among what was counted: not on the invoice and nobody said it came; ordered after the count: not known.
      arrived: !came ? null : arrived.has(d.id) ? arrived.get(d.id).qty : x.fills || came.at >= d.at ? 0 : null,
      unnamed: d.unnamed, handwritten: !d.product && !b && (d.unit ?? 'text:').startsWith('text:'), settled: (by && open && !inOrder ? (d.report.noStock ? 'nostock' : null) : out && !open ? 'again' : d.settled) ?? (orderedAgain(d, all, today) ? 'again' : null),
      again: !!inOrder,
      // Its line in the open order: [qty] as the owner set it, [quantity] as it shows there (else the last purchase's).
      next: inOrder ? { id: inOrder.id, qty: inOrder.qty ?? null, quantity: inOrder.qty ?? s.product(inOrder.pid)?.lastQty ?? null } : null,
      // Ordered again and still in the open order: a gap there shows. [dropped]: taken off it since, so missing as before (the server still has it settled).
      follow: by && open && !!inOrder, dropped: by && open && !inOrder,
    };
    // The supplier is out of it (owner, 2027-01-01), also once it is in the open order; [wasOut]: so it was when this was ordered.
    row.out = row.settled === 'nostock' || (row.follow && d.report.noStock);
    // Settled as not there: nothing of it is taken as come.
    row.absent = d.report.noStock && !!row.settled;
    row.wasOut = d.report.noStock && !row.settled && !(row.arrived ?? row.billed);
    arrived.delete(d.id); billed.delete(d.id);
    return row;
  });
  const extra = new Map([...x.extra].map(([unit, e]) => [`u:${unit}`, { key: `u:${unit}`, title: e.title, billed: e.billed ?? 0, unsure: e.billed == null }]));
  for (const r of billed.values()) extra.set(r.key, { key: r.key, title: r.title, billed: r.qty ?? 0, unsure: r.qty == null });
  const isBilled = x.invoices.length > 0 || !!bill;
  const read = came ? 0 : null;
  for (const e of extra.values()) {
    // Read off a photo by its name, then off the invoice as a product: the same one.
    const i = arrived.get(e.key) ?? [...arrived.values()].find((a) => normalize(a.title) === normalize(e.title));
    if (i) arrived.delete(i.key);
    out.push({ key: e.key, line: false, title: e.title, ordered: null, billed: e.billed, unsure: e.unsure, arrived: i ? i.qty : read });
  }
  for (const i of arrived.values()) if (i.qty) out.push({ key: i.key, line: false, title: i.title, ordered: null, billed: isBilled ? 0 : null, unsure: false, arrived: i.qty });
  for (const row of out) {
    const p = row.line ? null : s.product(row.key.slice(2));
    if (p) row.title = shown(p);
    if (!row.line) row.pid = row.key.startsWith('u:') ? row.key.slice(2) : null;
    // Opened by its invoice or by hand: that it was not ordered is not known, only not filled in.
    row.unknown = x.fills && !row.line;
    row.verdict = verdictOf(row.unknown ? { ...row, line: true } : row);
    row.mark = markOf(row);
    const got = row.arrived ?? (row.unsure ? null : row.billed);
    row.short = row.line && row.ordered != null && got != null && got < row.ordered ? Math.round((row.ordered - got) * 100) / 100 : 0;
    // Dealt with: called off, ordered again, or the owner says it came.
    row.problem = !row.verdict.good && !row.settled;
  }
  return out.sort((a, b) => b.problem - a.problem || a.verdict.good - b.verdict.good || cmp(a.title, b.title));
}

/** An order is asked about this long: one that matched its invoice came; more on the invoice than ordered is old news. */
const RECENT = 14;

/**
 * The goods receipt: each order sent (all that was sent to a supplier in one day) with what the invoices
 * say and what the employees marked. [s] the shared list (orders.js stateOf), [catalog] the invoices'
 * suppliers and products (data.js catalog), [aliases] the keys merged into products (group id -> key ->
 * its product's); [receipts], [moves]: what the employees marked and the invoices the owner moved to
 * another order (cloud/stock/deliveries.js). Each delivery:
 *   {id, sid, supplier, day, byBill (opened by its invoice), byHand (by the owner), fills (either: what was ordered is filled in there), pages (pictures of the supplier's page), compares (its supplier's invoices list products), invoices, unread, photo, came,
 *    rows (rowsOf), state: 'problem' | 'waiting' | 'done'}; those with something to look at first.
 * [past]: a supplier's history (history.js), of any age.
 * [off]: the orders sent to suppliers that are switched off, {id, sid, day, titles}: the owner may open one by hand.
 */
export function receiving(s, catalog, aliases = new Map(), now = Date.now(), receipts = [], moves = {}, past = false) {
  const all = demandsOf(s);
  const today = dayOf(now), since = past ? '' : dayOf(now - RECEIVING_DAYS * 864e5), recent = dayOf(now - RECENT * 864e5);
  const shipments = new Map(), records = new Map(receipts.map((r) => [r.id, r]));
  const shipmentOf = (id, sid) => {
    if (!shipments.has(id)) {
      const sup = s.supplier(sid), receipt = records.get(id) ?? null, hand = !!byHand(id);
      // [off]: no goods receipt with this supplier (owner, 2027-01-01), unless opened by hand. [fills]: what was ordered is filled in by the owner.
      shipments.set(id, { id, sid, supplier: sup?.title ?? null, day: id.slice(-10), byBill: !!byBill(id), byHand: hand, fills: hand || !!byBill(id), off: !past && !!sup && !sup.compares && !hand && !receipt?.opened, compares: !!sup?.compares, lines: [], invoices: [], extra: new Map(), unread: null, receipt, fallback: null });
    }
    return shipments.get(id);
  };
  for (const d of all) {
    const own = byBill(d.report.delivery) ?? byHand(d.report.delivery);
    d.shipment = own ? shipmentOf(d.report.delivery, own) : shipmentOf(`${d.sid ?? ''}_${d.day}`, d.sid);
    d.shipment.lines.push(d);
  }
  const known = new Set();
  for (const sup of catalog) {
    // A note's own number stays known once its invoice is here: what was counted by it is the invoice's now.
    for (const inv of [...sup.invoices, ...(sup.waiting?.notes ?? [])]) { known.add(inv.documentId); for (const n of inv.notes ?? []) known.add(-n.id); }
    const sid = String(sup.groupId), mine = all.filter((d) => d.sid === sid && d.shipment.compares);
    const opens = !!s.supplier(sid)?.compares;
    if (!mine.length && !opens) continue;
    const { byDocument, names } = arrivalsOf(sup, s, aliases.get(sup.groupId));
    // Its invoices never list products: nothing to compare to.
    if (!byDocument.size && sup.invoices.length) { for (const d of mine) d.shipment.compares = false; continue; }
    for (const d of mine) findUnit(d, s, names);
    const counts = (x) => x.date && x.date >= since && !(x.total < 0), read = sup.invoices.filter(counts);
    // By the day the goods were sent, so that an invoice takes the place its note had.
    const invoices = [...read, ...(sup.waiting?.notes ?? []).filter((x) => counts(x) && !isBilled(x, read, byDocument))]
      .sort((a, b) => cmp(sentOn(a) ?? a.date, sentOn(b) ?? b.date) || Math.abs(a.documentId) - Math.abs(b.documentId));
    // The delivery it opened by itself, also when that was by its note, before the invoice came; else the one it would open.
    const ownId = (inv) => {
      const keys = [inv.documentId, ...(inv.notes ?? []).map((n) => -n.id)].map((id) => `${sid}:${id < 0 ? 'n' : 'b'}${Math.abs(id)}_`);
      return [...shipments.keys(), ...records.keys()].find((id) => keys.some((k) => id.startsWith(k))) ?? ownDelivery(sid, inv);
    };
    const target = (inv) => {
      const id = movedTo(inv, moves);
      if (id) return byBill(id) === sid ? (opens ? shipmentOf(id, sid) : null) : shipments.get(id) ?? null;
      // Counted, filled in or dealt with as a delivery of its own: it stays one.
      const own = ownId(inv), rec = records.get(own);
      return opens && (shipments.has(own) || rec?.came || rec?.closed) ? shipmentOf(own, sid) : null;
    };
    // Those the owner placed come first: the others share what is left.
    const placed = new Map(invoices.map((inv) => [inv, target(inv)]));
    for (const [inv, x] of placed) {
      if (x?.byBill) applyOwn(x, inv, byDocument.get(inv.documentId), all);
      else if (x) applyInvoice(inv, byDocument.get(inv.documentId), x.lines, all, true);
    }
    // What the owner filled in is of its own invoice only.
    const orders = mine.filter((d) => !d.shipment.byBill);
    for (const [inv, x] of placed) {
      if (x) continue;
      const items = byDocument.get(inv.documentId), sent = sentOn(inv);
      // Ordered between the note and its invoice: not of this delivery.
      if (sent && applyInvoice(inv, items, orders, all, false, sent, true)) continue;
      const own = opens && !!items?.size && inv.date >= BY_BILL_FROM;
      if (inv.documentId > 0 && applyInvoice(inv, items, orders, all, false, inv.date, false, own)) continue;
      // Of no order: ordered by phone or on WhatsApp (owner, 2027-01-01).
      if (own) applyOwn(shipmentOf(ownId(inv), sid), inv, items, all);
    }
  }
  // Opened by an invoice that this copy doesn't have yet.
  for (const rec of receipts) {
    const sid = byBill(rec.id);
    if (sid && s.supplier(sid)?.compares && rec.day >= since && rec.bill?.rows?.length && !rec.bill.docs?.some((id) => known.has(id))) shipmentOf(rec.id, sid);
  }
  for (const rec of receipts) if (byHand(rec.id) && rec.opened && s.supplier(byHand(rec.id))) shipmentOf(rec.id, byHand(rec.id));
  const order = { problem: 0, waiting: 1, done: 2 };
  const out = [], off = [];
  for (const x of shipments.values()) {
    if (x.off) { if (!x.receipt?.came && x.day >= dayOf(now - 45 * 864e5)) off.push({ id: x.id, sid: x.sid, day: x.day, titles: x.lines.map((d) => d.title) }); continue; }
    const { bill, photo, came, closed } = x.receipt ?? {};
    // Read elsewhere and not here yet: by the phone (this page's copy is older), or off an employee's photo.
    if (x.compares && !x.invoices.length) {
      if (bill?.rows?.length && bill.docs?.length && !bill.docs.some((id) => known.has(id))) x.fallback = bill;
      else if (photo?.read?.rows?.length) x.fallback = { ...photo.read, photo: true };
    }
    const rows = rowsOf(x, s, all, today);
    const billed = x.invoices.length > 0 || !!x.fallback, old = x.day < recent;
    const problem = rows.some((r) => r.problem && (r.short > 0 || !old));
    // Off the list: nothing will be known of it any more.
    if (!came && !x.compares && old && !x.receipt?.opened && !past) continue;
    const state = closed ? 'done' : problem ? 'problem' : (came && (billed || !x.compares)) || (billed && old) || (rows.length && rows.every((r) => r.settled)) ? 'done' : 'waiting';
    out.push({
      id: x.id, sid: x.sid, supplier: x.supplier, day: x.day, compares: x.compares, byBill: x.byBill, byHand: x.byHand, fills: x.fills, pages: x.receipt?.pages ?? [], unread: x.unread, state, closed: !!closed, rows,
      invoices: x.fallback ? [{ documentId: null, number: x.fallback.number ?? null, date: x.fallback.date ?? null, photo: !!x.fallback.photo, ...(x.fallback.note ? { note: true } : {}) }]
        // The invoices after the notes: the last one says what it is counted by.
        : [...x.invoices].sort((a, b) => !!b.note - !!a.note),
      photo: photo ? { by: photo.by, at: photo.at, failed: !!photo.failed } : null, came: came ? { by: came.by, at: came.at } : null,
      bill: x.fallback || !x.invoices.length ? null : billRows(x),
    });
  }
  return { deliveries: out.sort((a, b) => order[a.state] - order[b.state] || cmp(b.day, a.day) || cmp(a.supplier ?? '', b.supplier ?? '')), known, off: off.sort((a, b) => cmp(b.day, a.day)) };
}

/** What the employees count by, from the invoices of a delivery: quantities, no prices. */
function billRows(x) {
  return [
    // Sent later that day than the order the invoice answers: still expected.
    ...x.lines.filter((d) => d.billed !== 0 || d.unsure).map((d) => ({ key: d.id, title: d.title, qty: d.unsure ? null : d.billed ?? d.qty,
      // The invoice names it as another product: what was counted by that one is this line's.
      ...(d.unit && d.unit !== d.product?.id && !d.unit.startsWith('text:') ? { of: d.unit } : {}) })),
    ...[...x.extra].map(([unit, e]) => ({ key: `u:${unit}`, title: e.title, qty: e.billed })),
  ];
}

/** What the server has to be told ("bills"): the deliveries whose invoice says otherwise than it knows. [r]: what [receiving] returned. */
export function billsToSend(r, receipts) {
  const had = new Map(receipts.map((x) => [x.id, x.bill ?? null]));
  const same = (a, b) => a.length === b.length && a.every((x, i) => x.key === b[i].key && x.title === b[i].title && (x.qty ?? null) === (b[i].qty ?? null));
  const out = [];
  for (const d of r.deliveries) {
    const was = had.get(d.id), inv = d.invoices.at(-1);
    if (d.bill?.length) {
      const docs = d.invoices.map((x) => x.documentId);
      if (!was || !same(was.rows, d.bill) || docs.join() !== (was.docs ?? []).join()) out.push({ id: d.id, number: inv.number ?? null, date: inv.date, docs, rows: d.bill, ...(inv.note ? { note: true } : {}) });
      // Its invoice went to another order. One not known here is only newer than this copy.
    } else if (was && !d.bill && was.docs?.some((id) => r.known.has(id))) out.push({ id: d.id, rows: null });
  }
  // One its invoice opened, and is no more: the invoice is of an order after all.
  const now = new Set(r.deliveries.map((d) => d.id));
  for (const [id, was] of had) if (byBill(id) && !now.has(id) && was?.docs?.some((x) => r.known.has(x))) out.push({ id, rows: null });
  return out;
}
