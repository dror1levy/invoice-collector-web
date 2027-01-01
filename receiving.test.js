// node --test web/receiving.test.js (the phone's twin: ReceivingTest.kt, the same cases)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compares, stateOf } from './orders.js';
import { billsToSend, gotOf, leftOf, markOf, modelsOf, ownDelivery, receiving, shortOf, verdictOf } from './receiving.js';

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
const withReceipts = (reports, receipts, moves, ...suppliers) => receiving(state(reports), suppliers, new Map(), NOW, receipts, moves);
/** A delivery's rows, one text each: "what: ordered/billed/arrived verdict n". */
const told = (d) => d.rows.map((r) => `${r.key}: ${r.ordered ?? '-'}/${r.billed ?? '-'}/${r.arrived ?? '-'} ${r.verdict.kind}${r.verdict.n ?? ''}`).sort();
const of = (r, day, sid = '1') => r.deliveries.find((d) => d.id === `${sid}_${day}`);
const came = (day, items, more = {}) => ({ id: `1_${day}`, day, came: { by: 'נועה', at: at('2026-12-24'), items: Object.entries(items).map(([key, qty]) => ({ key, title: key, qty })) }, ...more });

test('berry instead of apple: told before the goods come', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-20'), ordered('g', '1:grape', 10, '2026-12-20'), ordered('m', '1:mango', 10, '2026-12-20')],
    supplier([['2026-12-22', { berry: 5, grape: 6, mango: 10 }]]));
  const d = of(r, '2026-12-20');
  assert.deepEqual(told(d), ['a: 5/0/- notOnInvoice', 'g: 10/6/- billLess4', 'm: 10/10/- asOrdered', 'u:1:berry: -/5/- extraBill']);
  assert.deepEqual([d.state, d.invoices.map((i) => i.number), d.rows.at(-1).key, d.rows.find((x) => x.key === 'g').short], ['problem', ['N0'], 'm', 4]);
});

test('all three: charged for what did not come, not sent, came and not ordered', () => {
  const r = withReceipts([ordered('g', '1:grape', 8, '2026-12-20'), ordered('a', '1:apple', 5, '2026-12-20'), ordered('m', '1:mango', 10, '2026-12-20')],
    [came('2026-12-20', { g: 6, 'u:1:berry': 3, m: 10, 'n:נייר': 1 })], {}, supplier([['2026-12-22', { berry: 3, grape: 8, mango: 10 }]]));
  assert.deepEqual(told(of(r, '2026-12-20')), ['a: 5/0/0 notSent', 'g: 8/8/6 charged2', 'm: 10/10/10 ok', 'n:נייר: -/0/1 neither', 'u:1:berry: -/3/3 extraBoth']);
});

test('what is missing comes with a later invoice', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-10'), ordered('g', '1:grape', 10, '2026-12-10')],
    supplier([['2026-12-12', { grape: 6 }], ['2026-12-15', { apple: 5, grape: 4 }]]));
  const d = of(r, '2026-12-10');
  assert.deepEqual([told(d), d.invoices.length, d.state], [['a: 5/5/- asOrdered', 'g: 10/10/- asOrdered'], 2, 'done']);
});

test('nothing came yet: waiting, with no invoice to blame', () => {
  const d = of(run([ordered('a', '1:apple', 5, '2026-12-20')], supplier([['2026-12-18', { apple: 5 }]])), '2026-12-20');
  assert.deepEqual([told(d), d.state, d.invoices], [['a: 5/-/- waiting'], 'waiting', []]);
});

test('an order sent on the invoice\'s day is not judged by it, unless something of it is there', () => {
  const morning = supplier([['2026-12-20', { mango: 10 }]]);
  assert.deepEqual(told(of(run([ordered('a', '1:apple', 5, '2026-12-20')], morning), '2026-12-20')), ['a: 5/-/- waiting']);
  // Ordered in the evening, after that morning's goods: still expected, and so told to the employees.
  const r = run([ordered('m', '1:mango', 10, '2026-12-20'), ordered('a', '1:apple', 5, '2026-12-20', { orderedAt: at('2026-12-20', '20:00') })], morning);
  assert.deepEqual(told(of(r, '2026-12-20')), ['a: 5/-/- waiting', 'm: 10/10/- asOrdered']);
  assert.deepEqual(of(r, '2026-12-20').bill.map((x) => [x.key, x.qty]), [['m', 10], ['a', 5]]);
});

