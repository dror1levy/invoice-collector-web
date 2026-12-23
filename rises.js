// An invoice's price rises (owner, 2026-12-16), as on the phone's exception report
// (AnomalyReport + PriceRiseMessage + PriceRiseImage): the products whose price went up, a
// colorful table picture of them, and the words sent to the supplier with it.
import { normalizeProduct, vatRateFor } from './logic.js?v=140';

const RLM = '‏';
const round2 = (v) => Math.round(v * 100) / 100;

/** מחסנית's prices are sent before VAT, every other supplier's with it, unless the owner chose. */
export const defaultIncludesVat = (title) => !/מחסנית|machsanit/i.test(String(title ?? ''));

/** The same product: by a real code (3+ characters) when both have one, else by the name. */
function sameProduct(line, past) {
  const a = String(line.sku ?? '').trim().toLowerCase(), b = String(past.sku ?? '').trim().toLowerCase();
  if (a.length >= 3 && b.length >= 3) return a === b;
  return normalizeProduct(line.description) === normalizeProduct(past.description);
}

/**
 * lines: this invoice's products {description, sku, quantity, unitPrice}; history: earlier lines
 * of the same supplier {description, sku, unitPrice, date}. The rises of [threshold]% and more
 * against the last purchase, the biggest first.
 */
export function priceRises(lines, history, threshold = 5) {
  const out = [];
  for (const l of lines) {
    if (l.unitPrice == null) continue;
    let prev = null;
    for (const p of history) if (p.unitPrice != null && sameProduct(l, p) && (prev == null || (p.date ?? '') > (prev.date ?? ''))) prev = p;
    if (!prev || prev.unitPrice === 0) continue;
    const pct = (l.unitPrice - prev.unitPrice) / prev.unitPrice * 100;
    if (pct >= threshold) out.push({ name: String(l.description).trim(), before: prev.unitPrice, beforeDate: prev.date ?? null, now: l.unitPrice, quantity: l.quantity ?? null, pct });
  }
  return out.sort((a, b) => b.pct - a.pct);
}

/** The rises as sent: before VAT, or each price with the VAT of its own date. */
export function riseRows(rises, invoiceDate, includeVat) {
  const shown = (v, date) => (includeVat ? round2(v * (1 + vatRateFor(date) / 100)) : v);
  return rises.map((r) => {
    const before = shown(r.before, r.beforeDate), now = shown(r.now, invoiceDate);
    return { name: r.name, before, now, quantity: r.quantity, pct: before === 0 ? 0 : (now - before) / before * 100 };
  });
}

/** What the rises add to this invoice, over the rows with a quantity; null when none has one. */
export function extraCost(rows) {
  const priced = rows.filter((r) => r.quantity != null);
  return priced.length ? priced.reduce((s, r) => s + (r.now - r.before) * r.quantity, 0) : null;
}

export const shekel = (v) => '₪' + v.toFixed(2);
export const percent = (r) => '+' + r.pct.toFixed(0) + '%';
export function date(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso ?? null;
}
export const firstName = (contact) => String(contact ?? '').trim().split(/\s+/)[0]?.replace(/^[-,.]+|[-,.]+$/g, '') || null;
export const invoiceLine = (number, d) => [number ? `חשבונית מס׳ ${number}` : null, date(d)].filter(Boolean).join(' · ');

/** The words sent with the picture, by the contact's first name when there is one. */
export function whatsappText(contact, number, d, count) {
  const ref = [number ? `מס׳ ${number}` : null, date(d) ? `מ־${date(d)}` : null].filter(Boolean).join(' ');
  const name = firstName(contact);
  return [
    RLM + (name ? `היי ${name},` : 'היי,'),
    RLM + 'עברתי על החשבונית' + (ref ? ' ' + ref : '') +
      (count === 1 ? ' ושמתי לב שהמחיר של מוצר אחד עלה' : ` ושמתי לב שהמחירים של ${count} מוצרים עלו`) +
      ' לעומת ההזמנה הקודמת. ריכזתי את הפרטים בטבלה המצורפת.',
    RLM + 'אשמח להבין ממה נובעת העלייה, והאם יש אפשרות לחזור למחיר הקודם.',
    RLM + 'תודה!',
  ].join('\n');
}

// --- the picture (as PriceRiseImage on the phone) ------------------------------------------------
const W = 1080, PAD = 48;
const FONT = 'Rubik, "Segoe UI", Arial, sans-serif';

/** Wraps [text] to [width] in at most [max] lines, the last one cut with "…". */
function wrap(ctx, text, width, max = 3) {
  const words = text.split(/\s+/), lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (ctx.measureText(next).width <= width || !cur) cur = next;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > max) {
    let last = lines[max - 1];
    while (last && ctx.measureText(last + '…').width > width) last = last.slice(0, -1);
    lines.length = max; lines[max - 1] = last + '…';
  }
  return lines;
}

