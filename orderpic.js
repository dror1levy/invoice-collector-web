// An order as a table picture (owner, 2026-12-21): the products and how many of each, in the
// management app's blue and yellow, to copy or send on WhatsApp instead of the words. The phone
// draws the same picture (OrderImage.kt).
import { codeText, quantity, sentName } from './orders.js?v=220';

const W = 1080, PAD = 48;
const FONT = 'Rubik, "Segoe UI", Arial, sans-serif';
const BLUE = '#325EC5', YELLOW = '#FFD95A', INK = '#1F2333', MUTED = '#6B7083';

/** Wraps [text] to [width] in at most [max] lines, the last one cut with "…". */
function wrap(ctx, text, width, max = 3) {
  const words = text.split(/\s+/).filter(Boolean), lines = [];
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
  return lines.length ? lines : [''];
}

const today = (d = new Date()) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

/** [lines]: {title, sent, quantity, code}; [withCodes]: each one's catalog number under its name (owner, 2026-12-23). The table on a canvas: a blue band (the supplier, the date), then a row per product. */
export function drawOrder(supplier, lines, withCodes = false, when = new Date()) {
  const canvas = document.createElement('canvas');
  const measure = canvas.getContext('2d');
  const right = W - PAD;
  const colQty = [PAD, PAD + 200], colName = [colQty[1] + 24, right - 28];
  measure.font = `bold 38px ${FONT}`;
  const names = lines.map((l) => wrap(measure, sentName(l), colName[1] - colName[0]));
  const codes = lines.map((l) => (withCodes ? codeText(l) : null)), codeH = (i) => (codes[i] ? 44 : 0);
  const rowH = names.map((n, i) => Math.max(104, n.length * 48 + 52 + codeH(i)));
  const topH = 200, headH = 80, footH = 56;
  canvas.width = W;
  canvas.height = topH + 32 + headH + rowH.reduce((a, b) => a + b, 0) + footH;
  const c = canvas.getContext('2d');
  c.direction = 'rtl';
  c.textBaseline = 'alphabetic';
  c.fillStyle = '#fff'; c.fillRect(0, 0, W, canvas.height);
  const text = (t, x, y, font, color, align = 'right') => { c.font = `${font} ${FONT}`; c.fillStyle = color; c.textAlign = align; c.fillText(t, x, y); };
  const round = (x, y, w, hh, r, color) => { c.fillStyle = color; c.beginPath(); c.roundRect(x, y, w, hh, r); c.fill(); };

  // The head: the title, the supplier and the date on the blue band, a yellow line under it.
  c.fillStyle = BLUE; c.fillRect(0, 0, W, topH);
  c.fillStyle = YELLOW; c.fillRect(0, topH - 12, W, 12);
  text('הזמנה', right, 96, 'bold 58px', '#fff');
  text([supplier?.trim() || null, today(when)].filter(Boolean).join(' · '), right, 152, '34px', '#DDE6FA');

  // The table's head row.
  let y = topH + 32;
  round(PAD, y, right - PAD, headH, 18, '#EEF1FA');
  const hy = y + headH / 2 + 11, mid = (col) => (col[0] + col[1]) / 2;
  text('מוצר', colName[1], hy, 'bold 30px', MUTED);
  text('כמות', mid(colQty), hy, 'bold 30px', MUTED, 'center');
  y += headH;

  // A row per product, every other one shaded, the quantity in a yellow pill.
  lines.forEach((l, i) => {
    const rh = rowH[i], m = y + rh / 2;
    if (i % 2 === 1) { c.fillStyle = '#F8F9FD'; c.fillRect(PAD, y, right - PAD, rh); }
    const top = m - (names[i].length * 48 + codeH(i)) / 2;
    names[i].forEach((line, j) => text(line, colName[1], top + 37 + j * 48, 'bold 38px', INK));
    if (codes[i]) text(codes[i], colName[1], top + names[i].length * 48 + 34, '30px', MUTED);
    if (l.sentQuantity != null) {
      round(mid(colQty) - 70, m - 32, 140, 64, 32, YELLOW);
      c.direction = 'ltr';
      text(quantity(l.sentQuantity), mid(colQty), m + 13, 'bold 36px', INK, 'center');
      c.direction = 'rtl';
    }
    y += rh;
    if (i < lines.length - 1) { c.fillStyle = '#E3E6EF'; c.fillRect(PAD, y - 1, right - PAD, 2); }
  });
  c.fillStyle = '#E3E6EF'; c.fillRect(PAD, y - 1, right - PAD, 3);
  return canvas;
}
