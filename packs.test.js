import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, costsAs, packsOf, unitsOf } from './logic.js';

// The invoice says "משקפי שמש", 10 at 120: a pack of 12 the line doesn't name (owner, 2027-01-01).
const row = (doc, date, quantity, unitPrice, description = 'משקפי שמש') => ({ groupId: 1, groupTitle: 'S', documentId: doc, invoiceDate: date, description, sku: '55512', quantity, unitPrice, lineTotal: null });
const build = (rows, pack) => buildCatalog(rows, [], pack ? new Map([[1, new Map([['sku:55512', pack]])]]) : new Map())[0].products[0];

test('a product the invoice does not call a pack is defined one', () => {
  const p = build([row(1, '2026-12-01', 20, 120)]);
  assert.equal(p.packNow, 1);
  assert.deepEqual(costsAs(p, 10), { unit: 12, pack: 120, units: 10 });
  const q = build([row(1, '2026-12-01', 20, 120)], 10);
  assert.equal(q.lastPrice, 12);
  assert.equal(q.totalQuantity, 200);
  assert.equal(q.purchases[0].amount, 2400);
  // Changed to another count, or back to a single unit.
  assert.deepEqual(costsAs(q, 12), { unit: 10, pack: 120, units: 12 });
  assert.deepEqual(costsAs(q, 1), { unit: 120, pack: 120, units: 1 });
});

test('a line priced by the unit stays so', () => {
  const p = build([row(1, '2026-12-01', 2, 120), row(2, '2026-12-10', 20, 12.5)], 10);
  assert.deepEqual(p.purchases.map((b) => b.unitPrice), [12, 12.5]);
  assert.deepEqual(p.purchases.map((b) => b.quantity), [20, 20]);
  assert.equal(costsAs(p, 10).pack, 125);
});

test('a supplier that prices a pack by the unit', () => {
  // One box of 25, written as 25 units at 0.4 (owner, 2027-01-01).
  const rows = [row(1, '2026-12-20', 25, 0.4)];
  const opened = build(rows, { units: 25, byUnit: true }), whole = build(rows, { units: 25, byUnit: true, whole: true });
  assert.deepEqual([opened.lastPrice, opened.packNow, opened.totalQuantity], [0.4, 25, 25]);
  assert.deepEqual([whole.lastPrice, whole.packNow, whole.packUnits, whole.totalQuantity], [10, 1, 25, 1]);
  for (const p of [opened, whole]) assert.deepEqual([packsOf(p.purchases[0]), unitsOf(p.purchases[0])], [1, 25]);
  // From any choice to any other, as chosen from the start.
  const all = [1, 25, { units: 25, byUnit: true }, { units: 25, byUnit: true, whole: true }, { units: 25, whole: true }];
  const costs = [{ unit: 0.4, pack: 0.4, units: 1 }, { unit: 0.016, pack: 0.4, units: 25 }, { unit: 0.4, pack: 10, units: 25 }, { unit: 0.4, pack: 10, units: 25 }, { unit: 0.016, pack: 0.4, units: 25 }];
  for (const a of all) assert.deepEqual(all.map((b) => costsAs(build(rows, a), b)), costs);
});

test('a box sold whole whose name gives the count: what one of it costs', () => {
  const p = buildCatalog([row(1, '2026-12-20', 1, 10, 'סיגר מארז 25 יחידות')], [], new Map([[1, new Map([['sku:55512', { units: 25, whole: true }]])]]))[0].products[0];
  assert.equal(p.lastPrice, 10);
  assert.deepEqual(costsAs(p, p.packRule), { unit: 0.4, pack: 10, units: 25 });
});

// The same cases as on the phone (ProductCatalogTest).
const line = (doc, invoiceDate, sku, description = 'WHITE ALL Hit') => ({ groupId: 1, groupTitle: 'S', documentId: doc, invoiceDate, description, sku, quantity: 10, unitPrice: 12, lineTotal: null });
const bought = (rows) => Object.fromEntries(buildCatalog(rows, [])[0].products.map((p) => [p.key.slice(4), [p.formerKeys.map((k) => k.slice(4)), p.purchases.length]]));

test('flavors of one printed name stay apart by their barcodes', () => {
  assert.deepEqual(bought([line(1, '2026-02-11', '7350115295857'), line(2, '2026-05-13', '7350115295895'), line(2, '2026-05-13', '7350115295970'),
    line(2, '2026-05-13', '7350115295819'), line(3, '2026-06-24', '7350115295932'), line(4, '2026-08-19', '7350115295932')]),
  { 7350115295857: [[], 1], 7350115295895: [[], 1], 7350115295970: [[], 1], 7350115295819: [[], 1], 7350115295932: [[], 2] });
});

test('a misread barcode joins the one it was meant to be, an old number its new one', () => {
  assert.deepEqual(bought([line(1, '2026-02-25', '5907371223489'), line(2, '2026-11-25', '5907371223449')]), { 5907371223449: [['5907371223489'], 2] });
  assert.deepEqual(bought([line(1, '2026-02-25', '5907371223489'), line(2, '2026-05-25', '7350115295932'), line(3, '2026-11-25', '5907371223449')]),
    { 5907371223449: [['5907371223489'], 2], 7350115295932: [[], 1] });
  assert.deepEqual(bought([line(1, '2025-10-01', '12744'), line(2, '2026-06-04', '6932467663013')]), { 6932467663013: [['12744'], 2] });
  assert.equal(Object.keys(bought([line(1, '2026-01-01', '036000291452'), line(2, '2026-02-01', '0036000291452')])).length, 1);
});
