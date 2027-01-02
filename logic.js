// The app's rules, ported from the Android code (core/*.kt) so the web shows the same thing:
// supplier names, expense groups (with description words and per-invoice choices), the fixed
// expenses checklist, VAT, dates and the product catalog. Pure functions, no DOM.

export const FIXED = 'fixed', PRODUCTS = 'products', RUNNING = 'running', OCCASIONAL = 'occasional';
export const ALL_KINDS = [FIXED, PRODUCTS, RUNNING, OCCASIONAL];
export const EXCLUDED = ['not_invoice', 'duplicate', 'failed', 'pending'];

// --- SupplierNames.kt ---
const SUFFIXES = ['בעמ', 'בע מ', 'ltd', 'בעמ.', 'inc'];
export function normalizeName(name) {
  let s = String(name).toLowerCase().replace(/["'״׳`.,()\-]/g, '').replace(/\s+/g, ' ').trim();
  for (const suffix of SUFFIXES) if (s.endsWith(' ' + suffix)) s = s.slice(0, -(suffix.length + 1)).trim();
  return s;
}
export function sameName(a, b) {
  const x = normalizeName(a), y = normalizeName(b);
  if (x.length < 3 || y.length < 3) return x === y;
  return x.includes(y) || y.includes(x);
}

// --- InvoiceRules.kt ---
export function normalizeTaxId(v) {
  let digits = String(v ?? '').replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('0')) digits = digits.slice(1); // "0513770669"
  return digits ? digits.padStart(9, '0') : null;
}
export const round2 = (n) => Math.round(n * 100) / 100;
export const vatRateFor = (date) => (date && date < '2025-01-01' ? 17 : 18);
export const withVat = (beforeVat, date) => round2(beforeVat * (1 + vatRateFor(date) / 100));
export const beforeVat = (amount, includesVat, rate) => (amount == null ? null : includesVat ? round2(amount / (1 + rate / 100)) : amount);
/** Whether a reading's line totals include VAT, by what they add up to (InvoiceRules.linesIncludeVat). */
export function linesIncludeVat(e) {
  const lines = e.lines ?? [];
  if (!lines.length || lines.some((l) => l.line_total == null)) return null;
  const sum = lines.reduce((s, l) => s + l.line_total, 0);
  const near = (t) => t != null && Math.abs(sum - t) <= Math.max(1, Math.abs(t) * 0.01);
  return near(e.amount_before_vat) ? false : near(e.total) ? true : null;
}

// --- RecurringInvoices.kt ---
export function parseEntry(raw) {
  const i = raw.indexOf('|');
  const key = (i < 0 ? raw : raw.slice(0, i)).trim();
  const words = i < 0 ? [] : raw.slice(i + 1).split(',').map((w) => w.trim()).filter(Boolean);
  return { key, words, isTaxId: key.length > 0 && /^\d+$/.test(key) };
}
const entries = (item) => [...item.taxIds, ...item.matchers].map(parseEntry);

function sameSupplier(e, inv) {
  if (e.isTaxId) {
    const t = normalizeTaxId(inv.supplierTaxId);
    return t != null && normalizeTaxId(e.key) === t;
  }
  if (!inv.supplierName || e.key.includes('@')) return false;
  const key = normalizeName(e.key);
  return key.length > 0 && (normalizeName(inv.supplierName).includes(key) || sameName(e.key, inv.supplierName));
}
const wordsOk = (e, inv) =>
  e.words.length === 0 || e.words.some((w) => (inv.description ?? '').toLowerCase().includes(w.toLowerCase()));

/**
 * A member of a group (owner, 2026-12-14): a supplier from the owner's supplier names, matched
 * exactly, by its tax id or any name it was read under; its words still check the description.
 * {id, name, names, taxIds, words}
 */
function memberEntry(m, inv) {
  const t = normalizeTaxId(inv.supplierTaxId);
  if (t != null && m.taxIds.some((x) => normalizeTaxId(x) === t)) return { key: t, words: m.words, isTaxId: true };
  const key = inv.supplierName ? normalizeName(inv.supplierName) : '';
  if (!key) return null;
  const n = m.names.find((x) => normalizeName(x) === key);
  return n ? { key: n, words: m.words, isTaxId: false } : null;
}

export function matchingEntry(item, inv) {
  for (const m of item.members ?? []) {
    const e = memberEntry(m, inv);
    if (e && wordsOk(e, inv)) return e;
  }
  return entries(item).find((e) => sameSupplier(e, inv) && wordsOk(e, inv)) ?? null;
}

/** Every name / tax id a group is known by: its members' (with their words) and its keywords. */
const withWords = (key, words) => (words.length ? `${key} | ${words.join(', ')}` : key);
export const allNames = (item) => [...(item.members ?? []).flatMap((m) => m.names.map((n) => withWords(n, m.words))), ...item.matchers];
export const allTaxIds = (item) => [...(item.members ?? []).flatMap((m) => m.taxIds.map((t) => withWords(t, m.words))), ...item.taxIds];

/** The group of an invoice: the owner's choice for it, else the most specific matching entry. */
export function groupFor(items, inv) {
  if (inv.groupId != null) {
    const chosen = items.find((i) => i.id === inv.groupId);
    if (chosen) return chosen;
  }
  let best = null, bestScore = -1;
  for (const item of items) {
    const e = matchingEntry(item, inv);
    if (!e) continue;
    const score = (e.words.length ? 2 : 0) + (e.isTaxId ? 1 : 0);
    if (score > bestScore) { best = item; bestScore = score; }
  }
  return best;
}

/**
 * Fixed expenses of a period: how many invoices each has. Each invoice counts once; one dated
 * outside the period (an old bill kept in this report) is listed in outsideIds, not counted.
 */
export function checklist(items, invoices) {
  const owner = invoices.map((inv) => groupFor(items, inv));
  return items.filter((i) => i.kind === FIXED).map((item) => {
    const mine = invoices.filter((_, k) => owner[k] === item);
    const ids = mine.filter((inv) => !inv.outsidePeriod).map((inv) => inv.id);
    const outsideIds = mine.filter((inv) => inv.outsidePeriod).map((inv) => inv.id);
    const linked = (item.members ?? []).length > 0 || item.matchers.length > 0 || item.taxIds.length > 0;
    const missing = Math.max(0, item.expectedPerPeriod - ids.length);
    return { item, found: ids.length, ids, outsideIds, linked, missing, complete: linked && missing === 0 };
  });
}

// --- Period.kt: folder "2026-11-12" = year 2026, months 11-12 ---
export function parsePeriod(folder) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(folder ?? '');
  if (!m) return null;
  return { year: +m[1], start: +m[2], end: +m[3], label: `${m[2]}-${m[3]}` };
}