test('ordered twice before it came: the invoice is of both, the older first', () => {
  const two = [ordered('a', '1:apple', 5, '2026-12-10'), ordered('b', '1:apple', 3, '2026-12-11')];
  const r = run(two, supplier([['2026-12-12', { apple: 8 }]]));
  assert.deepEqual(r.deliveries.flatMap(told).sort(), ['a: 5/5/- asOrdered', 'b: 3/3/- asOrdered']);
  const less = run(two, supplier([['2026-12-12', { apple: 6 }]])), more = run(two, supplier([['2026-12-12', { apple: 9 }]]));
  assert.deepEqual(less.deliveries.flatMap(told).sort(), ['a: 5/5/- asOrdered', 'b: 3/1/- billLess2']);
  assert.deepEqual(more.deliveries.flatMap(told).sort(), ['a: 5/5/- asOrdered', 'b: 3/4/- billMore1']);
});

test('ordered again after it was missed: only the new order waits', () => {
  const reports = [ordered('a', '1:apple', 5, '2026-12-10'), ordered('m', '1:mango', 1, '2026-12-10'), ordered('b', '1:apple', 5, '2026-12-14')];
  const r = run(reports, supplier([['2026-12-12', { mango: 1 }]]));
  assert.deepEqual([of(r, '2026-12-10').state, of(r, '2026-12-10').rows.find((x) => x.key === 'a').settled, of(r, '2026-12-14').state], ['done', 'again', 'waiting']);
  const later = run(reports, supplier([['2026-12-12', { mango: 1 }], ['2026-12-16', { apple: 5 }]]));
  assert.deepEqual(told(of(later, '2026-12-14')), ['b: 5/5/- asOrdered']);
});

test('ordered from another supplier since: the second is matched by the linked product', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-10'), ordered('m', '1:mango', 1, '2026-12-10'), ordered('b', '1:apple', 5, '2026-12-14', { sentTo: '2' })],
    supplier([['2026-12-12', { mango: 1 }]]), supplier([['2026-12-16', { apple: 5 }]], { groupId: 2, title: 'צרפתי', name: () => 'Apple' }));
  assert.deepEqual([of(r, '2026-12-10').state, told(of(r, '2026-12-14', '2'))], ['done', ['b: 5/5/- asOrdered']]);
});

test('settled by the owner: nothing left to look at', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-10', { settled: 'cancelled', settledAt: at('2026-12-13') }), ordered('m', '1:mango', 10, '2026-12-10')],
    supplier([['2026-12-12', { mango: 10 }], ['2026-12-20', { apple: 5 }]]));
  assert.deepEqual([of(r, '2026-12-10').state, told(of(r, '2026-12-10'))], ['done', ['a: 5/0/- notOnInvoice', 'm: 10/10/- asOrdered']]);
});

test('the owner dealt with its differences', () => {
  const inv = supplier([['2026-12-22', { berry: 5, mango: 10 }]]);
  assert.equal(withReceipts([ordered('m', '1:mango', 10, '2026-12-20')], [], {}, inv).deliveries[0].state, 'problem');
  assert.equal(withReceipts([ordered('m', '1:mango', 10, '2026-12-20')], [{ id: '1_2026-12-20', closed: 1 }], {}, inv).deliveries[0].state, 'done');
});

test('a pack counted as one or by its units is the same order', () => {
  const r = run([ordered('m', '1:mango', 2, '2026-12-10')], supplier([['2026-12-12', { mango: 20 }]], { pack: { mango: 10 } }));
  assert.deepEqual(told(r.deliveries[0]), ['m: 2/2/- asOrdered']);
});

test('a quantity that was not kept, or not read: only whether it is there', () => {
  assert.deepEqual(told(run([ordered('m', '1:mango', null, '2026-12-10')], supplier([['2026-12-12', { mango: 3 }]])).deliveries[0]), ['m: -/3/- asOrdered']);
  const r = withReceipts([ordered('m', '1:mango', 10, '2026-12-20')], [], {}, supplier([['2026-12-22', { mango: null }]]));
  assert.deepEqual([told(r.deliveries[0]), r.deliveries[0].bill], [['m: 10/10/- asOrdered'], [{ key: 'm', title: 'הורייזון מנגו', qty: null }]]);
});

test('flavors the invoice does not name are marked', () => {
  const r = run([ordered('k', 'm:1:kiwi', 5, '2026-12-10'), ordered('l', 'm:1:lime', 5, '2026-12-10')], supplier([['2026-12-12', { gen: 10 }]]));
  assert.deepEqual(r.deliveries[0].rows.map((x) => [x.billed, x.unnamed]), [[5, true], [5, true]]);
});

