// The orders' rules, as the phone's core/Stock.kt: the shared stock list (cloud function "stock")
// read into a state, the open order of each supplier, the message to the supplier, and the
// products' names, colors, models and search. Pure functions, no page here.

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // Kotlin's String order (by UTF-16 units)
const SPACES = /\s+/;
const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_DAYS = 30;

// --- names --------------------------------------------------------------------------------------
const KIT_ONLY = /\b(full kit|vape kit|kit)\b/gi;
const SHORT_SPEC = /^\d+(\.\d+)?(w|mah|ml|pcs)$/i;

/** The invoice's name without "Kit" and the specs (40W, 1500mAh, 3ml, 3pcs); the variant stays. */
export function shortName(name) {
  const base = name.split('(')[0].replace(KIT_ONLY, ' ').split(SPACES).filter((w) => w && !SHORT_SPEC.test(w)).join(' ');
  const variant = name.includes('(') ? '(' + name.slice(name.indexOf('(') + 1).trim().replace(/\)$/, '').trim() + ')' : '';
  return [base, variant].filter((x) => x.trim()).join(' ') || name;
}

/** A series' product by the series and its variant: "Oxva Nexlim Pod (Black Warrior)". */
function seriesName(p) {
  if (!p.series || !p.name.trimEnd().endsWith(')')) return null;
  const variant = p.name.slice(p.name.indexOf('(') + 1).trim().replace(/\)$/, '').trim();
  if (!variant) return null;
  const pod = /^oxva/i.test(p.series) && !/pods$/i.test(p.series) && !/pod$/i.test(p.series);
  return `${p.series}${pod ? ' Pod' : ''} (${variant})`;
}

/** The name the orders show: the owner's short name, a series' name, or the short invoice name. */
export const shown = (p) => withAttrs(p, p.nick || seriesName(p) || shortName(p.name));

// --- attributes (owner, 2026-12-20): size, color, resistance… each a value of its kind's list ------
/** The values of every kind, lower case: words of a name in parentheses that only restate them. */
let knownValues = new Set();
/** Its values in the kinds' order: ["L", "שחור"]. */
export const attrValues = (attrs, types) => (types ?? []).map((t) => attrs?.[t.name]).filter(Boolean);
/**
 * The name and its values, "חולצה טקטית · L · שחור" (as the employees' page): a variant in
 * parentheses made only of values ("(שחור L)") gives way to them; a flavor in it stays.
 */
export function withAttrs(p, base) {
  const vals = p.attrVals ?? [];
  if (!vals.length) return base;
  const b = dropPipes(base, knownValues);
  return `${p.nick ? b : dropValues(b, knownValues)} · ${vals.join(' · ')}`;
}
/**
 * A name whose variant is written between pipes, "מעיל GoNature - HIMALAYA | כחול | L |" (Go Tactical,
 * owner 2026-12-20): the parts that are values give way, even in a name the owner wrote; others ("גבר") stay.
 */
export function dropPipes(base, known) {
  if (!base.includes('|')) return base;
  const [head = '', ...rest] = base.split('|').map((x) => x.trim()).filter(Boolean);
  return [head, ...rest.filter((x) => !known.has(x.toLowerCase()))].join(' ').replace(/\s+/g, ' ').trim();
}
/** [base] without a variant at its end that only restates values: "(שחור L)", " - M". */
export function dropValues(base, known) {
  const restates = (t) => { const w = t.toLowerCase().split(/[\s,/·\-–]+/).filter(Boolean); return w.length > 0 && w.every((x) => known.has(x)); };
  return base.replace(/\s*\(([^()]*)\)\s*$/, (m, v) => (restates(v) ? '' : m)).replace(/\s+[-–]\s+([^-–]+)$/, (m, v) => (restates(v) ? '' : m)).trim();
}
/** A value as written in names: XXL = 2XL, XXXL = 3XL; 0.6ohm = 0.6Ω, 1Ω = 1.0Ω; final Hebrew letters as others. */
export function canon(t) {
  let x = String(t).trim().toLowerCase().replace(/[ךםןףץ]/g, (c) => FINALS[c]);
  const r = x.match(/^(\d+(?:\.\d+)?)\s*(?:ohm|ω|Ω)$/i);
  if (r) return `${parseFloat(r[1])}Ω`;
  const xs = x.match(/^(x{2,})l$/);
  if (xs) return `${xs[1].length}xl`;
  return x;
}

/**
 * Attributes read off the products' names, for the owner to approve (owner, 2026-12-20): for each
 * product with none yet, the kinds offered in its category whose one value its name says ("- XL",
 * "(0.6ohm)", "שחורה"). A kind its name names two values of ("S-M") is left out. [{p, attrs}].
 */
export function suggestAttrs(products, types) {
  const out = [];
  for (const p of products) {
    if (p.hidden || p.sameAs || Object.keys(p.attrs ?? {}).length) continue;
    const kinds = (types ?? []).filter((t) => (t.cats ?? []).includes(p.cat) || (p.sub && (t.cats ?? []).includes(`${p.cat} › ${p.sub}`)));
    if (!kinds.length) continue;
    const words = `${p.name} ${p.nick ?? ''}`.split(/[\s()[\],/·|\-–]+/).filter(Boolean).map(canon);
    const attrs = {};
    for (const t of kinds) {
      const hits = t.values.filter((v) => { const c = canon(v); return words.some((w) => w === c || (w.length > 2 && w.endsWith('ה') && w.slice(0, -1) === c)); });
      if (hits.length === 1) attrs[t.name] = hits[0];
    }
    if (Object.keys(attrs).length) out.push({ p, attrs });
  }
  return out;
}

/** The kinds as the list gives them, kept for the names. */
export function useTypes(types) {
  knownValues = new Set((types ?? []).flatMap((t) => (t.values ?? []).map((x) => String(x).toLowerCase())));
  return types ?? [];
}
/** The name without its variant in parentheses (versions are named "root (variant)"). */
export const root = (p) => p.name.replace(/\s*\(.*\)\s*$/, '').trim();