// --- DisplayDates.kt ---
export function displayDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}
export function displayPeriod(start, end) {
  const s = /^(\d{4})-(\d{2})-(\d{2})/.exec(start ?? ''), e = /^(\d{4})-(\d{2})-(\d{2})/.exec(end ?? '');
  if (s && e) {
    const lastDay = new Date(+s[1], +s[2], 0).getDate();
    if (s[3] === '01' && e[1] === s[1] && e[2] === s[2] && +e[3] === lastDay) return `${s[2]}/${s[1]}`;
    if (s[1] === e[1]) return `${s[3]}/${s[2]}–${displayDate(end)}`;
    return `${displayDate(start)}–${displayDate(end)}`;
  }
  return displayDate(start) ?? displayDate(end);
}

// --- AnomalyReport.normalize + ProductCatalog.kt ---
export const normalizeProduct = (d) => String(d).toLowerCase().replace(/["'״׳`.,()\-/*]/g, ' ').replace(/\s+/g, ' ').trim();
export function productKey(description, sku) {
  const code = String(sku ?? '').replace(/[^\p{L}\p{N}]/gu, '');
  return code.length >= 3 ? 'sku:' + code : 'name:' + normalizeProduct(description);
}

/** A maker's barcode of 12 to 14 digits, its last one (the check digit) right: not a supplier's own number, nor one misread. As on the phone. */
export const isBarcode = (code) => /^\d{12,14}$/.test(code) && [...code].reverse().reduce((t, c, i) => t + c * (i % 2 ? 3 : 1), 0) % 10 === 0;
/** Whether [code] is the barcode [real] with one digit misread. */
const misread = (code, real) => code.length === real.length && isBarcode(real) && !isBarcode(code) && [...code].filter((c, i) => c !== real[i]).length === 1;

/**
 * Products a supplier renumbered (as ProductCatalog.mergeRenumbered on the phone): the same name
 * under an old catalog number and then a new one are one product when they never share an invoice
 * and one stopped before the other started. Two real barcodes ([isBarcode]) stay apart: צפניה ברזילי
 * prints "WHITE ALL Hit" for every flavor (owner, 2027-01-02); one read with a wrong digit joins the
 * one it was meant to be. [lines]: "group\0key" → rows. Returns
 * "group\0newest key" → {list, former: older keys}.
 */
function mergeRenumbered(lines) {
  const groups = [...lines].map(([k, rows]) => {
    const dates = rows.map((r) => r.invoiceDate).filter(Boolean).sort();
    const latest = [...rows].sort((a, b) => (a.invoiceDate ?? '').localeCompare(b.invoiceDate ?? '') || a.documentId - b.documentId).at(-1);
    const [g, key] = k.split('\u0000');
    return { g, keys: [key], rows, first: dates[0] ?? '', last: dates.at(-1) ?? '', docs: new Set(rows.map((r) => r.documentId)), name: g + '\u0000' + normalizeProduct(latest.description) };
  });
  const byName = new Map();
  for (const x of groups) { if (!byName.has(x.name)) byName.set(x.name, []); byName.get(x.name).push(x); }
  const out = new Map();
  for (const same of byName.values()) {
    let merged = same;
    if (same.length > 1 && same.every((x) => x.keys[0].startsWith('sku:'))) {
      merged = [];
      // Each number's barcode, one digit misread put right by another of the name; null: no barcode.
      const numbers = same.map((x) => x.keys[0].slice(4));
      const barcode = new Map(numbers.map((n) => [n, (isBarcode(n) ? n : numbers.find((r) => misread(n, r)))?.replace(/^0+/, '') ?? null]));
      const codes = (x) => x.keys.map((k) => barcode.get(k.slice(4))).filter(Boolean);
      for (const x of [...same].sort((a, b) => a.first.localeCompare(b.first))) {
        const [code] = codes(x);
        const fits = (y) => y.last <= x.first && ![...x.docs].some((d) => y.docs.has(d)) && (!code || codes(y).every((c) => c === code));
        let at = code ? merged.findLastIndex((y) => codes(y).includes(code) && fits(y)) : -1;
        if (at < 0 && merged.length && fits(merged.at(-1))) at = merged.length - 1;
        if (at >= 0) {
          const prev = merged[at];
          merged[at] = { ...x, keys: [...x.keys, ...prev.keys], rows: [...prev.rows, ...x.rows], first: prev.first, docs: new Set([...prev.docs, ...x.docs]) };
        } else merged.push(x);
      }
    }
    for (const x of merged) out.set(x.g + '\u0000' + x.keys[0], { list: x.rows, former: x.keys.slice(1) });
  }
  return out;
}

/** Units in a pack the line names ("(10 יח)", "מארז 10 יח'", "מארז*24"); null for none. Not "3pcs". As on the phone. */
export function packSize(description) {
  // "מארז 6 קופסאות … כל קופסא 100 יח'": the pack is of 6 (owner, 2026-12-18).
  const m = /מארז\s*\*?\s*(\d+)/.exec(description) ?? /(\d+)\s*יח(?:ידות|'|׳)?(?![א-ת])/.exec(description);
  const n = m ? parseInt(m[1], 10) : NaN;
  return n >= 2 && n <= 1000 ? n : null;
}

/** Below this a unit (before VAT) is too cheap to be sold alone: the count is what the pack holds. As on the phone. */
export const MIN_UNIT_PRICE = 1;

/**
 * Each line's pack, the owner not having chosen (owner, 2026-12-18), as on the phone: the count its
 * name gives when it names a pack sold to be opened ("מארז", "פאקט", "שישייה") or a unit would cost
 * at least [MIN_UNIT_PRICE]. "פלסטר 48 יח'" at 5.50 is a box of plasters.
 */
export function guessPacks(lines) {
  return lines.map((r) => {
    const n = packSize(r.description);
    if (n == null) return null;
    return /מארז|פאקט|שישי?יה/.test(r.description) || r.unitPrice == null || r.unitPrice / n >= MIN_UNIT_PRICE ? n : null;
  });
}

/**
 * Prices and quantities per unit, whatever the invoice counted (owner, 2026-12-03), as on the
 * phone: not a whole number of packs is of packs; a whole number is of units unless priced as a pack.
 */
export function perUnit(purchases, packs) {
  const ofPacks = (b, n) => b.quantity == null || b.quantity < n || b.quantity % n !== 0;
  const sure = purchases.map((b, i) => {
    const n = packs[i];
    if (b.unitPrice == null || b.unitPrice <= 0) return null;
    if (n == null) return b.unitPrice;
    return ofPacks(b, n) ? b.unitPrice / n : null;
  }).filter((x) => x != null).sort((a, b) => a - b);
  const unit = sure.length ? sure[Math.floor(sure.length / 2)] : null;
  return purchases.map((b, i) => {
    const n = packs[i];
    if (n == null) return b;
    const pack = ofPacks(b, n) ||
      (unit != null && b.unitPrice != null && Math.abs(b.unitPrice / n - unit) <= unit * 0.3 && b.unitPrice > unit * 3);
    return pack ? { ...b, quantity: b.quantity == null ? null : b.quantity * n, unitPrice: b.unitPrice == null ? null : b.unitPrice / n, pack: n } : b;
  });
}

/**
 * Purchases as invoiced, by the unit of the owner's pack of [n]; [named]: the count the product's name
 * gives, if any. A pack the invoices never say is one (owner, 2027-01-01): each line counted packs, also
 * 20 of a pack of 10, unless its price is about a unit's beside the dearest line. As on the phone.
 */
function splitPacks(purchases, n, named) {
  if (named != null) return perUnit(purchases, purchases.map(() => n));
  const whole = Math.max(0, ...purchases.map((b) => b.unitPrice ?? 0));
  return purchases.map((b) => (b.unitPrice != null && b.unitPrice > 0 && b.unitPrice <= (whole / n) * 1.3 ? b
    : { ...b, quantity: b.quantity == null ? null : b.quantity * n, unitPrice: b.unitPrice == null ? null : b.unitPrice / n, pack: n }));
}

/**
 * The owner's choice of a product's pack, {units, byUnit, whole}, from a number too. units 1: no pack,
 * or, of one whose name gives a count, the pack sold whole. byUnit: this supplier's invoices count and
 * price its units, though it sells the pack (owner, 2027-01-01: צפניה ברזילי writes a box of 25 as 25
 * units). whole: sold in the store as the pack. As ProductCatalog.Pack on the phone.
 */
export const packRule = (r) => (r == null ? null : typeof r === 'number' ? { units: r, byUnit: false, whole: false } : { units: r.units, byUnit: !!r.byUnit, whole: !!r.whole });
const times = (v, n) => (v == null ? null : v * n);

/** [purchases] as invoiced, by the owner's choice: per unit, or per pack when it is sold whole (ProductCatalog.ruled). */
function ruled(purchases, { units: n, byUnit, whole }, named) {
  if (n <= 1) return purchases;
  if (byUnit && whole) return purchases.map((b) => ({ ...b, quantity: times(b.quantity, 1 / n), unitPrice: times(b.unitPrice, n), box: n, boxed: true }));
  if (byUnit) return purchases.map((b) => ({ ...b, box: n }));
  return whole ? purchases : splitPacks(purchases, n, named);
}

const exact = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
/** A purchase's quantity in packs, whatever the invoice counted: what is ordered. */
export const packsOf = (b) => (b.quantity == null ? null : b.boxed ? exact(b.quantity) : b.quantity / Math.max(b.pack ?? 1, b.box ?? 1));
/** And in units. */
export const unitsOf = (b) => (b.boxed ? exact(times(b.quantity, b.box)) : b.quantity);
/** What its pack cost, of one shown by the unit; null for none. */
export const packPriceOf = (b) => { const n = Math.max(b.pack ?? 1, b.box ?? 1); return b.unitPrice == null || b.boxed || n < 2 ? null : b.unitPrice * n; };
/** As the invoice has it, before any pack was made of it. */
const asInvoiced = (b) => (b.boxed ? { ...b, quantity: unitsOf(b), unitPrice: times(b.unitPrice, 1 / b.box), box: 1, boxed: false }
  : (b.pack ?? 1) > 1 ? { ...b, quantity: times(b.quantity, 1 / b.pack), unitPrice: times(b.unitPrice, b.pack), pack: 1 } : { ...b, box: 1 });

/** What a product's latest pack and unit cost (before VAT) with the owner's choice, before it is saved (Product.soldAs); units: in its pack. */
export function costsAs(product, choice) {
  const rule = packRule(choice);
  const last = ruled(product.purchases.map(asInvoiced), rule, product.packNamed).filter((b) => b.unitPrice != null).at(-1)?.unitPrice ?? null;
  const units = rule.units > 1 ? rule.units : product.packNamed ?? 1, whole = rule.whole || rule.units === 1;
  return { unit: last == null ? null : whole ? last / units : last, pack: last == null ? null : whole ? last : last * units, units };
}

/**
 * Suppliers (product groups) with their products and invoices.
 * rows: product lines {groupId, groupTitle, documentId, invoiceDate, invoiceNumber, description, sku, quantity, unitPrice, lineTotal}
 * invoices: {groupId, groupTitle, documentId, date, number, amountBeforeVat, total}
 */
export function buildCatalog(rows, invoices, packs = new Map()) {
  const byGroup = new Map();
  const groupOf = (id, title) => {
    if (!byGroup.has(id)) byGroup.set(id, { groupId: id, title, products: [], invoices: [] });
    return byGroup.get(id);
  };
  for (const inv of invoices) groupOf(inv.groupId, inv.groupTitle).invoices.push(inv);
  const lines = new Map();
  for (const r of rows) {
    groupOf(r.groupId, r.groupTitle);
    const k = r.groupId + '\u0000' + productKey(r.description, r.sku);
    if (!lines.has(k)) lines.set(k, []);
    lines.get(k).push(r);
  }
  for (const [k, { list, former }] of mergeRenumbered(lines)) {
    list.sort((a, b) => (a.invoiceDate ?? '').localeCompare(b.invoiceDate ?? '') || a.documentId - b.documentId);
    const last = list[list.length - 1];
    // The owner's choice ([packRule]); else guessed.
    const chosen = packs.get(last.groupId);
    const rule = packRule([k.split('\u0000')[1], ...former].map((x) => chosen?.get(x)).find((x) => x != null));
    const set = rule == null ? null : rule.whole ? 1 : rule.units;
    const named = [...list].reverse().map((r) => packSize(r.description)).find((x) => x != null) ?? null;
    const invoiced = list.map((r) => ({
      date: r.invoiceDate, quantity: r.quantity, unitPrice: r.unitPrice, documentId: r.documentId, invoiceNumber: r.invoiceNumber, orderNumber: r.orderNumber ?? null,
      amount: r.lineTotal ?? (r.quantity != null && r.unitPrice != null ? round2(r.quantity * r.unitPrice) : null),
    }));
    const purchases = rule == null ? perUnit(invoiced, guessPacks(list)) : ruled(invoiced, rule, named);
    const priced = purchases.filter((p) => p.unitPrice != null);
    const before = priced.length >= 2 ? priced[priced.length - 2].unitPrice : null;
    const lastPrice = priced.length ? priced[priced.length - 1].unitPrice : null;
    const packNow = set ?? [...purchases].reverse().find((b) => (b.pack ?? 1) > 1)?.pack ?? 1;
    const packUnits = rule == null ? packNow : rule.units > 1 ? rule.units : named ?? 1;
    byGroup.get(last.groupId).products.push({
      key: k.split('\u0000')[1],
      formerKeys: former,
      name: last.description.trim(),
      sku: [...list].reverse().find((r) => r.sku)?.sku ?? null,
      purchases,
      packNamed: named,
      packSet: set,
      packRule: rule,
      packAsked: named != null || set != null,
      packNow, // units its packs hold as now counted: 1 = whole
      packUnits, // units in its pack, also of one sold whole
      lastPrice,
      lastDate: purchases[purchases.length - 1].date,
      totalQuantity: purchases.reduce((s, p) => s + (p.quantity ?? 0), 0),
      purchaseCount: new Set(purchases.map((p) => p.documentId)).size,
      lastChangePercent: before ? ((lastPrice - before) / before) * 100 : null,
      // A category line (quantity 1, the whole sum as the price) swinging over 30% is not a price change (as on the phone).
      lastChangeIsPrice: priced.length >= 2 && !(priced.slice(-2).every((x) => (x.quantity ?? 1) <= 1) && Math.abs(before ? ((lastPrice - before) / before) * 100 : 0) > 30),
    });
  }
  const out = [...byGroup.values()];
  for (const s of out) {
    s.invoices.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.documentId - b.documentId);
    s.products.sort((a, b) => b.purchaseCount - a.purchaseCount || a.name.localeCompare(b.name, 'he'));
    s.totalBeforeVat = s.invoices.reduce((t, i) => t + (i.amountBeforeVat ?? 0), 0);
    s.totalWithVat = s.invoices.reduce((t, i) => t + (i.total ?? 0), 0);
    const dates = [...s.invoices.map((i) => i.date), ...s.products.map((p) => p.lastDate)].filter(Boolean).sort();
    s.firstPurchase = s.invoices.map((i) => i.date).filter(Boolean).sort()[0] ?? null;
    s.lastPurchase = dates[dates.length - 1] ?? null;
  }
  return out.sort((a, b) => a.title.localeCompare(b.title, 'he'));
}

/** Quantity per month ("YYYY-MM"), oldest first. */
export function quantityByMonth(product) {
  const m = new Map();
  for (const p of product.purchases) {
    if (!p.date || p.date.length < 7) continue;
    const k = p.date.slice(0, 7);
    m.set(k, (m.get(k) ?? 0) + (p.quantity ?? 0));
  }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/** Points on the same day become one (values added up). */
export function sameDayTogether(points, detail) {
  const m = new Map();
  for (const p of points) {
    if (!m.has(p.date)) m.set(p.date, []);
    m.get(p.date).push(p);
  }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, list]) => ({
    date, value: list.reduce((s, p) => s + p.value, 0), detail: list.length > 1 ? detail(list.length) : list[0].detail,
  }));
}

