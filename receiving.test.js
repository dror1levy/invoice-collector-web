// node --test web/receiving.test.js (the phone's twin: ReceivingTest.kt, the same cases)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compares, stateOf } from './orders.js';
import { hasExceptions, receiving } from './receiving.js';

const at = (day, hour = '10:00') => Date.parse(`${day}T${hour}:00+02:00`);
const NOW = at('2026-12-26');
const PRODUCTS = [
  { id: '1:apple', sid: '1', name: 'הורייזון תפוח', lastQty: 5 }, { id: '1:berry', sid: '1', name: 'הורייזון תות', lastQty: 5 },
  { id: '1:grape', sid: '1', name: 'הורייזון ענבים', lastQty: 10 }, { id: '1:mango', sid: '1', name: 'הורייזון מנגו', lastQty: 10 },
  { id: '1:gen', sid: '1', name: 'BESTLIFE FLAVOR', byVariants: true },
  { id: 'm:1:kiwi', sid: '1', name: 'BESTLIFE FLAVOR (קיווי)', manual: true }, { id: 'm:1:lime', sid: '1', name: 'BESTLIFE FLAVOR (ליים)', manual: true },
  { id: '2:apple', sid: '2', name: 'Apple', sameAs: '1:apple' },
];
const ordered = (id, pid, sentQty, day, more = {}) => ({ id, pid, sid: '1', level: 'out', closed: true, at: at(day, '08:00'), orderedAt: at(day), sentQty, sentTo: '1', ...more });
const state = (reports) => stateOf({ me: { name: 'בעלים', owner: true }, suppliers: [{ id: '1', title: 'הורייזון', compare: true }, { id: '2', title: 'צרפתי', compare: true }, { id: '3', title: 'גואה' }], products: PRODUCTS, reports });
/** A supplier's catalog from its invoices: [day, {product key: quantity}]. */
const supplier = (invoices, { groupId = 1, title = 'הורייזון', name = (k) => PRODUCTS.find((p) => p.id === `${groupId}:${k}`)?.name ?? k, pack = {} } = {}) => {
  const products = new Map();
  const list = invoices.map(([date, items], i) => {
    for (const [key, quantity] of Object.entries(items)) {
      if (!products.has(key)) products.set(key, { key, name: name(key), formerKeys: [], packNow: pack[key] ?? 1, purchases: [] });
      products.get(key).purchases.push({ date, quantity, documentId: groupId * 100 + i, invoiceNumber: `N${i}`, pack: 1 });
    }
    return { documentId: groupId * 100 + i, date, number: `N${i}`, total: 100 };
  });
  return { groupId, title, products: [...products.values()], pending: [], invoices: list };
};
const run = (reports, ...suppliers) => receiving(state(reports), suppliers, new Map(), NOW);
const titles = (list) => list.map((x) => x.title);
const waitingIds = (r) => r.waiting.flatMap((g) => g.lines.map((l) => l.id));

test('berry instead of apple: one came that was not ordered, the other still waits', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-20'), ordered('g', '1:grape', 10, '2026-12-20'), ordered('m', '1:mango', 10, '2026-12-20')],
    supplier([['2026-12-22', { berry: 5, grape: 6, mango: 10 }]]));
  const [c] = r.invoices;
  assert.deepEqual([titles(c.ok), titles(c.extra), titles(c.differs), titles(c.missing)], [['הורייזון מנגו'], ['הורייזון תות'], ['הורייזון ענבים'], ['הורייזון תפוח']]);
  assert.deepEqual([c.differs[0].ordered, c.differs[0].got, c.orderDays], [10, 6, ['2026-12-20']]);
  assert.ok(hasExceptions(c));
  assert.deepEqual(waitingIds(r).sort(), ['a', 'g']);
  const grape = r.waiting[0].lines.find((l) => l.id === 'g');
  assert.deepEqual([grape.left, grape.partly, grape.missedNumber], [4, true, 'N0']);
});

