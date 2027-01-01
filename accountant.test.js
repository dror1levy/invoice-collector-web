// node --test web/accountant.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastMonth, receiptLine, withReceipt, withoutReceipt } from './accountant.js';

const words = 'היי ליאור, חודש דיווח 11-12/2026:\n• מצורף סיכום שכר\n• קישור לתיקייה:';
const one = '• מצורפת אסמכתא להעברה הבנקאית על שירותיך עבור חודש 12/2026';

test('the last month that is over, and the first one while it runs', () => {
  const all = ['2026-11', '2026-12'];
  assert.equal(lastMonth(all, '2027-01'), '2026-12');
  assert.equal(lastMonth(all, '2027-03'), '2026-12');
  assert.equal(lastMonth(all, '2026-12'), '2026-11');
  assert.equal(lastMonth(all, '2026-11'), '2026-11');
  assert.equal(lastMonth(all, '2026-10'), null);
});

test('no proof, no words about it', () => {
  assert.equal(receiptLine([]), null);
  assert.equal(withReceipt(words, []), words);
});

test('the line goes before the one that leads to the link, and comes off again', () => {
  const t = withReceipt(words, ['2026-12']);
  assert.deepEqual(t.split('\n'), ['היי ליאור, חודש דיווח 11-12/2026:', '• מצורף סיכום שכר', one, '• קישור לתיקייה:']);
  assert.equal(withoutReceipt(t), words);
  assert.equal(withReceipt(t, ['2026-12']), t);
});

test('two months in one line', () => {
  const t = withReceipt(withReceipt(words, ['2026-12']), ['2026-11', '2026-12']);
  assert.equal(t.split('\n')[2], '• מצורפות אסמכתאות להעברות הבנקאיות על שירותיך עבור חודשים 11/2026 ו-12/2026');
  assert.equal(t.split('\n').length, 4);
});

test('a reworded line is not kept for the next report; words of one line, or none, still take it', () => {
  assert.equal(withoutReceipt(words + '\nשלחתי אסמכתה'), words);
  assert.equal(withReceipt('שכר - חודש 12', ['2026-12']), 'שכר - חודש 12\n' + one);
  assert.equal(withReceipt('', ['2026-12']), one);
  assert.equal(withReceipt(one, ['2026-12']), one);
  assert.equal(withoutReceipt('הנה האסמכתא'), 'הנה האסמכתא');
});