const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
const PUNCT = /["'׳״`.,()\-_/+]/g;
/** For search: lower case, no punctuation or niqqud, Hebrew final letters as regular ones. */
export const normalize = (text) => String(text ?? '').toLowerCase().replace(/[֑-ׇ]/g, '').replace(/[ךםןףץ]/g, (c) => FINALS[c])
  .replace(PUNCT, ' ').replace(/\s+/g, ' ').trim();

/** Every word of [query] is in the product's names, other names, code or barcodes. */
export function matches(p, query, supplier = '') {
  const hay = normalize([p.nick, p.name, p.sku, supplier, ...p.aliases, ...p.codes].join(' '));
  return normalize(query).split(' ').filter(Boolean).every((w) => hay.includes(w));
}

// --- colors -------------------------------------------------------------------------------------
const COLORS = [
  ['שחור', 0x1A1A1A], ['black', 0x1A1A1A], ['לבנ', 0xFFFFFF], ['white', 0xFFFFFF], ['אדומ', 0xC62828], ['red', 0xC62828],
  ['כחול', 0x1E5AA8], ['blue', 0x1E5AA8], ['נייבי', 0x1B2A4A], ['navy', 0x1B2A4A], ['תכלת', 0x6EC1E4], ['טורקיז', 0x1AA6A6], ['turquoise', 0x1AA6A6],
  ['ירוק', 0x2E7D32], ['green', 0x2E7D32], ['זית', 0x5B6236], ['olive', 0x5B6236], ['חאקי', 0xB5A36A], ['khaki', 0xB5A36A],
  ['קויוט', 0x81613C], ['coyote', 0x81613C], ['טאנ', 0xC8A878], ['tan', 0xC8A878], ['בז', 0xD9C7A3], ['beige', 0xD9C7A3],
  ['חומ', 0x6D4C2F], ['brown', 0x6D4C2F], ['אפור', 0x8A8A8A], ['grey', 0x8A8A8A], ['gray', 0x8A8A8A], ['צהוב', 0xF2C200], ['yellow', 0xF2C200],
  ['כתומ', 0xEF7D1A], ['orange', 0xEF7D1A], ['ורוד', 0xE88BB0], ['pink', 0xE88BB0], ['סגול', 0x7B3FA0], ['purple', 0x7B3FA0],
  ['זהב', 0xC9A227], ['gold', 0xC9A227], ['כספ', 0xBFC4C8], ['כסופ', 0xBFC4C8], ['silver', 0xBFC4C8], ['בורדו', 0x6E1A2B],
  ['מולטיקאמ', null], ['מולטיקמ', null], ['multicam', null], ['camo', null], ['הסוואה', null],
];
const NO_COLORS = ['קיוסק', 'טבק', 'עישון', 'שתייה'];
const ENDINGS = ['', 'ה', 'ימ', 'ות', 'י', 's'];

/** The colors named in [text], in order (at most three); rgb null is camouflage. */
export function colors(text) {
  const out = new Map();
  for (const word of normalize(text).split(' ').map((w) => [...w].filter((c) => /[\p{L}\p{N}]/u.test(c)).join(''))) {
    const forms = word.length > 3 && 'ובה'.includes(word[0]) ? [word, word.slice(1)] : [word];
    let hit = null;
    for (const w of forms) { hit = COLORS.find(([c]) => ENDINGS.some((e) => w === c + e)); if (hit) break; }
    if (!hit) continue;
    if (!out.has(hit[1])) out.set(hit[1], { word: hit[0], rgb: hit[1] });
  }
  // "ירוק זית" is olive, not green and olive.
  if (out.has(0x5B6236)) out.delete(0x2E7D32);
  const n = ` ${normalize(text)} `;
  const mix = MIXED.some((m) => n.includes(`${m} `)); // "במגוון צבעים" too
  return mix ? [{ word: 'mix', rgb: null, mix: true }, ...[...out.values()].slice(0, 2)] : [...out.values()].slice(0, 3);
}

/** A product's colors: its exact ones (from the maker), else those in its names (not for flavors). */
export const productColors = (p) => (p.swatches.length ? p.swatches.map((rgb) => ({ word: '', rgb }))
  : NO_COLORS.some((w) => p.cat.includes(w)) ? [] : colors(`${p.name} ${p.nick}`));

/** Hebrew names of the colors, by how they look (Stock.NAMES). */
const COLOR_NAMES = new Map([
  [0x1A1A1A, 'שחור'], [0xFFFFFF, 'לבן'], [0xC62828, 'אדום'], [0x1E5AA8, 'כחול'], [0x1B2A4A, 'נייבי'],
  [0x6EC1E4, 'תכלת'], [0x1AA6A6, 'טורקיז'], [0x2E7D32, 'ירוק'], [0x5B6236, 'ירוק זית'], [0xB5A36A, 'חאקי'],
  [0x81613C, 'קויוט'], [0xC8A878, 'טאן'], [0xD9C7A3, 'בז׳'], [0x6D4C2F, 'חום'], [0x8A8A8A, 'אפור'],
  [0xF2C200, 'צהוב'], [0xEF7D1A, 'כתום'], [0xE88BB0, 'ורוד'], [0x7B3FA0, 'סגול'], [0xC9A227, 'זהב'],
  [0xBFC4C8, 'כסוף'], [0x6E1A2B, 'בורדו'], [null, 'הסוואה'],
]);
/** Words for several colors at once (as normalize makes them). */
const MIXED = ['מגוונ צבעימ', 'צבעימ שונימ', 'צבעוני', 'צבעונית', 'צבעוניימ', 'צבעוניות', 'multicolor', 'multi color', 'assorted colors'];
const COLOR_FIELDS = ['צבע', 'צבעים', 'גוון'];
const colorName = (c) => (c.mix ? 'מגוון צבעים' : c.word ? COLOR_NAMES.get(c.rgb) ?? '' : '');

/**
 * The color shown under a product's name (Stock.colorTag): what its spec says ("צבע: ירוק זית")
 * as written, else the color words in its names; null when none is said (owner, 2026-12-18).
 */
export function colorTag(names, spec = '', exact = [], noColors = false) {
  const own = exact.map((rgb) => ({ word: '', rgb }));
  for (const line of String(spec ?? '').split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0 || i > 40 || !COLOR_FIELDS.includes(line.slice(0, i).trim())) continue;
    const value = line.slice(i + 1).trim();
    if (value) return { swatches: own.length ? own : colors(value), label: value };
  }
  // At a supplier of flavors ("Black Cuba") only "מגוון צבעים" is a color.
  const named = colors(names).filter((c) => !noColors || c.mix);
  const swatches = own.length && !noColors ? own : named;
  return swatches.length ? { swatches, label: named.map(colorName).join(', ') } : null;
}

/** A product's color under its name. */
export const productColorTag = (p) => colorTag(`${p.name} ${p.nick}`, p.spec, p.swatches, noColors(p.cat));
/** A category where a color word is a flavor or a brand ("Black Cuba"), not a color. */
export const noColors = (cat) => NO_COLORS.some((w) => String(cat ?? '').includes(w));

// --- the state ----------------------------------------------------------------------------------
const strings = (a) => (Array.isArray(a) ? a.map(String).filter((x) => x.trim()) : []);
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);

/** No supplier gets catalog numbers unless the owner turns it on, but Go Tactical (owner, 2026-12-23). */
export const codesByDefault = (title) => { const t = String(title ?? '').toLowerCase().replace(/[\s\-_]+/g, ' '); return ['go tactical', 'gotactical', 'גו טקטיקל'].some((x) => t.includes(x)); };