test('by hand: found by its short name, or as a kind of what the invoice names in general (owner, 2026-12-28)', () => {
  const s = stateOf({ me: { owner: true }, suppliers: [{ id: '1', title: 'חייל', compare: true }],
    products: [{ id: 'm:1:pin', sid: '1', name: 'סיכות (סיכת שייטת)', nick: 'סיכת שייטת', manual: true }],
    reports: [ordered('pin', 'm:1:pin', 3, '2026-12-20'), ...[['nb', 'חם צוואר פרווה שחור', 20], ['ng', 'חם צוואר פרווה ירוק', 20], ['hg', 'כובע פליז ירוק', 10], ['hb', 'כובע פליז שחור', 20], ['x', 'כובע צמר', 4]]
      .map(([id, text, qty]) => ordered(id, null, qty, '2026-12-20', { text }))] });
  // "חם צוואר פרווה" is closer, but isn't on this invoice.
  const sup = supplier([['2026-12-10', { fur: 10, hat: 1 }], ['2026-12-22', { neck: 40, fleece: 30, pin: 3 }]], { name: (k) => ({ fur: 'חם צוואר פרווה', hat: 'כובע', neck: 'חם צוואר', fleece: 'כובע פליס', pin: 'סיכת שייטת' })[k] });
  const d = of(receiving(s, [sup], new Map(), NOW), '2026-12-20');
  assert.deepEqual(told(d), ['hb: 20/20/- asOrdered', 'hg: 10/10/- asOrdered', 'nb: 20/20/- asOrdered', 'ng: 20/20/- asOrdered', 'pin: 3/3/- asOrdered', 'x: 4/0/- notOnInvoice']);
  assert.deepEqual(d.bill.map((x) => [x.key, x.qty]).sort(), [['hb', 20], ['hg', 10], ['nb', 20], ['ng', 20], ['pin', 3]]);
  assert.deepEqual(d.rows.filter((x) => x.handwritten).map((x) => x.key), ['x']);
  // Counted before that was known, by the invoice's own products.
  const c = of(receiving(s, [sup], new Map(), NOW, [came('2026-12-20', { 'u:1:neck': 35, 'u:1:fleece': 30, 'u:1:pin': 3 })]), '2026-12-20');
  assert.deepEqual(told(c), ['hb: 20/20/20 ok', 'hg: 10/10/10 ok', 'nb: 20/20/20 ok', 'ng: 20/20/15 charged5', 'pin: 3/3/3 ok', 'x: 4/0/0 notSent']);
});

test('an invoice of goods ordered some other way is not taken for this order', () => {
  const r = run([ordered('m', '1:mango', 10, '2026-12-10')], supplier([['2026-12-12', { mango: 10 }], ['2026-12-20', { berry: 3 }]]));
  assert.deepEqual([r.deliveries.length, r.deliveries[0].invoices.map((c) => c.date)], [1, ['2026-12-12']]);
});

test('an invoice whose lines were not read says so, and blames nothing', () => {
  const [d] = run([ordered('m', '1:mango', 10, '2026-12-13')], supplier([['2026-12-01', { mango: 1 }], ['2026-12-14', {}]])).deliveries;
  assert.deepEqual([d.unread.number, told(d), d.state], ['N1', ['m: 10/-/- waiting'], 'waiting']);
});

test('a supplier whose invoices never list products: ordered against what came; one that is switched off: nothing, unless opened by hand', () => {
  const blind = supplier([['2026-12-22', {}]]);
  const reports = [ordered('m', '1:mango', 10, '2026-12-20')];
  assert.deepEqual([run(reports, blind).deliveries[0].compares, run(reports, blind).deliveries[0].state], [false, 'waiting']);
  assert.deepEqual(told(withReceipts(reports, [came('2026-12-20', { m: 7 })], {}, blind).deliveries[0]), ['m: 10/-/7 missing3']);
  const off = [ordered('x', undefined, 5, '2026-12-20', { sid: '3', sentTo: '3', text: 'נייר' }), ordered('n', undefined, 5, '2026-12-01', { sid: '3', sentTo: '3', text: 'שקיות' })];
  const r = run(off, supplier([['2026-12-22', { paper: 5 }]], { groupId: 3, title: 'גואה' }));
  assert.deepEqual([r.deliveries, r.off.map((d) => [d.id, d.titles])], [[], [['3_2026-12-20', ['נייר']], ['3_2026-12-01', ['שקיות']]]]);
  const hand = receiving(state(off), [], new Map(), NOW, [{ id: '3_2026-12-20', day: '2026-12-20', opened: 1 }, { id: '3:m5_2026-12-26', day: '2026-12-26', opened: 1 }]);
  assert.deepEqual(hand.deliveries.map((d) => [d.id, d.state, d.rows.length, d.fills]), [['3:m5_2026-12-26', 'waiting', 0, true], ['3_2026-12-20', 'waiting', 1, false]]);
});

test('credits and order emails are not goods that came', () => {
  const sup = supplier([['2026-12-12', { mango: -10 }]]);
  sup.products[0].purchases.push({ date: '2026-12-12', quantity: 10, documentId: -5, orderNumber: '77', pack: 1 });
  sup.products.push({ key: 'grape', name: 'הורייזון ענבים', purchases: [{ date: '2026-12-01', quantity: 1, documentId: 1, pack: 1 }] });
  assert.deepEqual(told(run([ordered('m', '1:mango', 10, '2026-12-10')], sup).deliveries[0]), ['m: 10/-/- waiting']);
});

