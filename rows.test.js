import test from 'node:test';
import assert from 'node:assert/strict';
import { stateOf } from './orders.js?v=225';
import { byHand, foundByHand, handMade, isSized, lineOf, markOf, rowsOf, sections, siblings, similarByHand, sizeLines, sizeTable } from './rows.js?v=225';

const attrTypes = [{ name: 'מידה', values: ['S', 'M', 'L', '3XL'] }, { name: 'צבע', values: ['שחור', 'זית'] }];
const size = (id, s, x = {}) => ({ id, sid: '36', name: `GN ANGEL ${s}`, nick: 'מעיל ANGEL', series: 'מעיל ANGEL', cat: 'ציוד', attrs: { 'מידה': s, 'צבע': 'שחור' }, ...x });
const state = (products, x = {}) => stateOf({ me: { owner: true }, suppliers: [{ id: '36', title: 'גו' }], categories: [], attrTypes, products, reports: [], ...x });
const item = (p, totalQuantity = 0) => ({ shared: p, name: p.name, supplier: 'גו', groupId: 36, bought: totalQuantity ? { totalQuantity, purchaseCount: 1, lastDate: '2026-12-01' } : null });

test('the sizes of a model are one row where the first of them stood', () => {
  const s = state([{ id: 'a', sid: '36', name: 'כפפות' }, size('m', 'M'), { id: 'b', sid: '36', name: 'נעל' }, size('l', 'L')]);
  const rows = rowsOf(s.products.map((p, i) => item(p, i)));
  assert.deepEqual(rows.map((r) => r.name), ['כפפות', 'מעיל ANGEL', 'נעל']);
  assert.equal(rows[1].main.shared.id, 'l');
  assert.equal(rows[1].quantity, 4);
});

test("a kind's full list: apart by supplier, by name, the numbers running on", () => {
  const s = state([size('m', 'M'), size('l', 'L')]);
  const of = (groupId, shared, name = shared.name) => ({ shared, name, supplier: `ספק ${groupId}`, groupId, bought: null });
  const parts = sections([of(7, { name: 'zippo' }), of(36, s.products[0]), of(7, { name: 'Aroma' }), of(9, { name: 'נר' }), of(36, s.products[1]), of(36, { name: 'כפפות' })], [36, 7]);
  assert.deepEqual(parts.map((p) => [p.supplier, p.from, p.rows.map((r) => r.name)]), [['ספק 36', 1, ['כפפות', 'מעיל ANGEL']], ['ספק 7', 3, ['Aroma', 'zippo']], ['ספק 9', 5, ['נר']]]);
});

test('flavors stay a row each', () => {
  const s = state(['Mango', 'Grape'].map((f) => ({ id: f, sid: '36', name: `Tesla (${f})`, series: 'Tesla' })));
  assert.equal(rowsOf(s.products.map((p) => item(p))).length, 2);
  assert.equal(isSized(s.products), false);
  assert.equal(isSized(state([size('m', 'M'), size('l', 'L')]).products), true);
});

test('added by hand: sizes and products of their own, not the flavors of a product on the invoices', () => {
  const s = state([{ id: '36:x', sid: '36', name: 'Tesla' }, { id: 'm:1', sid: '36', name: 'Tesla (Mango)' }, { id: 'm:2', sid: '36', name: 'פנס' }, size('m:3', '3XL')]);
  assert.deepEqual(byHand(s, '36', new Set(['36:x'])).map((p) => p.id), ['m:2', 'm:3']);
  assert.equal(byHand(s, '36', new Set(['36:x']), true).length, 3);
});

test('what is missing and what is on its way', () => {
  const s = state([size('m', 'M'), size('l', 'L')], { reports: [{ id: 'r', pid: 'l', level: 'out' }], onWay: [{ pid: 'm', message: 'בדרך' }] });
  const m = markOf(s, rowsOf(s.products.map((p) => item(p)))[0]);
  assert.deepEqual(m.missing.map((x) => [x.p.id, x.out]), [['l', true]]);
  assert.deepEqual(m.onWay.map((x) => x.p.id), ['m']);
});

