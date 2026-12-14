// The month's pay for the accountant (owner, 2026-12-14): the hours of each employee from the
// attendance system's Excel ("Attendance by store"), at the hourly rate in the app, with travel,
// days off and sick days, less what they took out of the register. The accountant gets a picture of
// the table; each employee sees their own on their page. Pure functions and the drawing, no state.

const r2 = (x) => Math.round(x * 100) / 100;
/** "68:35" → 68.58 hours (null if not a time). */
export function hoursOf(t) {
  const m = /^\s*(\d+):(\d{2})\s*$/.exec(String(t ?? ''));
  return m ? r2(+m[1] + +m[2] / 60) : null;
}
const minutesOf = (t) => { const m = /^\s*(\d+):(\d{2})\s*$/.exec(String(t ?? '')); return m ? +m[1] * 60 + +m[2] : null; };
const timeOf = (t) => { const m = /^\s*(\d{1,2}):(\d{2})/.exec(String(t ?? '')); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null; };
/** An Excel date (days since 1899-12-30, or a "dd-mm-yyyy" / "yyyy-mm-dd" text) → "2026-12-01". */
function dateOf(v) {
  if (typeof v === 'number' && v > 20000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

/**
 * The attendance system's Excel, as rows of cells (SheetJS sheet_to_json with header: 1): under the
 * header row ("Employee`s name", "Employee`s code", … "Total shift time") a row per employee (name,
 * code, the month's total) and under it a row per shift (entry date and time, exit date and time,
 * its total); a store's row has a name and no code. A shift without an exit time is "missing": its
 * hours are not in the total. → {month: "2026-12", people: [{name, code, hours, shifts, missing}]}.
 */
export function parseAttendance(rows) {
  const norm = (v) => String(v ?? '').toLowerCase().replace(/[`'’]/g, '').replace(/\s+/g, ' ').trim();
  const hi = rows.findIndex((r) => (r ?? []).some((c) => norm(c) === 'employees name'));
  if (hi < 0) throw new Error('זה לא נראה כמו קובץ הנוכחות: לא מצאתי את העמודה "Employee`s name".');
  const head = rows[hi].map(norm);
  const col = (name) => head.indexOf(name);
  const C = { name: col('employees name'), code: col('employees code'), inDate: col('entry date'), inTime: col('entrance time'),
    outDate: col('exit date'), outTime: col('exit time'), total: col('total shift time') };
  if ([C.name, C.inDate, C.inTime, C.outTime, C.total].some((i) => i < 0)) throw new Error('בקובץ הנוכחות חסרות עמודות (כניסה, יציאה או סה"כ).');
  const people = [];
  let p = null;
  for (const r of rows.slice(hi + 1)) {
    if (!r) continue;
    const name = String(r[C.name] ?? '').trim(), code = C.code >= 0 ? String(r[C.code] ?? '').trim() : '';
    const inDate = dateOf(r[C.inDate]);
    if (name && code) {
      p = { name, code, total: minutesOf(r[C.total]), shifts: [] };
      people.push(p);
    } else if (inDate && p) {
      const from = timeOf(r[C.inTime]), to = timeOf(r[C.outTime]);
      const mins = to ? minutesOf(r[C.total]) : null;
      p.shifts.push({ date: inDate, from, to, hours: mins == null ? null : r2(mins / 60) });
    }
  }
  if (!people.length) throw new Error('לא מצאתי עובדים בקובץ הנוכחות.');
  for (const x of people) {
    const sum = x.shifts.reduce((t, s) => t + (s.hours != null ? Math.round(s.hours * 60) : 0), 0);
    x.hours = r2((x.total ?? sum) / 60);
    x.missing = x.shifts.filter((s) => !s.to).length;
    delete x.total;
  }
  // The month: of most shifts (else the date range at the top of the file).
  const count = {};
  for (const x of people) for (const s of x.shifts) count[s.date.slice(0, 7)] = (count[s.date.slice(0, 7)] ?? 0) + 1;
  let month = Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  if (!month) {
    for (const r of rows.slice(0, hi)) for (const c of r ?? []) {
      const m = /(\d{1,2})-(\d{1,2})-(\d{4})/.exec(String(c ?? ''));
      if (m && !month) month = `${m[3]}-${m[2].padStart(2, '0')}`;
    }
  }
  return { month, people };
}

/** Name words, to match "לוי אלמוג" (the attendance system) with "אלמוג" or "אלמוג לוי" (the app). */
const words = (s) => String(s ?? '').replace(/["'`׳״.,()\-]/g, ' ').split(/\s+/).filter(Boolean);
/** The employee in [staff] ({key, name}) whose name fits [name] best, if only one fits best. */
export function matchName(name, staff) {
  const mine = words(name);
  const scored = staff.map((e) => {
    const theirs = words(e.name);
    const common = theirs.filter((w) => mine.includes(w)).length;
    return { e, score: common === 0 ? 0 : common + (common === theirs.length ? 0.5 : 0) + (common === mine.length ? 0.5 : 0) };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return null;
  return scored[0].e;
}

/** An employee's sums (cloud/stock/cash.js payOf): the hours at the rate rounded to a shekel, with travel, less the advances. */
export function payOf(p) {
  const gross = Math.round((p.hours ?? 0) * (p.rate ?? 0));
  const pay = gross + (p.travel ?? 0);
  return { gross, pay, net: r2(pay - (p.advance ?? 0)) };
}

/** The table's lines, as the owner sends it to the accountant: [label, value of a column, kind]. */
export const PAY_ROWS = [
  ['שכר שעתי', (p) => p.rate, 'money'],
  ['ברוטו', (p) => p.gross, 'money'],
  ['שעות עבודה', (p) => p.hours, 'num'],
  ['נסיעות', (p) => p.travel, 'money'],
  ['ניצול ימי חופש', (p) => p.vacUsed, 'num'],
  ['ניצול ימי מחלה', (p) => p.sickUsed, 'num'],
  ['צבירת ימי חופש', (p) => p.vacAcc, 'num'],
  ['צבירת ימי מחלה', (p) => p.sickAcc, 'num'],
  ['מקדמה', (p) => p.advance, 'money'],
  ['שכר + נסיעות', (p) => p.pay, 'sum'],
  ['סה"כ שכר + נסיעות פחות מקדמה', (p) => p.net, 'sum'],
];
/** A cell's text: amounts whole with thousands, days and hours with two decimals. */
export function cellText(v, kind) {
  if (v == null) return '';
  if (kind === 'num') return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return Math.round(v).toLocaleString('en-US');
}

/**
 * The picture for the accountant: the labels on the right, a column per employee, the title above
 * the labels; the last two lines (the sums) shaded. → a canvas.
 */
export function drawPayTable(title, people) {
  const scale = 2, font = '"Segoe UI", Arial, sans-serif';
  const rowH = 34, labelW = 250, colW = 120, pad = 12;
  const W = labelW + colW * people.length, H = rowH * (PAY_ROWS.length + 1);
  const cv = document.createElement('canvas');
  cv.width = (W + pad * 2) * scale; cv.height = (H + pad * 2) * scale;
  const g = cv.getContext('2d');
  g.scale(scale, scale);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W + pad * 2, H + pad * 2);
  g.translate(pad, pad);
  g.textBaseline = 'middle';
  g.direction = 'rtl';
  // x of a column's right edge: the labels at the right, then the employees leftwards.
  const right = (c) => (c < 0 ? W : W - labelW - colW * c);
  const cell = (c, r, text, { bg, bold, color = '#111', align = 'center' } = {}) => {
    const w = c < 0 ? labelW : colW, x = right(c) - w, y = r * rowH;
    if (bg) { g.fillStyle = bg; g.fillRect(x, y, w, rowH); }
    g.strokeStyle = '#9e9e9e'; g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, w, rowH);
    g.fillStyle = color;
    g.font = `${bold ? 'bold ' : ''}15px ${font}`;
    g.textAlign = align === 'right' ? 'right' : 'center';
    g.fillText(text, align === 'right' ? x + w - 10 : x + w / 2, y + rowH / 2 + 1, w - 12);
  };
  cell(-1, 0, title, { bg: '#d9d9d9', bold: true, align: 'right' });
  people.forEach((p, c) => cell(c, 0, p.name, { bg: '#c6e0b4', bold: true }));
  PAY_ROWS.forEach(([label, get, kind], i) => {
    const sum = kind === 'sum', last = i === PAY_ROWS.length - 1;
    const bg = sum ? (last ? '#f8cbad' : '#fff2cc') : '#f2f2f2';
    cell(-1, i + 1, label, { bg, bold: sum, align: 'right' });
    people.forEach((p, c) => {
      const v = get(p);
      g.direction = 'ltr';
      cell(c, i + 1, cellText(v, kind), { bg: sum ? bg : null, bold: sum, color: last && v < 0 ? '#c00000' : '#111' });
      g.direction = 'rtl';
    });
  });
  return cv;
}