test('a missing product already in the next order says so', () => {
  const r = run([ordered('a', '1:apple', 5, '2026-12-20'), ordered('m', '1:mango', 1, '2026-12-20'), { id: 'n', pid: '1:apple', sid: '1', level: 'out', closed: false, at: NOW }], supplier([['2026-12-22', { mango: 1 }]]));
  assert.deepEqual(r.deliveries[0].rows.map((x) => [x.key, x.again]), [['a', true], ['m', false]]);
});

test('only what the open order lacks is left to order again, as it changes there', () => {
  const sup = supplier([['2026-12-22', { mango: 1 }]]), later = at('2026-12-23');
  const a = (more, ...others) => run([ordered('a', '1:apple', 30, '2026-12-20', more), ordered('m', '1:mango', 1, '2026-12-20'), ...others], sup).deliveries.find((d) => d.day === '2026-12-20').rows.find((x) => x.key === 'a');
  const open = (qty) => ({ id: 'n', pid: '1:apple', sid: '1', level: 'out', closed: false, at: NOW, qty });
  assert.deepEqual([[30], [29], [40], [null]].map(([q]) => { const r = a({}, open(q)); return [r.next.quantity, leftOf(r, 0)]; }), [[30, 0], [29, 1], [40, 0], [5, 25]]);
  assert.equal(leftOf(a({}), 0), 30);
  // Ordered again by hand: a gap shows while that order is open; not once it was sent.
  const again = { settled: 'again', settledAt: later };
  const r = a(again, open(29));
  assert.deepEqual([r.settled, r.follow, leftOf(r, 0)], ['again', true, 1]);
  const sent = a(again, ordered('n', '1:apple', 29, '2026-12-24'));
  assert.deepEqual([sent.settled, sent.follow, sent.dropped, leftOf(sent, 0)], ['again', false, false, 0]);
  // Taken off the open order: missing as before.
  const gone = a(again);
  assert.deepEqual([gone.settled, gone.dropped, leftOf(gone, 0)], [null, true, 30]);
  // Given up: nothing to order.
  assert.equal(leftOf(a({ settled: 'cancelled', settledAt: later }), 0), 0);
});

test('out at the supplier: a label, dealt with, and still can be ordered again', () => {
  const sup = supplier([['2026-12-22', { mango: 1 }]]), later = at('2026-12-23');
  const d = (more, ...others) => run([ordered('a', '1:apple', 30, '2026-12-20', { noStock: true, settledAt: later, ...more }), ordered('m', '1:mango', 1, '2026-12-20'), ...others], sup).deliveries.find((x) => x.day === '2026-12-20');
  const a = (...args) => d(...args).rows.find((x) => x.key === 'a');
  const open = { id: 'n', pid: '1:apple', sid: '1', level: 'out', closed: false, at: NOW, qty: 29, noStock: true };
  const says = (r) => [r.settled, r.out, r.problem, leftOf(r, gotOf(r, false))];
  // Nothing to look at; the rest of the order is still waited for.
  assert.equal(d({ settled: 'nostock' }).state, 'waiting');
  assert.deepEqual(says(a({ settled: 'nostock' })), ['nostock', true, false, 30]);
  // Before any invoice nothing of it is taken as come.
  assert.equal(gotOf({ line: true, absent: true, ordered: 5, billed: null }, false), 0);
  assert.equal(gotOf({ line: true, absent: true, ordered: 5, billed: 3 }, false), 3);
  // In the open order, by hand or not, the label stays; taken off that order it is as before.
  assert.deepEqual(says(a({ settled: 'nostock' }, open)), ['nostock', true, false, 1]);
  assert.deepEqual(says(a({ settled: 'again' }, open)), ['again', true, false, 1]);
  assert.deepEqual(says(a({ settled: 'again' })), ['nostock', true, false, 30]);
  // Sent since: that order is the one waited for, and says how it was ordered.
  const sent = ordered('n', '1:apple', 29, '2026-12-24', { noStock: true });
  assert.deepEqual(says(a({ settled: 'nostock' }, sent)), ['again', false, false, 0]);
  assert.equal(run([sent], sup).deliveries[0].rows[0].wasOut, true);
});

