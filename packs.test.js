import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, costsAs } from './logic.js';

// The invoice says "משקפי שמש", 10 at 120: a pack of 12 the line doesn't name (owner, 2027-01-01).
const row = (doc, date, quantity, unitPrice, description = 'משקפי שמש') => ({ groupId: 1, groupTitle: 'S', documentId: doc, invoiceDate: date, description, sku: '55512', quantity, unitPrice, lineTotal: null });
const build = (rows, pack) => buildCatalog(rows, [], pack ? new Map([[1, new Map([['sku:55512', pack]])]]) : new Map())[0].products[0];

test('a product the invoice does not call a pack is defined one', () => {
  const p = build([row(1, '2026-12-01', 20, 120)]);
  assert.equal(p.packNow, 1);
  assert.deepEqual(costsAs(p, 10), { unit: 12, pack: 120 });
  const q = build([row(1, '2026-12-01', 20, 120)], 10);
  assert.equal(q.lastPrice, 12);
  assert.equal(q.totalQuantity, 200);
  assert.equal(q.purchases[0].amount, 2400);
  // Changed to another count, or back to a single unit.
  assert.deepEqual(costsAs(q, 12), { unit: 10, pack: 120 });
  assert.deepEqual(costsAs(q, 1), { unit: 120, pack: 120 });
});

test('a line priced by the unit stays so', () => {
  const p = build([row(1, '2026-12-01', 2, 120), row(2, '2026-12-10', 20, 12.5)], 10);
  assert.deepEqual(p.purchases.map((b) => b.unitPrice), [12, 12.5]);
  assert.deepEqual(p.purchases.map((b) => b.quantity), [20, 20]);
  assert.equal(costsAs(p, 10).pack, 125);
});