/** Whether a supplier's catalog numbers are used: as the owner set it, else by its name (owner, 2026-12-23). */
export const sendsCodes = (sup) => (typeof sup?.withCodes === 'boolean' ? sup.withCodes : codesByDefault(sup?.title));
/** The suppliers whose invoices list their products, by name without spaces and marks (owner, 2026-12-26). */
const COMPARED = ['חיילמצטיין', 'טקטיקלזון', 'tacticalzone', 'עומרזינגר', 'vapestation', 'וייפסטיישן', 'גיקסיג', 'geekcig', 'machsanit', 'מחסנית2020', 'צפניהברזילי', 'גיאסיף', 'גוטקטיקל', 'gotactical', 'הודוהדר'];
/** Whether a supplier's invoices are compared to its orders before the owner set it: only those of [COMPARED]. */
export const comparesByDefault = (title) => { const t = String(title ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); return COMPARED.some((x) => t.includes(x)); };
/** Whether a supplier's invoices are compared to its orders: as the owner set it, else by its name. */
export const compares = (sup) => (typeof sup?.compare === 'boolean' ? sup.compare : comparesByDefault(sup?.title));
/** A product's catalog numbers to copy (owner, 2026-12-23), [{title, sku}]: at each of its [sources] ({sid, product}) whose supplier's numbers are used. */
export const codesToCopy = (sources, suppliers) => sources.flatMap(({ sid, product }) => {
  const sup = suppliers.find((x) => String(x.id) === String(sid)), sku = String(product?.sku ?? '').trim();
  return sup && sku && (sup.sendsCodes ?? sendsCodes(sup)) ? [{ title: sup.title ?? '', sku }] : [];
});