test('an invoice moved to another order: that one has it, and the server is told of both', () => {
  const reports = [ordered('a', '1:apple', 5, '2026-12-18'), ordered('b', '1:apple', 5, '2026-12-20')];
  const inv = supplier([['2026-12-22', { apple: 5 }]]);
  const first = withReceipts(reports, [], {}, inv);
  assert.deepEqual([told(of(first, '2026-12-18')), told(of(first, '2026-12-20'))], [['a: 5/5/- asOrdered'], ['b: 5/-/- waiting']]);
  const sent = billsToSend(first, []);
  assert.deepEqual(sent, [{ id: '1_2026-12-18', number: 'N0', date: '2026-12-22', docs: [100], rows: [{ key: 'a', title: 'הורייזון תפוח', qty: 5 }] }]);
  const receipts = [{ id: '1_2026-12-18', bill: sent[0] }];
  assert.deepEqual(billsToSend(withReceipts(reports, receipts, {}, inv), receipts), []);
  const moved = withReceipts(reports, receipts, { 100: '1_2026-12-20' }, inv);
  assert.deepEqual([told(of(moved, '2026-12-18')), told(of(moved, '2026-12-20'))], [['a: 5/-/- waiting'], ['b: 5/5/- asOrdered']]);
  assert.deepEqual(billsToSend(moved, receipts).map((b) => [b.id, b.rows?.length ?? null]).sort(), [['1_2026-12-18', null], ['1_2026-12-20', 1]]);
});

test('an employee\'s photo stands for the invoice until it is read here; one the phone read counts before this copy has it', () => {
  const reports = [ordered('g', '1:grape', 8, '2026-12-20'), ordered('a', '1:apple', 5, '2026-12-20')];
  const read = { number: '77', date: '2026-12-22', rows: [{ key: 'g', title: 'ענבים', qty: 6 }, { key: 'n:נייר', title: 'נייר', qty: 2 }] };
  const photo = { files: [], by: 'נועה', at: 1, read };
  const none = supplier([['2026-12-01', { mango: 1 }]]);
  const by = (receipt) => withReceipts(reports, [{ id: '1_2026-12-20', ...receipt }], {}, none).deliveries[0];
  assert.deepEqual([told(by({ photo })), by({ photo }).invoices[0].photo], [['a: 5/0/- notOnInvoice', 'g: 8/6/- billLess2', 'n:נייר: -/2/- extraBill'], true]);
  const bill = { ...read, docs: [999] };
  assert.deepEqual([by({ bill }).invoices[0].photo, billsToSend({ deliveries: [by({ bill })], known: new Set([100]) }, [{ id: '1_2026-12-20', bill }])], [false, []]);
  // The same invoice by mail: it replaces the photo, it isn't added to it.
  const real = withReceipts(reports, [{ id: '1_2026-12-20', photo, came: { by: 'נועה', at: at('2026-12-24'), items: [{ key: 'g', title: 'ענבים', qty: 6 }] } }], {}, supplier([['2026-12-22', { grape: 6 }]]));
  assert.deepEqual(told(real.deliveries[0]), ['a: 5/0/0 notSent', 'g: 8/6/6 sentLess2']);
});

test('ordered after the count: not known to have come', () => {
  const r = withReceipts([ordered('g', '1:grape', 8, '2026-12-24'), ordered('a', '1:apple', 5, '2026-12-24', { orderedAt: at('2026-12-24', '18:00') })],
    [{ id: '1_2026-12-24', came: { by: 'נועה', at: at('2026-12-24', '12:00'), items: [{ key: 'g', title: 'ענבים', qty: 8 }] } }], {}, supplier([['2026-12-01', { mango: 1 }]]));
  assert.deepEqual(told(r.deliveries[0]), ['a: 5/-/- waiting', 'g: 8/-/8 ok']);
});

test('what the three numbers say', () => {
  const v = (ordered, billed, arrived, more = {}) => { const { kind, n } = verdictOf({ line: true, ordered, billed, arrived, ...more }); return kind + (n ?? ''); };
  assert.deepEqual([v(5, 5, 7), v(5, 0, 5), v(5, 7, 7), v(5, null, 0), v(5, null, 6), v(5, 5, 5, { unsure: true }), v(5, 5, 4, { unsure: true }), v(null, 3, 3), v(5, 5, null)],
    ['moreThanBill2', 'notOnBill', 'sentMore2', 'notCame', 'cameMore1', 'ok', 'sentLess1', 'ok', 'asOrdered']);
});

test('the comparison is on for the suppliers who list their products, unless set', () => {
  for (const title of ['חייל מצטיין בע"מ', 'עומר זינגר יזמות ופיתוח בעמ', 'VAPE STATION', 'גיק סיג שיווק בע"מ', 'Machsanit 2020', 'צפניה ברזילי בע"מ - La Casa Del Cigar', "ג.י.אסיף סחר בע''מ", 'גו טקטיקל בע"מ', 'הוד והדר יזמות וסחר בעמ']) assert.ok(compares({ title }), title);
  for (const title of ['גואה', 'לוחמים ישראל בע"מ', 'צרפתי מעלות בע"מ', 'קלאסיג וייפ', 'אילן - מחסנית', '']) assert.ok(!compares({ title }), title);
  assert.ok(!compares({ title: 'VAPE STATION', compare: false }));
  assert.ok(compares({ title: 'גואה', compare: true }));
});

