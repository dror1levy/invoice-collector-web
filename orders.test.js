// node --test web/orders.test.js (the phone's twin: StockTest.kt, the same cases)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invoiceNameAt, openOrders, orderMessage, stateOf } from './orders.js';

const raw = (on, products, reports) => stateOf({ me: { name: 'ד', owner: true }, suppliers: [{ id: '1', title: 'אלפא', ...(on == null ? {} : { invoiceNames: on }) }, { id: '2', title: 'בטא', invoiceNames: true }],
  attrTypes: [{ name: 'מידה', values: ['L', 'M'] }], products, reports: reports ?? products.map((p, i) => ({ id: `r${i}`, pid: p.id, sid: p.sid, level: 'out', qty: 2 })) });
const techno = { id: '1:t', sid: '1', name: 'Techno number 5 Watermelon ice 2.5KG', nick: 'אבטיח אייס' };
const message = (s) => orderMessage(openOrders(s)[0].lines).replace(/[\u200E\u200F]/g, '');

test('the order carries the short name, unless the supplier is set to its invoices\' names', () => {
  for (const on of [null, false]) assert.match(message(raw(on, [techno])), /• אבטיח אייס – 2 יח'/);
  const s = raw(true, [techno]);
  assert.match(message(s), /• Techno number 5 Watermelon ice 2\.5KG – 2 יח'/);
  // On the screen it stays the owner's.
  assert.equal(openOrders(s)[0].lines[0].title, 'אבטיח אייס');
});

test('no name on the supplier\'s invoices: the short one', () => {
  assert.match(message(raw(true, [{ id: 'm:1', sid: '1', name: 'גרסה (תות)', nick: 'תות', manual: true }])), /• תות – /);
  const free = raw(true, [], [{ id: 'r', pid: null, sid: '1', text: 'שקיות', level: 'out' }]);
  assert.match(message(free), /• שקיות/);
  // Only "also from" there, with no product of its own.
  const also = raw(true, [{ ...techno, alsoFrom: ['2'] }]);
  assert.equal(invoiceNameAt(also, also.products[0], '2'), null);
});

test('ordered from another supplier: by the name on that one\'s invoices', () => {
  const s = raw(true, [techno, { id: '2:x', sid: '2', name: 'WM ICE 5', sameAs: '1:t' }], []);
  assert.equal(invoiceNameAt(s, s.products[0], '2'), 'WM ICE 5');
});

test('two products the invoices name alike are told apart by their attributes', () => {
  const s = raw(true, [{ id: '1:l', sid: '1', name: 'Fleece shirt', attrs: { מידה: 'L' } }, { id: '1:m', sid: '1', name: 'Fleece shirt', attrs: { מידה: 'M' } }, { id: '1:c', sid: '1', name: 'Coat L', attrs: { מידה: 'L' } }]);
  assert.deepEqual(s.products.map((p) => invoiceNameAt(s, p, '1')), ['Fleece shirt · L', 'Fleece shirt · M', 'Coat L']);
});

test('only a supplier\'s own products can be linked as the same item, not ones with links of their own', () => {
  const s = stateOf({ me: { owner: true }, suppliers: [{ id: '1', title: 'א' }, { id: '2', title: 'ב' }], reports: [], products: [
    { id: 'a', sid: '1', name: 'סיגרלה', alsoFrom: ['2'] }, { id: 'b', sid: '2', name: 'Oreg' }, { id: 'c', sid: '2', name: 'main' },
    { id: 'd', sid: '1', name: 'x', sameAs: 'c' }, { id: 'e', sid: '2', name: 'משלוח', hidden: true, ignored: true }] });
  const a = s.product('a');
  assert.deepEqual(s.linkable(a, '2').map((x) => x.id), ['b']);
  assert.deepEqual(s.sources(a).map((x) => [x.sid, x.product?.id ?? null]), [['1', 'a'], ['2', null]]);
});

test('a box is sent as units to the supplier that counts them', () => {
  const s = raw(null, [{ id: '1:box', sid: '1', name: 'סיגר', lastQty: 2 }, { id: '2:u', sid: '2', name: 'Oreg', sameAs: '1:box' }], [
    { id: 'a', pid: '1:box', sid: '1', to: '2', level: 'out' }, { id: 'b', pid: '1:box', sid: '1', level: 'out' }]);
  const lines = openOrders(s, new Map([['2:u', 25]])).flatMap((o) => o.lines);
  const of = (id) => { const l = lines.find((x) => x.report.id === id); return [l.quantity, l.sentQuantity]; };
  assert.deepEqual([of('a'), of('b')], [[2, 50], [2, 2]]);
  assert.match(orderMessage(lines.filter((l) => l.report.id === 'a')), / – 50 יח'/);
});
