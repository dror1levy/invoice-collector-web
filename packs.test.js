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