test('the label of a row: short, exact or over, and by how many', () => {
  const m = (ordered, billed, arrived, more = {}) => { const row = { line: true, ordered, billed, arrived, ...more }; const x = markOf({ ...row, verdict: verdictOf(row) }); return x && x.kind + (x.n ?? ''); };
  assert.deepEqual([m(8, 8, 8), m(8, 8, null), m(8, null, 8)], ['exact', 'exact', 'exact']);
  assert.deepEqual([m(8, 8, 6), m(8, 6, null), m(8, 0, null), m(8, 0, 0), m(8, null, 0), m(8, null, 5)], ['short2', 'short2', 'short8', 'short8', 'short8', 'short3']);
  assert.deepEqual([m(8, 8, 9), m(8, 10, null), m(8, 0, 8), m(null, 3, 3, { line: false }), m(null, 0, 1, { line: false })], ['over1', 'over2', 'over8', 'over3', 'over1']);
  // Not known: no label.
  assert.deepEqual([m(8, null, null), m(8, 8, null, { unsure: true }), m(null, 3, 3), m(null, 0, 0, { line: false })], [null, null, null, null]);
});

test('a row leads to its product, one off the invoice too', () => {
  const [d] = run([ordered('m', '1:mango', 10, '2026-12-20')], supplier([['2026-12-22', { mango: 10, berry: 5 }]])).deliveries;
  assert.deepEqual(d.rows.map((r) => [r.key, r.pid]).sort(), [['m', '1:mango'], ['u:1:berry', '1:berry']]);
});

test('the "came" column: what was marked, before that the invoice, else the order; order again is what was ordered less that', () => {
  const row = { line: true, ordered: 10, billed: 8, unsure: false, arrived: null };
  assert.equal(gotOf(row, null), 8);
  assert.equal(gotOf({ ...row, billed: null }, null), 10);
  assert.equal(gotOf({ ...row, unsure: true }, null), null);
  assert.equal(gotOf({ ...row, arrived: 3 }, { by: 'נועה' }), 3);
  assert.equal(gotOf(row, { by: 'נועה' }), null);
  assert.equal(shortOf(row, 3), 7);
  // Charged for more than was ordered: still against the order.
  assert.equal(shortOf({ ...row, billed: 12 }, 9), 1);
  assert.equal(shortOf(row, 12), 0);
  assert.equal(shortOf(row, null), 0);
  assert.equal(shortOf({ ...row, line: false, ordered: null }, 0), 0);
});

test('the versions of a product are under one row, folded when they all came or none did', () => {
  const r = (title, billed, good = billed === 1) => ({ key: title, line: true, title, ordered: 1, billed, arrived: null, settled: null, verdict: { good } });
  const groups = modelsOf([r('מעיל Aztec (שחור M)', 0), r('סיכה', 1), r('מעיל Aztec (חאקי S)', 0), r('כובע · ירוק', 1), r('כובע · שחור', 0), r('כפפות (L)', 1)]);
  assert.deepEqual(groups.map((g) => [g.model, g.rows.length, g.same]), [['מעיל Aztec', 2, true], [null, 1, true], ['כובע', 2, false], [null, 1, true]]);
});

/** A supplier's delivery notes with no invoice yet (data.js waitingNotes): [id, day, {product key: quantity}]. */
const waiting = (sup, notes) => {
  const products = supplier(notes.map(([, date, items]) => [date, items])).products;
  for (const p of products) for (const b of p.purchases) b.documentId = -notes[b.documentId - 100][0];
  return { ...sup, waiting: { products, notes: notes.map(([id, date]) => ({ documentId: -id, date, number: `T${id}`, total: null, notes: [{ id, date, number: `T${id}`, goods: true }] })) } };
};
/** An invoice connected to its notes: their numbers and days. */
const connected = (sup, ...notes) => ({ ...sup, invoices: sup.invoices.map((inv, i) => (i ? inv : { ...inv, notes: notes.map(([id, date, goods = true]) => ({ id, date, number: `T${id}`, goods })) })) });
const NONE = supplier([['2026-12-01', { mango: 1 }]]);

