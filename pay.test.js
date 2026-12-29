// node --test web/pay.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAttendance } from './pay.js';

const head = ['Employee`s name', 'Employee`s code', 'Entry date', 'Entrance time', 'Exit date', 'Exit time', 'Total shift time'];
const day = 46357; // 2026-12-01

test('the attendance file reads the same with times as text and as parts of a day', () => {
  const text = parseAttendance([head, ['דנה', '7', null, null, null, null, '30:30'], [null, null, day, '08:30', day, '17:00', '8:30'], [null, null, day + 1, '09:00', null, null, null]]);
  const parts = parseAttendance([head, ['דנה', '7', null, null, null, null, 30.5 / 24], [null, null, day, 8.5 / 24, day, 17 / 24, 8.5 / 24], [null, null, day + 1, 9 / 24, null, null, null]]);
  assert.deepEqual(parts, text);
  assert.equal(text.month, '2026-12');
  assert.deepEqual(text.people, [{ name: 'דנה', code: '7', shifts: [{ date: '2026-12-01', from: '08:30', to: '17:00', hours: 8.5 }, { date: '2026-12-02', from: '09:00', to: null, hours: null }], hours: 30.5, missing: 1 }]);
});