/** The list as read from the cloud ("init"), as the phone's Stock.State. */
export function stateOf(raw) {
  const types = useTypes((raw.attrTypes ?? []).map((t) => ({ name: t.name ?? '', values: strings(t.values), usual: strings(t.usual), cats: strings(t.cats) })));
  const all = (raw.products ?? []).map((x) => ({
    attrs: x.attrs && typeof x.attrs === 'object' ? { ...x.attrs } : {}, attrVals: attrValues(x.attrs, types),
    id: String(x.id), sid: String(x.sid ?? ''), name: x.name ?? '', nick: x.nick ?? '', sku: x.sku ?? '', last: x.last ?? '',
    lastQty: numOrNull(x.lastQty), count: x.count ?? 0, hidden: !!x.hidden, byVariants: !!x.byVariants,
    manual: !!x.manual || String(x.id).startsWith('m:'), ignored: !!x.ignored, cat: x.cat ?? '', sub: x.sub ?? '',
    aliases: [...strings(x.aliases), ...strings(x.learned)], codes: strings(x.codes), spec: x.spec ?? '', image: x.image ?? '', series: x.series ?? '',
    facts: x.facts?.items?.length ? { title: x.facts.title ?? '', items: x.facts.items.map((f) => [f.k ?? '', f.v ?? '']) } : null,
    swatches: strings(x.swatches).map((s) => parseInt(s.replace(/^#/, ''), 16)).filter(Number.isFinite),
    sameAs: x.sameAs ?? '', alsoFrom: strings(x.alsoFrom), price: numOrNull(x.price) > 0 ? +x.price : null,
    // A price an employee wrote, waiting for the owner; line: the series it was asked for, all at once (cloud/stock/catalog.js linePrice).
    ask: numOrNull(x.ask?.price) > 0 ? { price: +x.ask.price, by: x.ask.by ?? '', at: numOrNull(x.ask.at) ?? 0, line: x.ask.line ?? '' } : null,
    // Barcodes the employees suggested for it, waiting for the owner (cloud/stock/barcodes.js).
    codeAsks: (x.codeAsks ?? []).map((a) => ({ code: String(a.code ?? ''), by: a.by ?? '', at: numOrNull(a.at), keep: !!a.keep })).filter((a) => a.code),
  }));
  const s = {
    me: raw.me?.name ?? '', owner: !!raw.me?.owner,
    suppliers: (raw.suppliers ?? []).map((x) => ({ id: String(x.id), title: x.title ?? '', phone: x.phone ?? '',
      // Its orders carry its catalog numbers.
      sendsCodes: sendsCodes(x),
      // Its orders name the products as its invoices do, not by the owner's short names (owner, 2027-01-01).
      invoiceNames: x.invoiceNames === true,
      // There is a goods receipt with it, and its invoices are compared to its orders.
      compares: compares(x) })),
    products: all.filter((p) => !p.sameAs), linked: all.filter((p) => p.sameAs),
    categories: (raw.categories ?? []).map((c) => ({ name: c.name ?? '', subs: strings(c.subs) })),
    attrTypes: types,
    reports: (raw.reports ?? []).map((r) => ({
      id: String(r.id), pid: r.pid || null, sid: r.sid || null, text: r.text ?? '', level: r.level === 'out' ? 'out' : 'low',
      left: numOrNull(r.left), note: r.note ?? '', by: r.by ?? '', at: numOrNull(r.at), qty: numOrNull(r.qty),
      orderedAt: numOrNull(r.orderedAt), closed: !!r.closed, code: r.code ?? '', to: r.to || null,
      // What was sent to the supplier, and how a product that didn't arrive was settled (receiving.js).
      sentQty: numOrNull(r.sentQty), sentTo: r.sentTo || null, settled: r.settled || null, settledAt: numOrNull(r.settledAt), noStock: !!r.noStock,
      // Of a product not in the list, taken by the employee who scanned it.
      photo: r.photo ?? '',
      // Filled in for a delivery that its invoice opened, or that was opened by hand (receiving.js).
      delivery: r.delivery || null,
    })),
  };
  // Ordered already and still waiting in the goods receipt: not to be ordered again, {pid, message} (cloud/stock/deliveries.js).
  s.onWay = (p) => (raw.onWay ?? []).filter((w) => w.pid === p.id).at(-1) ?? null;
  const byId = new Map(all.map((p) => [p.id, p]));
  /** The product; a linked one stands for the product it is linked into. */
  s.product = (id) => { const p = id == null ? null : byId.get(id); return p?.sameAs ? byId.get(p.sameAs) ?? p : p ?? null; };
  /**
   * The barcodes waiting for the owner's approval, newest first: the product suggested, who suggested it, the
   * open report made by this barcode (or null), and the product it is taken off when approved (or null).
   */
  s.codeAsks = all.flatMap((p) => p.codeAsks.map((ask) => ({ ...ask, product: s.product(p.id) ?? p,
    report: s.reports.find((r) => !r.closed && !r.pid && barcodeKey(r.code) === barcodeKey(ask.code)) ?? null,
    from: ask.keep ? null : all.find((o) => o !== p && o.codes.some((c) => barcodeKey(c) === barcodeKey(ask.code))) ?? null })))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  s.supplier = (id) => (id == null ? null : s.suppliers.find((x) => x.id === id) ?? null);
  /** The products linked into [p]: the same item from other suppliers. */
  s.linkedTo = (p) => s.linked.filter((x) => x.sameAs === p.id);
  /** Where [p] can be ordered: its own supplier, those linked into it, and the others named. */
  /** The products of supplier [sid] that can be linked into [p] as the same item; one that others are linked into is not. */
  s.linkable = (p, sid) => s.products.filter((x) => x.sid === sid && x.id !== p.id && !x.ignored && !s.linkedTo(x).length);
  s.sources = (p) => [{ sid: p.sid, product: p }, ...s.linkedTo(p).map((x) => ({ sid: x.sid, product: x })), ...p.alsoFrom.map((sid) => ({ sid, product: null }))]
    .filter((x, i, list) => list.findIndex((y) => y.sid === x.sid) === i);
  /** The supplier [p] is ordered from by default: the one bought from last (its own on a tie). */
  s.orderSupplier = (p) => {
    let best = null;
    for (const x of [p, ...s.linkedTo(p)]) if (!best || cmp(best.last, x.last) < 0) best = x;
    return best?.last ? best.sid : p.sid;
  };
  /** The supplier a report is ordered from: the owner's choice, else the product's default. */
  s.reportSupplier = (r) => (r.to && s.supplier(r.to) ? r.to : (() => { const p = s.product(r.pid); return p ? s.orderSupplier(p) : r.sid; })());
  return s;
}

// --- orders -------------------------------------------------------------------------------------
const lineOf = (report, product, code = product?.sku ?? null, box = 1) => ({
  report, product, code,
  title: product ? shown(product) : report.text,
  /** What to order: the owner's quantity, else the last purchase's. */
  quantity: report.qty ?? product?.lastQty ?? null,
  /** Units in its pack at a supplier that counts them ([boxAt]): one pack is asked of it as so many units. */
  box,
  /** [quantity] as the supplier counts it. */
  get sentQuantity() { return this.quantity == null ? null : this.quantity * box; },
});

/**
 * Units in [p]'s pack at [sid], when that supplier's invoices count units (owner, 2027-01-01: a box of 25
 * is ordered from צפניה ברזילי as 25 units, and from הוד והדר as one); else 1. [boxes]: by the products'
 * ids. A version added by hand goes by the invoiced product it is of.
 */
function boxAt(s, p, sid, boxes) {
  if (!boxes?.size || !p || sid == null) return 1;
  const there = sid === p.sid ? p : s.sources(p).find((x) => x.sid === sid)?.product;
  if (!there) return 1;
  const of = there.manual ? s.products.find((x) => !x.manual && x.sid === there.sid && x.name.trim() === root(there)) : null;
  return boxes.get(there.id) ?? boxes.get(of?.id) ?? 1;
}

/** A product's code at [sid]: its own product's there when linked to one of that supplier. */
function codeAt(s, p, sid) {
  if (!p || sid == null || sid === p.sid) return p?.sku ?? null;
  return s.sources(p).find((x) => x.sid === sid)?.product?.sku ?? null;
}

/**
 * A product's name as the invoices of [sid] write it, for the order sent there (owner, 2027-01-01); null where
 * there is none: not bought from it yet, or made by hand. Products its invoices name alike are told apart by their attributes.
 */
export function invoiceNameAt(s, p, sid) {
  const own = !p ? null : sid === p.sid ? p : s.sources(p).find((x) => x.sid === sid)?.product;
  const name = own && !own.manual ? own.name.trim() : '';
  if (!name) return null;
  const alike = [...s.products, ...s.linked].some((x) => x.sid === sid && x.id !== own.id && normalize(x.name) === normalize(name));
  const vals = own.attrVals.length ? own.attrVals : p.attrVals;
  return alike ? [name, ...vals.filter((v) => !normalize(name).split(' ').includes(normalize(v)))].join(' · ') : name;
}

/** The open reports by supplier (by its title), "out" first; those without a supplier last. [sent]: a line's name in the order, when it is not its title; [boxes]: the packs invoiced by the unit ([boxAt]). */
export function openOrders(s, boxes = null) {
  const groups = new Map();
  for (const r of s.reports.filter((x) => !x.closed)) {
    const sid = s.reportSupplier(r);
    if (!groups.has(sid)) groups.set(sid, []);
    groups.get(sid).push(lineOf(r, s.product(r.pid)));
  }
  return [...groups].map(([sid, lines]) => ({
    supplier: s.supplier(sid),
    lines: lines.map((l) => Object.assign(lineOf(l.report, l.product, codeAt(s, l.product, sid), boxAt(s, l.product, sid, boxes)), { sent: s.supplier(sid)?.invoiceNames ? invoiceNameAt(s, l.product, sid) : null }))
      .sort((a, b) => ((a.report.level !== 'out') - (b.report.level !== 'out')) || cmp(a.title, b.title)),
  })).sort((a, b) => ((a.supplier == null) - (b.supplier == null)) || cmp(a.supplier?.title ?? '', b.supplier?.title ?? ''));
}

/** Orders waiting over a day without being sent: the suppliers whose oldest open report is older than a day. */
export const staleOrders = (s, now) => openOrders(s).filter((o) => o.lines.some((l) => l.report.orderedAt == null && (l.report.at ?? now) < now - DAY_MS));

/** Ordered lately, newest first; only from the supplier of [order] when given. */
export const recentOrders = (s, order = null, now = Date.now()) => s.reports.filter((r) => r.closed && r.orderedAt != null && !r.delivery)
  // The list goes further back, for the goods receipt.
  .filter((r) => r.orderedAt >= now - RECENT_DAYS * DAY_MS)
  .filter((r) => !order || s.supplier(s.reportSupplier(r))?.id === order.supplier?.id)
  .sort((a, b) => b.orderedAt - a.orderedAt).map((r) => lineOf(r, s.product(r.pid)));

/** An Israeli phone number for a WhatsApp link (972…), or null. */
export function whatsappNumber(phone) {
  const d = String(phone ?? '').replace(/\D/g, '');
  if (d.startsWith('972') && d.length >= 11 && d.length <= 12) return d;
  if (d.startsWith('0') && d.length >= 9 && d.length <= 10) return '972' + d.slice(1);
  return null;
}

export const quantity = (q) => String(q);

const RLM = '‏';
const LRM = '\u200E';
/** A line's catalog number at the supplier, as sent to it: left to right whatever is around it; null for none. */
export const codeText = (l) => { const c = String(l.code ?? '').trim(); return c ? `מק״ט ${LRM}${c}${LRM}` : null; };
/** A line's name as sent to the supplier. */
export const sentName = (l) => (l.sent || l.title).trim();
/** The message to the supplier: the names with the quantities, [withCodes] the catalog numbers too (by the supplier's setting), each line kept right to left. */
export function orderMessage(lines, withCodes = false) {
  let t = RLM + 'שלום, אשמח להזמין:\n';
  for (const l of lines) {
    t += RLM + '• ' + sentName(l) + RLM;
    const code = withCodes ? codeText(l) : null;
    if (code) t += ' · ' + code + RLM;
    if (l.sentQuantity != null) t += ` – ${quantity(l.sentQuantity)} יח'` + RLM;
    t += '\n';
  }
  return t + RLM + 'תודה!';
}

/** The words sent with the order's table picture. */
export const orderPictureText = RLM + 'שלום, אשמח להזמין לפי הטבלה המצורפת.\n' + RLM + 'תודה!';

// --- barcodes -----------------------------------------------------------------------------------
const barcodeKey = (c) => String(c ?? '').replace(/\D/g, '').replace(/^0+/, '');
const skuIsBarcode = (sku) => String(sku ?? '').replace(/\D/g, '').length >= 6;

/** The product with this barcode: learned by scanning, else its catalog number on the invoices. */
export function byCode(s, code) {
  const c = barcodeKey(code);
  if (c.length < 6) return null;
  const all = [...s.products, ...s.linked];
  const hit = all.find((p) => p.codes.some((x) => barcodeKey(x) === c)) ?? all.find((p) => skuIsBarcode(p.sku) && barcodeKey(p.sku) === c);
  return hit ? s.product(hit.id) : null;
}

// --- browsing: models, families, folders --------------------------------------------------------
const KIT = /\b(pod kit|vape kit|full kit|kit)\b/gi;
const SPEC = /^\d+(\.\d+)?(w|mah|ml|pcs|ohm)$/i;
/** A product's model: its invoice name without the variant, "Pod Kit" and the specs. */
export const model = (name) => name.split('(')[0].replace(KIT, ' ').split(SPACES).filter((w) => w && !SPEC.test(w)).join(' ').trim();

/** A series under a family named by hand: "סיכות כומתה / סיכת כומתה חי"ר". */
export const FAMILY = ' / ';
/** The series' own name, without its family. */
export const seriesLabel = (label) => (label.includes(FAMILY) ? label.slice(label.indexOf(FAMILY) + FAMILY.length) : label);

/** A folder's picture: the one its products share, else none. */
export function folderImage(products) {
  const imgs = [...new Set(products.map((p) => p.image).filter((x) => x.trim()))];
  return imgs.length === 1 ? imgs[0] : '';
}

/** Where a name's clothing size stands, smallest first; 0 for no size. */
export function sizeRank(name) {
  const m = name.trim().match(/(?:^|[\s\-–(])(\d?X*[SML]|\d?XL)\)?\s*$/i);
  if (!m) return 0;
  const size = m[1].toUpperCase();
  const letter = size[size.length - 1];
  const x = [...size].filter((c) => c === 'X').length + (/\d/.test(size[0]) ? +size[0] - 1 : 0);
  return letter === 'S' ? 10 - x : letter === 'M' ? 20 : 30 + x;
}

const latin = (w) => /[a-z]/i.test(w);
/** [products] by model ("Nexlim", "Xlim Go 2"), labelled without the maker's name they all start with; by label. */
export function models(products) {
  const groups = new Map();
  for (const p of products) {
    const k = (p.series || model(p.name)).toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const list = [...groups.values()].map((g) => [g[0].series || model(g[0].name), g]);
  const words = list.map(([label]) => label.split(' '));
  let n = 0;
  while (list.length > 1 && words.every((w) => w.length > n + 1 && w[n].toLowerCase() === words[0][n].toLowerCase()) && latin(words[0][n])) n++;
  return list.map(([label, g]) => ({ label: label.split(' ').slice(n).join(' ') || label, products: g }))
    .sort((a, b) => cmp(a.label.toLowerCase(), b.label.toLowerCase()));
}

/** One product per name shown: the one bought last standing for the others. */
export function oneEach(products) {
  const groups = new Map();
  for (const p of products) {
    const k = normalize(shown(p));
    const best = groups.get(k);
    if (!best || cmp(best.last, p.last) < 0 || (best.last === p.last && best.count < p.count)) groups.set(k, p);
  }
  return [...groups.values()];
}

/** The versions added by hand to [base] (flavor, color, size), not hidden; by name. */
export const variantsOf = (s, base) => (root(base) !== base.name.trim() ? []
  : s.products.filter((p) => p.manual && p.sid === base.sid && p.id !== base.id && !p.hidden && p.name.startsWith(root(base) + ' ('))
    .sort((a, b) => cmp(shown(a).toLowerCase(), shown(b).toLowerCase())));

// --- local testing ------------------------------------------------------------------------------
/**
 * A made-up shared list for local testing (?dev on localhost): suppliers, products, reports and
 * employees invented here, and the cloud's operations applied to them in this page only.
 */
export function devStock() {
  const now = Date.now(), H = 3600e3;
  const svg = (fill) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect x="8" y="4" width="24" height="32" rx="6" fill="${fill}"/></svg>`);
  const data = {
    me: { name: 'בעל החנות', owner: true },
    suppliers: [
      { id: '101', title: 'אדום ציוד טקטי', phone: '050-1234567' }, { id: '102', title: 'ענן אידוי בע"מ', phone: '' },
      { id: '103', title: 'קיוסק המרכז', phone: '' }, { id: '104', title: 'שטח פלוס', phone: '' },
    ],
    categories: [
      { name: 'ציוד טקטי', subs: ['חולצות', 'כומתות וסיכות'] }, { name: 'אידוי', subs: ['מכשירים', 'נוזלים'] }, { name: 'שתייה', subs: [] },
    ],
    attrTypes: [
      { name: 'מידה', values: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'], usual: ['S', 'M', 'L', 'XL', 'XXL'], cats: ['ציוד טקטי › חולצות'] },
      { name: 'צבע', values: ['שחור', 'זית', 'קויוט'], usual: ['שחור', 'זית'], cats: ['ציוד טקטי › חולצות'] },
      { name: 'התנגדות', values: ['0.4Ω', '0.6Ω', '0.8Ω'], usual: ['0.6Ω', '0.8Ω'], cats: [] },
    ],
    products: [
      { id: '101:a1', sid: '101', name: 'חולצה טקטית שחורה - S', sku: '7290001110011', last: '2026-11-20', lastQty: 6, count: 8, cat: 'ציוד טקטי', sub: 'חולצות', series: 'חולצה טקטית', attrs: { 'מידה': 'S', 'צבע': 'שחור' } },
      { id: '101:a2', sid: '101', name: 'חולצה טקטית שחורה - M', sku: '7290001110028', last: '2026-11-20', lastQty: 10, count: 9, cat: 'ציוד טקטי', sub: 'חולצות', series: 'חולצה טקטית' },
      { id: '101:a3', sid: '101', name: 'חולצה טקטית שחורה - XL', sku: 'A-33', last: '2026-10-02', lastQty: 4, count: 3, cat: 'ציוד טקטי', sub: 'חולצות', series: 'חולצה טקטית' },
      { id: '101:a4', sid: '101', name: 'חולצה דרייפיט זית - M', sku: 'A-40', last: '2026-09-15', lastQty: 5, count: 2, cat: 'ציוד טקטי', sub: 'חולצות', series: 'חולצה דרייפיט' },
      { id: '101:a5', sid: '101', name: 'חולצה דרייפיט קויוט - L', sku: 'A-41', last: '2026-09-15', lastQty: 5, count: 2, cat: 'ציוד טקטי', sub: 'חולצות', series: 'חולצה דרייפיט' },
      { id: '101:b1', sid: '101', name: 'כומתה גולני', nick: 'כומתה חומה', sku: 'B-1', last: '2026-11-01', lastQty: 12, count: 14, cat: 'ציוד טקטי', sub: 'כומתות וסיכות', spec: 'מידות: 54–60\nבד: צמר\nלכבס ביד בלבד.' },
      { id: '101:b2', sid: '101', name: 'סיכת לוחם חוד', sku: 'B-2', last: '2026-11-01', lastQty: 20, count: 6, cat: 'ציוד טקטי', sub: 'כומתות וסיכות', series: 'סיכות כומתה / סיכת לוחם', codes: ['7290009990012'] },
      { id: '101:b3', sid: '101', name: 'סיכת לוחם זהב', sku: 'B-3', last: '2026-10-11', lastQty: 20, count: 5, cat: 'ציוד טקטי', sub: 'כומתות וסיכות', series: 'סיכות כומתה / סיכת לוחם' },
      { id: '101:c1', sid: '101', name: 'רצועה לנשק מולטיקאם', sku: 'C-1', last: '2026-08-01', lastQty: 3, count: 2, cat: 'ציוד טקטי', sub: '', codeAsks: [{ code: '7290009990012', by: 'אורי', at: now - 5 * H }] },
      { id: '104:c1', sid: '104', name: 'Weapon Sling Multicam', sku: '55-01', last: '2026-11-25', lastQty: 4, count: 1, sameAs: '101:c1' },
      { id: '102:v1', sid: '102', name: 'OXVA Xlim Go 30W Pod Kit (Black)', sku: '6941291500011', last: '2026-11-28', lastQty: 5, count: 7, cat: 'אידוי', sub: 'מכשירים', series: 'Oxva Xlim Go', image: svg('#222'),
        facts: { title: 'Xlim Go', items: [{ k: 'הספק', v: '5–30W' }, { k: 'סוללה', v: '1000mAh' }] } },
      { id: '102:v2', sid: '102', name: 'OXVA Xlim Go 30W Pod Kit (Pink)', sku: '6941291500028', last: '2026-11-28', lastQty: 5, count: 4, cat: 'אידוי', sub: 'מכשירים', series: 'Oxva Xlim Go', image: svg('#E88BB0') },
      { id: '102:v3', sid: '102', name: 'OXVA Xlim Pro 2 Kit (Blue)', sku: '6941291500035', last: '2026-11-10', lastQty: 3, count: 3, cat: 'אידוי', sub: 'מכשירים', series: 'Oxva Xlim Pro 2' },
      { id: '102:v4', sid: '102', name: 'OXVA Xlim Pro 2 Kit (Red)', sku: '6941291500042', last: '2026-11-10', lastQty: 3, count: 2, cat: 'אידוי', sub: 'מכשירים', series: 'Oxva Xlim Pro 2' },
      { id: '102:v5', sid: '102', name: 'Vaporesso Xros 4 (Silver)', sku: 'VX4-S', last: '2026-10-20', lastQty: 2, count: 2, cat: 'אידוי', sub: 'מכשירים', series: 'Vaporesso Xros 4' },
      { id: '102:v6', sid: '102', name: 'Vaporesso Xros 4 (Black)', sku: 'VX4-B', last: '2026-10-20', lastQty: 2, count: 3, cat: 'אידוי', sub: 'מכשירים', series: 'Vaporesso Xros 4' },
      { id: '102:l1', sid: '102', name: 'נוזל מנגו קרח 30ml', sku: 'L-11', last: '2026-11-28', lastQty: 10, count: 11, cat: 'אידוי', sub: 'נוזלים', aliases: ['מנגו'] },
      { id: '102:l2', sid: '102', name: 'נוזל תות בננה 30ml', sku: 'L-12', last: '2026-11-28', lastQty: 10, count: 6, cat: 'אידוי', sub: 'נוזלים', alsoFrom: ['103'] },
      { id: '102:l3', sid: '102', name: 'BESTLIFE FLAVOR', sku: 'BL', last: '2026-11-02', lastQty: 6, count: 4, cat: 'אידוי', sub: 'נוזלים', byVariants: true },
      { id: 'm:l3a', sid: '102', name: 'BESTLIFE FLAVOR (תות)', manual: true, cat: 'אידוי', sub: 'נוזלים' },
      { id: '103:d1', sid: '103', name: 'קולה זירו 330 מ"ל', sku: '7290110115', last: '2026-12-01', lastQty: 48, count: 20, cat: 'שתייה' },
      { id: '103:d2', sid: '103', name: 'מים מינרליים 1.5 ליטר', sku: '7290000066', last: '2026-12-01', lastQty: 24, count: 18, cat: 'שתייה' },
      { id: '103:x1', sid: '103', name: 'שקית משלוח', sku: '', last: '2026-12-01', count: 20, hidden: true },
      { id: '103:x2', sid: '103', name: 'מצית גז', sku: 'Z-9', last: '2026-07-01', lastQty: 50, count: 2, cat: '' },
      { id: '103:s1', sid: '103', name: 'ביסלי גריל 70 גרם', last: '2026-12-01', lastQty: 24, count: 9, cat: 'שתייה', codeAsks: [{ code: '7290000111117', by: 'נועה', at: now - 0.3 * H }] },
    ],
    reports: [
      { id: 'r1', pid: '101:a2', level: 'out', left: 0, by: 'נועה', at: now - 2 * H, note: 'לקוחות שאלו גם על L' },
      { id: 'r2', pid: '101:b2', level: 'low', left: 3, by: 'נועה', at: now - 1.5 * H },
      { id: 'r3', pid: '101:c1', level: 'low', left: 1, by: 'אורי', at: now - 30 * H, qty: 2 },
      { id: 'r4', pid: '102:v1', level: 'low', left: 2, by: 'אורי', at: now - 3 * 24 * H },
      { id: 'r5', pid: '102:l2', level: 'out', by: 'בעל החנות', at: now - 5 * H, qty: 12 },
      { id: 'r6', pid: null, sid: null, text: 'מטען USB-C לרכב', code: '7290012345678', level: 'low', by: 'נועה', at: now - 0.5 * H },
      { id: 'r9', pid: null, sid: null, text: 'מוצר לא מזוהה (ברקוד 7290000111117)', code: '7290000111117', level: 'out', left: 0, by: 'נועה', at: now - 0.4 * H, photo: svg('#E8B23A') },
      { id: 'r7', pid: '103:d1', level: 'low', left: 6, by: 'אורי', at: now - 2 * 24 * H, closed: true, orderedAt: now - 26 * H, qty: 48 },
      { id: 'r8', pid: '102:l1', level: 'out', by: 'נועה', at: now - 4 * 24 * H, closed: true, orderedAt: now - 3 * 24 * H },
    ],
  };
  // New products the employees sent (cloud/stock/proposals.js).
  const sentRow = (id, by, ago, x) => ({ id, by, at: now - ago * H, sid: '', supplier: '', cat: '', sub: '', price: null, code: '', spec: '', attrs: {}, photos: [], note: '', near: [], editedAt: null, state: 'waiting', ...x });
  data.proposals = [
    sentRow('p1', 'נועה', 1.5, { name: 'Oxva Xlim Pro 3', price: 189, code: '6941291599999', sid: '102', cat: 'אידוי', sub: 'מכשירים', spec: 'הספק: 30W\nסוללה: 1300mAh', attrs: { 'התנגדות': '0.6Ω' }, photos: [svg('#3D6DB5'), svg('#B53D5A')], note: 'לקוחות שואלים עליו כל יום', near: ['102:v3', '102:v4'] }),
    sentRow('p2', 'אורי', 26, { name: 'תיק חגורה טקטי', supplier: 'ספק מהתערוכה' }),
  ];
  const employees = [{ key: 'dev-key-noa', name: 'נועה', active: true, remind: true, push: true }, { key: 'dev-key-uri', name: 'אורי', active: true, remind: false, push: false }, { key: 'dev-key-tal', name: 'טל', active: true, remind: false, push: true }, { key: 'dev-key-old', name: 'דנה', active: false }];
  for (const e of employees) Object.assign(e, { link: e.key, linkAt: null });
  const messages = [{ id: 'dev-message-1', text: 'מחר בבוקר מגיע משלוח גדול, צריך לפנות מקום במחסן.', at: now - 26 * H, to: [{ key: 'dev-key-uri', name: 'אורי', sent: false, seen: null }, { key: 'dev-key-noa', name: 'נועה', sent: true, seen: now - 25 * H }],
    replies: [{ id: 'dev-reply-1', name: 'נועה', owner: false, mine: false, text: 'פיניתי את המדף השמאלי', at: now - 24 * H }], reactions: [{ emoji: '👍', name: 'נועה', owner: false, mine: false }] }];
  const updates = [{ id: 'dev-update-1', by: { name: 'אורי', mine: false }, text: 'נגמרו השקיות הגדולות, הזמנתי עוד. מגיעות ביום רביעי.', photos: [], voice: null, at: now - 2 * H, replies: [{ id: 'dev-reply-2', name: 'נועה', owner: false, mine: false, text: 'יש עוד חבילה מתחת לקופה', at: now - H }], reactions: [] },
    { id: 'dev-update-2', by: { name: 'נועה', mine: false }, text: 'לקוחה השאירה מטען ליד הקופה, שמתי במגירה השנייה.', photos: [], voice: null, at: now - 27 * H, replies: [], reactions: [{ emoji: '👍', name: 'אורי', owner: false, mine: false }] },
    { id: 'dev-update-3', by: { name: 'טל', mine: false }, text: '', photos: [], voice: { url: 'data:audio/mp4;base64,', secs: 23 }, at: now - 30 * H, replies: [], reactions: [] }];
  const said = (id) => [...messages, ...updates].find((x) => x.id === id);
  let seq = 100;
  const receipts = {}, moves = {};
  const receiptOf = (id) => (receipts[id] ??= { id, day: id.slice(-10) });
  const report = (id) => { const r = data.reports.find((x) => x.id === id); if (!r) throw new Error('הדיווח לא נמצא'); return r; };
  const product = (id) => { const p = data.products.find((x) => x.id === id); if (!p) throw new Error('המוצר לא נמצא'); return p; };
  /** As cloud/stock/deliveries.js waitingOf, in short. */
  const waits = () => data.reports.filter((r) => {
    const rec = receipts[`${r.sentTo ?? (r.pid ? product(r.pid).sid : '')}_${new Date(r.orderedAt ?? 0).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' })}`];
    return r.closed && r.orderedAt && r.pid && !r.settled && !rec?.came && !rec?.closed;
  }).map((r) => {
    const p = product(r.pid), t = new Date(r.orderedAt);
    return { pid: r.pid, message: `המוצר "${p.nick || p.name}" כבר הוזמן ב-${t.getDate()}.${t.getMonth() + 1} מהספק ${data.suppliers.find((x) => x.id === p.sid).title}${r.qty ? ` (כמות: ${r.qty})` : ''} ומחכה בקבלת סחורה, לכן אי אפשר להוסיף אותו שוב. הסחורה כבר הגיעה? קודם מסמנים אותה בקבלת סחורה.` };
  });
  const ops = {
    init: () => ({ ...data, receipts: Object.values(receipts), moves, onWay: waits() }),
    history: (b) => ({ reports: data.reports.filter((r) => r.closed && r.orderedAt && (r.sentTo ?? (r.pid ? product(r.pid).sid : r.sid)) === b.sid), receipts: Object.values(receipts).filter((r) => [`${b.sid}_`, `${b.sid}:`].some((k) => r.id.startsWith(k))), moves }),
    // Goods receipt (cloud/stock/deliveries.js), the little of it this page asks for.
    arrived: (b) => { const day = b.id.slice(-10); receiptOf(b.id).came = { by: data.me.name, at: Date.now(), items: data.reports.filter((r) => r.closed && r.orderedAt && new Date(r.orderedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }) === day).map((r) => ({ key: r.id, title: r.text ?? '', qty: r.sentQty ?? r.qty ?? null })) }; },
    deliveryClose: (b) => { receiptOf(b.id).closed = b.done ? Date.now() : null; },
    deliveryOpen: (b) => { const t = Date.now(), id = b.id ?? `${b.sid}:m${t}_${new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' })}`; Object.assign(receiptOf(id), { opened: t, closed: null }); return { id }; },
    pageFile: () => ({ type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }),
    wasOrdered: (b) => {
      const keys = {}, sid = b.id.split(':')[0];
      for (const i of b.items) {
        const had = data.reports.find((r) => r.id === i.key);
        if (had) { if (i.qty == null) data.reports.splice(data.reports.indexOf(had), 1); else had.sentQty = i.qty; continue; }
        if (i.qty == null) continue;
        const pid = i.pid ?? (i.key?.startsWith('u:') ? i.key.slice(2) : null), id = 'w' + ++seq;
        data.reports.push({ id, pid, sid, text: i.title, level: 'low', by: data.me.name, at: Date.now(), closed: true, orderedAt: Date.parse(b.id.slice(-10)), sentQty: i.qty, sentTo: sid, delivery: b.id });
        if (i.key) keys[i.key] = id;
      }
      return { keys };
    },
    billMove: (b) => { if (b.id) moves[b.invoice] = b.id; else delete moves[b.invoice]; },
    bills: (b) => { for (const x of b.bills) receiptOf(x.id).bill = x.rows ? x : null; },
    employees: () => ({ employees, messages: messages.slice(0, 10), updates }),
    messageDrop: (b) => { updates.splice(updates.findIndex((x) => x.id === b.id), 1); },
    // The owner's messages (cloud/stock/messages.js).
    message: (b) => { if (messages.some((m) => m.id === b.id)) return; messages.unshift({ id: b.id, text: b.text, photos: b.photos ?? [], voice: b.voice ?? null, replies: [], reactions: [], at: Date.now(), to: employees.filter((e) => b.to.includes(e.key)).map((e) => ({ key: e.key, name: e.name, sent: !!e.push, seen: null })) }); },
    messageEdit: (b) => { const m = messages.find((x) => x.id === b.id); Object.assign(m, { text: b.text, photos: b.photos ?? m.photos, voice: b.voice === undefined ? m.voice : b.voice, edited: Date.now() }); if (b.again) for (const p of m.to) p.seen = null; },
    messageText: () => ({ text: 'היי, מחר בבוקר מגיע משלוח גדול. מי שפותח, שיפנה בבקשה את המדף השמאלי במחסן.' }),
    messageReply: (b) => { const m = said(b.id); m.replies.push({ id: b.rid, name: data.me.name, owner: true, mine: true, text: b.text, at: Date.now() }); return { message: m }; },
    messageReplyOff: (b) => { const m = said(b.id); m.replies = m.replies.filter((r) => r.id !== b.rid); return { message: m }; },
    messageReact: (b) => { const m = said(b.id); m.reactions = [...m.reactions.filter((r) => !r.mine), ...(b.emoji ? [{ emoji: b.emoji, name: data.me.name, owner: true, mine: true }] : [])]; return { message: m }; },
    report: (b) => { const w = waits().find((x) => x.pid === b.pid); if (w) throw new Error(w.message); data.reports.push({ id: 'r' + ++seq, pid: b.pid, level: b.level ?? 'low', qty: b.qty ?? null, by: data.me.name, at: Date.now() }); },
    qty: (b) => { report(b.id).qty = b.qty; },
    cancel: (b) => { data.reports = data.reports.filter((r) => r.id !== b.id); },
    ordered: (b) => { for (const id of b.ids) { const r = report(id); Object.assign(r, { closed: true, orderedAt: Date.now(), sentQty: r.qty ?? (r.pid ? product(r.pid).lastQty : null) ?? null }); } },
    settle: (b) => {
      const r = report(b.id);
      if (b.how === 'again' && !data.reports.some((x) => !x.closed && (r.pid ? x.pid === r.pid : !x.pid && x.text === r.text))) data.reports.push({ id: 'r' + ++seq, pid: r.pid, sid: r.sid, text: r.text, code: r.code, photo: r.photo, level: 'out', qty: b.qty ?? null, noStock: r.noStock, by: data.me.name, at: Date.now() });
      Object.assign(r, { settled: b.how ?? null, settledAt: b.how ? Date.now() : null });
    },
    // cloud/stock/receiving.js stockChanges, in short.
    noStock: (b) => {
      const r = report(b.id), same = data.reports.filter((x) => x !== r && (r.pid ? x.pid === r.pid : !x.pid && x.text === r.text));
      if (r.closed && (b.on || r.settled === 'nostock')) Object.assign(r, { settled: b.on ? 'nostock' : null, settledAt: b.on ? Date.now() : null });
      for (const x of [r, ...same.filter((y) => !y.closed)]) x.noStock = b.on;
      if (!r.closed && !b.on) for (const x of same) if (x.settled === 'nostock') Object.assign(x, { noStock: false, settled: 'again', settledAt: Date.now() });
    },
    reopen: (b) => { Object.assign(report(b.id), { closed: false, orderedAt: null }); },
    note: (b) => { Object.assign(report(b.id), { left: b.left, note: b.note }, b.level ? { level: b.level } : {}); },
    route: (b) => { report(b.id).to = b.to; },
    join: (b) => { product(b.other).sameAs = b.pid; const p = product(b.pid); p.alsoFrom = (p.alsoFrom ?? []).filter((x) => x !== product(b.other).sid); },
    unjoin: (b) => { product(b.other).sameAs = ''; },
    link: (b) => {
      for (const p of data.products) { if (!b.keep) p.codes = (p.codes ?? []).filter((c) => c !== b.code); p.codeAsks = (p.codeAsks ?? []).filter((a) => a.code !== b.code); }
      (product(b.pid).codes ??= []).push(b.code);
      for (const r of data.reports) if (!r.pid && r.code === b.code) Object.assign(r, { pid: b.pid, text: '', code: '' });
    },
    proposalOk: (b) => {
      if (b.code && data.products.some((p) => p.sku === b.code || p.codes?.includes(b.code))) throw new Error('code taken');
      data.products.push({ id: 'm:' + ++seq, sid: b.sid || ops.supplier({ title: b.supplier }).id, name: b.name, manual: true, cat: b.cat, sub: b.sub, price: b.price ?? null, spec: b.spec, attrs: b.attrs, codes: b.code ? [b.code] : [], image: data.proposals.find((r) => r.id === b.id)?.photos[0] ?? '' });
      return ops.proposalNo(b);
    },
    proposalSame: (b) => { const r = data.proposals.find((x) => x.id === b.id), p = product(b.pid); if (r.code) (p.codes ??= []).push(r.code); p.price ??= r.price; p.image ||= r.photos[0] ?? ''; return ops.proposalNo(b); },
    proposalNo: (b) => { data.proposals = data.proposals.filter((r) => r.id !== b.id); return { proposals: data.proposals }; },
    codeAskOff: (b) => { for (const p of data.products) p.codeAsks = (p.codeAsks ?? []).filter((a) => a.code !== b.code); },
    identify: (b) => { const r = report(b.id); if (r.code) ops.link({ pid: b.pid, code: r.code }); else Object.assign(r, { pid: b.pid, text: '' }); },
    create: (b) => {
      const r = report(b.report), id = 'm:' + ++seq;
      data.products.push({ id, sid: b.sid, name: b.name, manual: true, cat: b.cat, sub: b.sub, price: b.price ?? null, image: r.photo ?? '' });
      ops.identify({ id: r.id, pid: id });
      return { id };
    },
    supplier: (b) => { const id = 's' + ++seq; data.suppliers.push({ id, title: b.title, phone: '' }); return { id }; },
    edit: (b) => {
      if (b.sid != null) { const { sid, ...set } = b; Object.assign(data.suppliers.find((x) => x.id === sid), set); return; }
      const { pid, ...rest } = b; Object.assign(product(pid), rest);
    },
    attrTypes: (b) => { data.attrTypes = b.types; return { types: b.types }; },
    arrange: (b) => {
      if (!b.cat) {
        const c = data.categories.find((x) => x.name === b.was);
        if (b.remove) data.categories = data.categories.filter((x) => x !== c);
        else if (c) { c.name = b.name; data.products.forEach((p) => { if (p.cat === b.was) p.cat = b.name; }); } else data.categories.push({ name: b.name, subs: [] });
      } else {
        const c = data.categories.find((x) => x.name === b.cat);
        if (b.remove) c.subs = c.subs.filter((x) => x !== b.was);
        else if (b.was) { c.subs = c.subs.map((x) => (x === b.was ? b.name : x)); data.products.forEach((p) => { if (p.cat === b.cat && p.sub === b.was) p.sub = b.name; }); } else c.subs.push(b.name);
      }
    },
    hire: (b) => { const key = 'dev-key-' + ++seq; employees.push({ key, link: key, linkAt: null, name: b.name, active: true, remind: false, push: false }); return { key }; },
    relink: (b) => { Object.assign(employees.find((e) => e.key === b.key), { link: 'dev-link-' + ++seq, linkAt: Date.now(), push: false }); return { employees }; },
    revoke: (b) => { employees.find((e) => e.key === b.key).active = false; },
    activate: (b) => { employees.find((e) => e.key === b.key).active = true; },
    shiftReminder: (b) => { employees.find((e) => e.key === b.key).remind = b.on; },
    role: (b) => { employees.find((e) => e.key === b.key).role = b.role === 'owner' ? 'owner' : null; return { employees }; },
  };
  return {
    /** As the cloud: a copy of the answer, after a short wait. */
    async call(op, body = {}) {
      await new Promise((ok) => setTimeout(ok, 120));
      if (!ops[op]) throw new Error(`שגיאה 400 (${op})`);
      return JSON.parse(JSON.stringify(ops[op](body) ?? {}));
    },
  };
}