test('a delivery note before its invoice: counted by it; the invoice then joins the same delivery and the count stays (owner, 2026-12-28)', () => {
  const reports = [ordered('g', '1:grape', 8, '2026-12-18'), ordered('a', '1:apple', 5, '2026-12-18'), ordered('g2', '1:grape', 8, '2026-12-23')];
  const early = run(reports, waiting(NONE, [[7, '2026-12-20', { grape: 6, apple: 5, berry: 2 }]]));
  assert.deepEqual(told(of(early, '2026-12-18')), ['a: 5/5/- asOrdered', 'g: 8/6/- billLess2', 'u:1:berry: -/2/- extraBill']);
  assert.deepEqual(told(of(early, '2026-12-23')), ['g2: 8/-/- waiting']);
  const sent = billsToSend(early, []);
  assert.deepEqual(sent.map((x) => [x.id, x.number, x.date, x.docs, x.note]), [['1_2026-12-18', 'T7', '2026-12-20', [-7], true]]);
  // Counted by the note, then its invoice came, after another order was sent.
  const counted = came('2026-12-18', { g: 6, a: 4, 'u:1:berry': 2 }, { bill: sent[0] });
  const later = withReceipts(reports, [counted], {}, connected(supplier([['2026-12-25', { grape: 6, apple: 5, berry: 2 }]]), [7, '2026-12-20']));
  assert.deepEqual(told(of(later, '2026-12-18')), ['a: 5/5/4 charged1', 'g: 8/6/6 sentLess2', 'u:1:berry: -/2/2 extraBoth']);
  assert.deepEqual(told(of(later, '2026-12-23')), ['g2: 8/-/- waiting']);
  assert.deepEqual(of(later, '2026-12-18').invoices, [{ documentId: 100, number: 'N0', date: '2026-12-25' }]);
  assert.deepEqual(billsToSend(later, [counted]).map((x) => [x.id, x.docs, x.note]), [['1_2026-12-18', [100], undefined]]);
});

test('a note is only of an order something of it was in; one not connected to the invoice that lists the same is not counted twice', () => {
  const reports = [ordered('g', '1:grape', 8, '2026-12-18')];
  assert.deepEqual(told(of(run(reports, waiting(NONE, [[7, '2026-12-20', { berry: 5 }]])), '2026-12-18')), ['g: 8/-/- waiting']);
  // A note from before the order: its invoice still answers by its own day.
  const inv = connected(supplier([['2026-12-22', { grape: 8 }]]), [7, '2026-12-10']);
  assert.deepEqual(told(of(run(reports, inv), '2026-12-18')), ['g: 8/8/- asOrdered']);
  // Not connected, and an invoice lists the same: once.
  const twice = waiting(supplier([['2026-12-22', { grape: 6 }]]), [[7, '2026-12-20', { grape: 6 }]]);
  assert.deepEqual(told(of(run(reports, twice), '2026-12-18')), ['g: 8/6/- billLess2']);
});

test('a note the owner moved keeps its order when the invoice comes; two notes of one invoice, each its own order', () => {
  const reports = [ordered('g', '1:grape', 5, '2026-12-18'), ordered('b', '1:grape', 5, '2026-12-20')];
  const moves = { '-7': '1_2026-12-20' };
  for (const sup of [waiting(NONE, [[7, '2026-12-21', { grape: 5 }]]), connected(supplier([['2026-12-24', { grape: 5 }]]), [7, '2026-12-21'])]) {
    const r = withReceipts(reports, [], moves, sup);
    assert.deepEqual([...told(of(r, '2026-12-18')), ...told(of(r, '2026-12-20'))], ['g: 5/-/- waiting', 'b: 5/5/- asOrdered']);
  }
  const both = run(reports, connected(supplier([['2026-12-24', { grape: 10 }]]), [7, '2026-12-19'], [8, '2026-12-21']));
  assert.deepEqual([...told(of(both, '2026-12-18')), ...told(of(both, '2026-12-20'))], ['g: 5/5/- asOrdered', 'b: 5/5/- asOrdered']);
});

test('a note read by the phone counts before this copy has it, and is known as one', () => {
  const bill = { number: 'T7', date: '2026-12-20', docs: [-7], note: true, rows: [{ key: 'g', title: 'ענבים', qty: 6 }] };
  const d = withReceipts([ordered('g', '1:grape', 8, '2026-12-18')], [{ id: '1_2026-12-18', bill }], {}, NONE).deliveries[0];
  assert.deepEqual([told(d), d.invoices[0].note], [['g: 8/6/- billLess2'], true]);
});

// --- an invoice that answers no order opens a delivery (owner, 2027-01-01) ---
const LATE = at('2027-01-03');
const late = (reports, receipts, moves, ...suppliers) => receiving(state(reports), suppliers, new Map(), LATE, receipts, moves);
const OWN = '1:b100_2027-01-01';