test('what is missing comes with a later invoice', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-10'), ordered('g', '1:grape', 10, '2026-12-10')],
    supplier([['2026-12-12', { grape: 6 }], ['2026-12-15', { apple: 5, grape: 4 }]]));
  assert.deepEqual(waitingIds(r), []);
  assert.deepEqual(r.invoices.map((c) => [c.date, hasExceptions(c)]), [['2026-12-15', false], ['2026-12-12', true]]);
});

test('nothing came yet: waiting, with no invoice to blame', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-20')], supplier([['2026-12-18', { apple: 5 }]]));
  assert.deepEqual([r.invoices.length, r.waiting[0].lines[0].missedDate], [0, null]);
});

test('an order sent on the invoice\'s day is not judged by it, unless something of it is there', () => {
  const morning = supplier([['2026-12-20', { mango: 10 }]]);
  assert.equal(run([ordered('a', '1:apple', 5, '2026-12-20')], morning).invoices.length, 0);
  const r = run([ordered('a', '1:apple', 5, '2026-12-20'), ordered('m', '1:mango', 10, '2026-12-20')], morning);
  assert.deepEqual(titles(r.invoices[0].missing), ['הורייזון תפוח']);
});

test('ordered twice before it came: the invoice is of both', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-10'), ordered('b', '1:apple', 3, '2026-12-11')], supplier([['2026-12-12', { apple: 8 }]]));
  assert.deepEqual([titles(r.invoices[0].ok), waitingIds(r)], [['הורייזון תפוח'], []]);
});

test('ordered again after it was missed: only the new order waits', () => {
  const reports = [ordered('a', '1:apple', 5, '2026-12-10'), ordered('b', '1:apple', 5, '2026-12-14')];
  assert.deepEqual(waitingIds(run(reports, supplier([['2026-12-12', { mango: 1 }]]))), ['b']);
  const r = run(reports, supplier([['2026-12-12', { mango: 1 }], ['2026-12-16', { apple: 5 }]]));
  assert.deepEqual([waitingIds(r), hasExceptions(r.invoices[0])], [[], false]);
});

test('ordered from another supplier since: the first no longer waits, the second is matched by the linked product', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-10'), ordered('b', '1:apple', 5, '2026-12-14', { sentTo: '2' })],
    supplier([['2026-12-12', { mango: 1 }]]), supplier([['2026-12-16', { apple: 5 }]], { groupId: 2, title: 'צרפתי', name: () => 'Apple' }));
  assert.deepEqual([waitingIds(r), titles(r.invoices[0].ok)], [[], ['הורייזון תפוח']]);
});

test('settled by the owner: off the waiting list, still told on the invoice it was missing from', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-10', { settled: 'cancelled', settledAt: at('2026-12-13') }), ordered('m', '1:mango', 10, '2026-12-10')],
    supplier([['2026-12-12', { mango: 10 }], ['2026-12-20', { apple: 5 }]]));
  assert.deepEqual(waitingIds(r), []);
  const first = r.invoices.find((c) => c.date === '2026-12-12');
  assert.deepEqual(first.missing.map((m) => [m.title, m.settled]), [['הורייזון תפוח', 'cancelled']]);
});

test('a pack counted as one or by its units is the same order', () => {
  const r = run([ordered('m', '1:mango', 2, '2026-12-10')], supplier([['2026-12-12', { mango: 20 }]], { pack: { mango: 10 } }));
  assert.deepEqual([titles(r.invoices[0].ok), r.invoices[0].ok[0].got], [['הורייזון מנגו'], 2]);
});

test('a quantity that was not kept (an old order): only whether it came', () => {
  const r = run([ordered('m', '1:mango', null, '2026-12-10')], supplier([['2026-12-12', { mango: 3 }]]));
  assert.deepEqual([r.invoices[0].ok[0].ordered, r.invoices[0].ok[0].got, waitingIds(r)], [null, 3, []]);
});