test('the sizes of a product in order, a line for each color', () => {
  const s = state([size('l', 'L'), size('s', 'S'), size('o', 'S', { attrs: { 'מידה': 'S', 'צבע': 'זית' } }), size('x', 'M', { hidden: true })]);
  const list = siblings(s, s.product('l'));
  assert.deepEqual(list.map((p) => p.id), ['s', 'o', 'l']);
  assert.deepEqual(sizeLines(s.attrTypes, list).map((x) => [x.title, x.chips.map((c) => c.label)]), [['שחור', ['S', 'L']], ['זית', ['S']]]);
  assert.equal(lineOf(s, s.product('l')).length, 3);
});

test('flavors are the lines and their strengths the buttons, also when there are more flavors', () => {
  const types = [{ name: 'טעם', values: ['בלו ראז לימונדה', 'דובדבן', 'מנגו'] }, { name: 'ניקוטין', values: ['12mg', '15mg'] }];
  const pouch = (f, n) => ({ id: f + n, name: f, attrs: { 'טעם': f, 'ניקוטין': n } });
  const list = [pouch('בלו ראז לימונדה', '12mg'), pouch('בלו ראז לימונדה', '15mg'), pouch('דובדבן', '12mg'), pouch('מנגו', '12mg')];
  assert.deepEqual(sizeLines(types, list).map((x) => [x.title, x.chips.map((c) => c.label)]), [['בלו ראז לימונדה', ['12mg', '15mg']], ['דובדבן', ['12mg']], ['מנגו', ['12mg']]]);
  const t = sizeTable(types, sizeLines(types, list));
  assert.deepEqual(t.columns, ['12mg', '15mg']);
  assert.deepEqual(t.rows.map((r) => [r.title, r.cells.map((p) => p?.id ?? null)]), [['בלו ראז לימונדה', ['בלו ראז לימונדה12mg', 'בלו ראז לימונדה15mg']], ['דובדבן', ['דובדבן12mg', null]], ['מנגו', ['מנגו12mg', null]]]);
  // One flavor only, or one of no strength: buttons.
  assert.equal(sizeTable(types, sizeLines(types, list.slice(0, 2))), null);
  assert.equal(sizeTable(types, sizeLines(types, [...list, { id: 'x', name: 'אחר', attrs: {} }])), null);
});

test('a price an employee wrote waits beside the product, also one linked into another', () => {
  const s = state([size('m', 'M', { price: 300, ask: { price: 349, by: 'נועה', at: 5, line: 'מעיל ANGEL' } }), size('l', 'L', { ask: null }), { id: 'x', sid: '36', name: 'כפפות', sameAs: 'm', ask: { price: 10, by: 'אורי', at: 6 } }]);
  assert.deepEqual(s.products.map((p) => p.ask), [{ price: 349, by: 'נועה', at: 5, line: 'מעיל ANGEL' }, null]);
  assert.equal(s.linked[0].ask.line, '');
});

test('a size added by hand is offered for the invoice\'s product that says it, and found by its line\'s names', () => {
  const s = state([size('36:m', 'M', { aliases: ['מעיל חורף'] }), size('m:l', 'L', { name: 'מעיל ANGEL (L)' }), size('m:3', '3XL', { name: 'מעיל ANGEL (3XL)' }), { id: 'm:f', sid: '36', name: 'פנס ראש נטען' }, size('m:o', 'L', { sid: '24' })]);
  const c = handMade(s, 36);
  assert.deepEqual(c.map((p) => p.id), ['m:l', 'm:3', 'm:f']);
  assert.deepEqual(similarByHand(s, 'GN ANGEL XXXL - 87088 שחור', c).map((p) => p.id), ['m:3']);
  assert.deepEqual(similarByHand(s, 'GN ANGEL XXXL - 87088 זית', c), []);
  assert.deepEqual(similarByHand(s, 'פנס ראש נטען USB', c).map((p) => p.id), ['m:f']);
  // The invoice's very barcode, whatever its name.
  const coded = { ...c[2], codes: ['7350115295857'] };
  assert.deepEqual(similarByHand(s, 'WHITE ALL Hit', [c[0], coded], 3, '7350115295857').map((p) => p.id), ['m:f']);
  assert.deepEqual(similarByHand(s, 'WHITE ALL Hit', [c[0], coded], 3, '12'), []);
  assert.deepEqual(c.filter((p) => foundByHand(s, p, 'חורף 3xl')).map((p) => p.id), ['m:3']);
});