test('an invoice with no order opens a delivery: what was ordered is not known, and nothing is wrong', () => {
  const inv = supplier([['2027-01-01', { apple: 5, grape: 3 }]]), r = late([], [], {}, inv), [d] = r.deliveries;
  assert.deepEqual([d.id, d.byBill, d.state, told(d), d.rows.map((x) => x.unknown)], [OWN, true, 'waiting', ['u:1:apple: -/5/- asOrdered', 'u:1:grape: -/3/- asOrdered'], [true, true]]);
  assert.deepEqual(billsToSend(r, []), [{ id: OWN, number: 'N0', date: '2027-01-01', docs: [100], rows: [{ key: 'u:1:apple', title: 'הורייזון תפוח', qty: 5 }, { key: 'u:1:grape', title: 'הורייזון ענבים', qty: 3 }] }]);
  const counted = late([], [{ id: OWN, day: '2027-01-01', came: { by: 'נועה', at: LATE, items: [{ key: 'u:1:apple', title: 'x', qty: 4 }, { key: 'u:1:grape', title: 'x', qty: 3 }] } }], {}, inv).deliveries[0];
  assert.deepEqual([counted.state, told(counted)], ['problem', ['u:1:apple: -/5/4 charged1', 'u:1:grape: -/3/3 ok']]);
});

test('no delivery by an old invoice, a supplier switched off, or one whose order it answers', () => {
  assert.deepEqual(late([], [], {}, supplier([['2026-12-31', { apple: 5 }]])).deliveries, []);
  assert.deepEqual(late([], [], {}, supplier([['2027-01-01', { paper: 5 }]], { groupId: 3, title: 'גואה' })).deliveries, []);
  const r = late([ordered('a', '1:apple', 5, '2026-12-30')], [{ id: OWN, day: '2027-01-01', bill: { rows: [{ key: 'u:1:apple', title: 'x', qty: 5 }], docs: [100] } }], {}, supplier([['2027-01-01', { apple: 5 }]]));
  assert.deepEqual(r.deliveries.map((d) => d.id), ['1_2026-12-30']);
  // It was told as a delivery of its own before: no more.
  assert.deepEqual(billsToSend(r, [{ id: OWN, bill: { rows: [], docs: [100] } }]).at(-1), { id: OWN, rows: null });
});

test('what was ordered, filled in afterwards, is compared as any order; the next invoice opens its own', () => {
  const filled = (id, pid, sentQty) => ordered(id, pid, sentQty, '2027-01-01', { delivery: OWN });
  const r = late([filled('a', '1:apple', 8), filled('b', '1:berry', 2)], [{ id: OWN, day: '2027-01-01', bill: { rows: [], docs: [100] } }], {},
    supplier([['2027-01-01', { apple: 5, grape: 3 }], ['2027-01-02', { apple: 3, mango: 1 }]]));
  assert.deepEqual([told(of(r, '2027-01-01', '1:b100')), of(r, '2027-01-01', '1:b100').state], [['a: 8/5/- billLess3', 'b: 2/0/- notOnInvoice', 'u:1:grape: -/3/- asOrdered'], 'problem']);
  assert.deepEqual(told(of(r, '2027-01-02', '1:b101')), ['u:1:apple: -/3/- asOrdered', 'u:1:mango: -/1/- asOrdered']);
});

test('a delivery note opens it, and its invoice goes on with the same one', () => {
  const inv = supplier([['2027-01-02', { apple: 5 }]]);
  inv.invoices[0].notes = [{ id: 7, date: '2027-01-01', goods: true }];
  const rec = { id: '1:n7_2027-01-01', day: '2027-01-01', bill: { rows: [{ key: 'u:1:apple', title: 'x', qty: 5 }], docs: [-7], note: true } };
  assert.deepEqual(late([], [rec], {}, inv).deliveries.map((d) => [d.id, d.invoices[0].documentId]), [['1:n7_2027-01-01', 100]]);
});

test('the owner says it is not of the order it was matched to: a delivery of its own', () => {
  const inv = supplier([['2027-01-02', { apple: 5 }]]), id = ownDelivery('1', { documentId: 100, date: '2027-01-02' });
  const r = late([ordered('a', '1:apple', 5, '2026-12-30')], [], { 100: id }, inv);
  assert.deepEqual(r.deliveries.map((d) => [d.id, told(d)]), [[id, ['u:1:apple: -/5/- asOrdered']], ['1_2026-12-30', ['a: 5/-/- waiting']]]);
});

test('an order on its way and an invoice with nothing of it: two deliveries, unless the order was written by hand', () => {
  const inv = supplier([['2027-01-02', { grape: 5 }]]);
  assert.deepEqual(late([ordered('a', '1:apple', 5, '2026-12-30')], [], {}, inv).deliveries.map((d) => [d.id, d.state]), [['1:b100_2027-01-02', 'waiting'], ['1_2026-12-30', 'waiting']]);
  assert.deepEqual(late([ordered('t', null, 5, '2026-12-30', { text: 'סגול קטן' })], [], {}, inv).deliveries.map((d) => d.id), ['1_2026-12-30']);
});