test('flavors the invoice does not name are compared together, and marked', () => {
  const r = run([ordered('k', 'm:1:kiwi', 5, '2026-12-10'), ordered('l', 'm:1:lime', 5, '2026-12-10')], supplier([['2026-12-12', { gen: 10 }]]));
  const row = r.invoices[0].ok[0];
  assert.deepEqual([row.title, row.ordered, row.unnamed, row.versions.length], ['BESTLIFE FLAVOR', 10, true, 2]);
});

test('an invoice of goods ordered some other way is not compared', () => {
  const r = run([ordered('m', '1:mango', 10, '2026-12-10')], supplier([['2026-12-12', { mango: 10 }], ['2026-12-20', { berry: 3 }]]));
  assert.deepEqual(r.invoices.map((c) => c.date), ['2026-12-12']);
});

test('an invoice whose lines were not read says so, and blames nothing', () => {
  const r = run([ordered('m', '1:mango', 10, '2026-12-13')], supplier([['2026-12-01', { mango: 1 }], ['2026-12-14', {}]]));
  assert.equal(r.invoices[0].unread, true);
  assert.equal(r.waiting[0].lines[0].missedDate, null);
});

test('a supplier whose invoices never list products is named, not nagged about', () => {
  const r = run([ordered('m', '1:mango', 10, '2026-12-13')], supplier([['2026-12-14', {}]]));
  assert.deepEqual([r.blind.map((b) => b.title), waitingIds(r), r.invoices.length], [['הורייזון'], [], 0]);
});

test('credits and order emails are not goods that came', () => {
  const sup = supplier([['2026-12-12', { mango: -10 }]]);
  sup.products[0].purchases.push({ date: '2026-12-12', quantity: 10, documentId: -5, orderNumber: '77', pack: 1 });
  sup.products.push({ key: 'grape', name: 'הורייזון ענבים', purchases: [{ date: '2026-12-01', quantity: 1, documentId: 1, pack: 1 }] });
  assert.deepEqual(waitingIds(run([ordered('m', '1:mango', 10, '2026-12-10')], sup)), ['m']);
});

test('a waiting product already in the next order says so', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-10'), { id: 'n', pid: '1:apple', sid: '1', level: 'out', closed: false, at: NOW }], supplier([['2026-12-12', { mango: 1 }]]));
  assert.equal(r.waiting[0].lines[0].again, true);
});

test('a supplier whose comparison is off is not compared, waited for or told of', () => {
  const reports = [ordered('x', undefined, 5, '2026-12-20', { sid: '3', sentTo: '3', text: 'נייר' }), ordered('n', undefined, 5, '2026-12-20', { sid: '', sentTo: '', text: 'שקיות' }), ordered('a', '1:apple', 5, '2026-12-20')];
  const r = run(reports, supplier([['2026-12-22', { paper: 5 }]], { groupId: 3, title: 'גואה' }), supplier([['2026-12-22', { berry: 5 }]]));
  assert.deepEqual([r.invoices.map((c) => c.sid), waitingIds(r), r.blind], [['1'], ['a'], []]);
});

test('the comparison is on for the suppliers who list their products, unless set', () => {
  for (const title of ['חייל מצטיין בע"מ', 'עומר זינגר יזמות ופיתוח בעמ', 'VAPE STATION', 'גיק סיג שיווק בע"מ', 'Machsanit 2020', 'צפניה ברזילי בע"מ - La Casa Del Cigar', "ג.י.אסיף סחר בע''מ", 'גו טקטיקל בע"מ', 'הוד והדר יזמות וסחר בעמ']) assert.ok(compares({ title }), title);
  for (const title of ['גואה', 'לוחמים ישראל בע"מ', 'צרפתי מעלות בע"מ', 'קלאסיג וייפ', 'אילן - מחסנית', '']) assert.ok(!compares({ title }), title);
  assert.ok(!compares({ title: 'VAPE STATION', compare: false }));
  assert.ok(compares({ title: 'גואה', compare: true }));
});
