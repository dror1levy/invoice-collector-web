// node --test web/history.test.js (the phone's twin: OrderHistoryTest.kt, the same cases)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf } from './orders.js';
import { findIn, historyOf, missingOf, numbersOf, outcomeOf, unitsOf } from './history.js';

const at = (day) => Date.parse(`${day}T10:00:00+02:00`), NOW = at('2026-12-26');
const products = [{ id: '1:grape', sid: '1', name: 'הורייזון ענבים' }, { id: '1:mango', sid: '1', name: 'הורייזון מנגו' }];
const state = (reports) => stateOf({ me: { name: 'בעלים', owner: true }, suppliers: [{ id: '1', title: 'הורייזון', compare: true }, { id: '3', title: 'גואה', compare: false }], products, reports });
const ordered = (id, pid, qty, day, sid = '1') => ({ id, pid, sid, level: 'out', closed: true, at: at(day), orderedAt: at(day), sentQty: qty, sentTo: sid });
const came = (id, day, items) => ({ id, day: id.slice(-10), came: { by: 'נועה', at: at(day), items: Object.entries(items).map(([key, qty]) => ({ key, title: key, qty })) } });
const supplier = (invoices) => ({ groupId: 1, title: 'הורייזון', pending: [],
  products: ['grape', 'mango'].map((key) => ({ key, name: products.find((p) => p.id === `1:${key}`).name, formerKeys: [], packNow: 1, purchases: invoices.flatMap(([date, items], i) => (items[key] ? [{ date, quantity: items[key], documentId: 100 + i, pack: 1 }] : [])) })),
  invoices: invoices.map(([date], i) => ({ documentId: 100 + i, date, number: `N${i}`, total: 100 })) });
const past = (reports, receipts = []) => ({ reports, receipts, moves: {} });
const REPORTS = [
  ordered('a', '1:grape', 10, '2026-03-01'), ordered('b', '1:mango', 4, '2026-03-01'), // by its invoice only, whole
  ordered('c', '1:grape', 20, '2026-08-02'), ordered('d', '1:mango', 5, '2026-08-02'), // marked, 8 missing
  ordered('e', '1:grape', 30, '2026-11-10'), // marked, 10 missing
  ordered('f', '1:mango', 6, '2026-12-25'), // on its way
];
const RECEIPTS = [came('1_2026-08-02', '2026-08-04', { c: 12, d: 5 }), came('1_2026-11-10', '2026-11-15', { e: 20 })];
const CATALOG = [supplier([['2026-03-02', { grape: 10, mango: 4 }]])];
const list = historyOf(state([]), '1', past(REPORTS, RECEIPTS), CATALOG, new Map(), NOW);

test('every order, however old, the newest first, with what became of it', () => {
  assert.deepEqual(list.map((d) => [d.day, outcomeOf(d, NOW).kind, outcomeOf(d, NOW).n, unitsOf(d)]),
    [['2026-12-25', 'way', null, 6], ['2026-11-10', 'short', 10, 30], ['2026-08-02', 'short', 8, 25], ['2026-03-01', 'billed', null, 14]]);
});

test('the numbers: known, whole, how long it takes, and what goes missing again and again', () => {
  const n = numbersOf(list, NOW);
  assert.deepEqual([n.orders, n.known, n.full, n.days], [4, 3, 1, 2]);
  assert.deepEqual(n.repeats, [{ title: 'הורייזון ענבים', pid: '1:grape', times: 2, ordered: 60, came: 42 }]);
});

test('a product is found in the orders it was in', () => {
  assert.deepEqual(findIn(list, 'מנגו').map((x) => [x.d.day, x.rows.map((r) => r.key)]), [['2026-12-25', ['f']], ['2026-08-02', ['d']], ['2026-03-01', ['b']]]);
  assert.equal(findIn(list, '').length, 4);
  assert.equal(findIn(list, 'קיווי').length, 0);
});

test('an old order nobody marked, of a supplier not compared, stays and is not known', () => {
  const one = historyOf(state([]), '3', past([ordered('x', '1:grape', 3, '2026-05-01', '3')]), [], new Map(), NOW);
  assert.deepEqual(one.map((d) => outcomeOf(d, NOW).kind), ['unknown']);
  assert.deepEqual([numbersOf(one, NOW).known, numbersOf(one, NOW).days], [0, null]);
});

test('what the owner said did come is not missing', () => {
  const r = { ...ordered('e', '1:grape', 30, '2026-11-10'), settled: 'arrived', settledAt: at('2026-11-20') };
  const [d] = historyOf(state([]), '1', past([r], [came('1_2026-11-10', '2026-11-15', { e: 20 })]), CATALOG, new Map(), NOW);
  assert.equal(outcomeOf(d, NOW).kind, 'full');
});

test('a report both in the list and in the history is there once', () => {
  const r = ordered('f', '1:mango', 6, '2026-12-25');
  assert.equal(historyOf(state([r]), '1', past([r]), CATALOG, new Map(), NOW)[0].rows.length, 1);
});

test('the supplier was out of it: it did not come, though nobody counted', () => {
  const row = { line: true, ordered: 5, billed: null, arrived: null, settled: 'nostock', absent: true };
  const d = { id: 'x', day: '2026-01-01', came: null, closed: false, invoices: [], rows: [row] };
  assert.equal(missingOf(d, row), 5);
  assert.deepEqual(outcomeOf(d), { kind: 'short', n: 5 });
});