export function cumulative(values) {
  let sum = 0;
  return values.map((v) => (sum = round2(sum + v)));
}

/**
 * Splits each supplier's products into approved ones and those waiting (ProductCatalog.build with
 * approvals): a product is approved when its key or a former key is in [approved] (group id ->
 * Set of keys), or merged into another ([aliases], the same shape). No approvals at all: all are
 * (as the phone does before its first approval).
 */
export function splitApproved(catalog, approved, aliases = new Map()) {
  if (!approved?.size) return catalog.map((s) => ({ ...s, pending: [] }));
  return catalog.map((s) => {
    const ok = approved.get(s.groupId) ?? new Set();
    const merged = aliases.get(s.groupId) ?? new Set();
    const isOk = (p) => [p.key, ...(p.formerKeys ?? [])].some((k) => ok.has(k) || merged.has(k));
    return { ...s, products: s.products.filter(isOk), pending: s.products.filter((p) => !isOk(p)) };
  });
}

// The supplier's products a new one may be (ProductMatcher on the phone): the same catalog
// number, or most of the shorter name's words in the other's.
export const matcherWords = (name) => [...new Set(String(name).toLowerCase().split(/[^\p{L}\p{N}]+/u)
  .filter((w) => w.length >= 2 || (w.length > 0 && /^\d+$/.test(w))))];
const hasLetter = (w) => /\p{L}/u.test(w);
const sameWord = (a, b) => a === b || (a.length >= 3 && b.length >= 3 && hasLetter(a) && (a.startsWith(b) || b.startsWith(a)));
export function matcherScore(a, b) {
  if (!a.length || !b.length) return 0;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const shared = short.filter((w) => long.some((x) => sameWord(w, x)));
  if (!shared.some(hasLetter)) return 0;
  return shared.length / short.length;
}
export function similarProducts(product, candidates, shownName = (p) => p.name, limit = 3) {
  const words = matcherWords(product.name);
  const sku = product.sku?.trim() || null;
  return candidates.filter((c) => c.key !== product.key)
    .map((c) => [c, sku && c.sku?.trim() === sku ? 10 : Math.max(matcherScore(words, matcherWords(c.name)), matcherScore(words, matcherWords(shownName(c))))])
    .filter(([, s]) => s >= 0.5)
    .sort((a, b) => b[1] - a[1] || (b[0].lastDate ?? '').localeCompare(a[0].lastDate ?? ''))
    .slice(0, limit)
    .map(([c]) => c);
}