/** The table of the rises on a canvas. */
export function drawRises(supplier, number, d, rows, includeVat) {
  const canvas = document.createElement('canvas');
  const measure = canvas.getContext('2d');
  const right = W - PAD;
  const colRise = [PAD, PAD + 190], colNow = [colRise[1], colRise[1] + 190], colBefore = [colNow[1], colNow[1] + 190];
  const colName = [colBefore[1] + 24, right - 24];
  measure.font = `bold 36px ${FONT}`;
  const names = rows.map((r) => wrap(measure, r.name, colName[1] - colName[0]));
  const rowH = names.map((n) => Math.max(116, n.length * 46 + 56));
  const topH = 230, headH = 86;
  const extra = extraCost(rows);
  const footH = extra != null ? 170 : 110;
  canvas.width = W;
  canvas.height = topH + 32 + headH + rowH.reduce((a, b) => a + b, 0) + footH;
  const c = canvas.getContext('2d');
  c.direction = 'rtl';
  c.textBaseline = 'alphabetic';
  c.fillStyle = '#fff'; c.fillRect(0, 0, W, canvas.height);
  const text = (t, x, y, font, color, align = 'right') => { c.font = `${font} ${FONT}`; c.fillStyle = color; c.textAlign = align; c.fillText(t, x, y); };
  const round = (x, y, w, hh, r, color) => { c.fillStyle = color; c.beginPath(); c.roundRect(x, y, w, hh, r); c.fill(); };

  // The head: a band of color with the title, the supplier and the invoice.
  const g = c.createLinearGradient(0, 0, W, topH);
  g.addColorStop(0, '#5C6BC0'); g.addColorStop(1, '#283593');
  c.fillStyle = g; c.fillRect(0, 0, W, topH);
  text('התייקרות מחירים', right, 100, 'bold 58px', '#fff');
  [supplier?.trim() || null, invoiceLine(number, d) || null].filter(Boolean).forEach((s, i) => text(s, right, 158 + i * 44, '34px', '#DDE2FF'));

  // The table's head row.
  let y = topH + 32;
  round(PAD, y, right - PAD, headH, 18, '#EEF1FA');
  const hy = y + headH / 2 + 11, mid = (col) => (col[0] + col[1]) / 2;
  text('מוצר', colName[1], hy, 'bold 30px', '#6B7083');
  text('מחיר קודם', mid(colBefore), hy, 'bold 30px', '#6B7083', 'center');
  text('מחיר עכשיו', mid(colNow), hy, 'bold 30px', '#6B7083', 'center');
  text('עלייה', mid(colRise), hy, 'bold 30px', '#6B7083', 'center');
  y += headH;

  // A row per product, every other one shaded, a line between them.
  rows.forEach((r, i) => {
    const rh = rowH[i], m = y + rh / 2;
    if (i % 2 === 1) { c.fillStyle = '#F8F9FD'; c.fillRect(PAD, y, right - PAD, rh); }
    names[i].forEach((line, j) => text(line, colName[1], m - (names[i].length * 46) / 2 + 36 + j * 46, 'bold 36px', '#1F2333'));
    text(shekel(r.before), mid(colBefore), m + 12, '36px', '#6B7083', 'center');
    text(shekel(r.now), mid(colNow), m + 12, 'bold 36px', '#1F2333', 'center');
    // The rise in a pill: red from 20% up, orange below.
    const big = r.pct >= 20;
    round(mid(colRise) - 78, m - 32, 156, 64, 32, big ? '#FDECEA' : '#FFF3E0');
    c.direction = 'ltr';
    text(percent(r), mid(colRise), m + 11, 'bold 32px', big ? '#C62828' : '#E65100', 'center');
    c.direction = 'rtl';
    y += rh;
    if (i < rows.length - 1) { c.fillStyle = '#E3E6EF'; c.fillRect(PAD, y - 1, right - PAD, 2); }
  });
  c.fillStyle = '#E3E6EF'; c.fillRect(PAD, y - 1, right - PAD, 3);

  // The foot: what the rises add to this invoice, and how the prices are counted.
  y += 64;
  if (extra != null) { text('תוספת בחשבונית הזו: ' + shekel(extra), right, y, 'bold 36px', '#C62828'); y += 56; }
  text(`מחירים ליחידה, ${includeVat ? 'כולל' : 'לפני'} מע״מ, לעומת ההזמנה הקודמת`, right, y, '30px', '#6B7083');
  return canvas;
}
