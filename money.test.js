// node --test web/money.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingDays } from './money.js';

test('days without takings: not those the store was closed on', () => {
  // Monday 26.4.2027: Pesach on Thursday the 22nd, Saturdays the 17th and the 24th.
  const written = ['12', '13', '14', '15', '16', '18', '19', '20', '21', '23'].map((d) => `2027-04-${d}`);
  const book = { days: Object.fromEntries(written.map((d) => [d, { date: d, register: 100 }])) };
  assert.deepEqual(missingDays(book, '2027-04-26', ['2027-04-17', '2027-04-22', '2027-04-24']), ['2027-04-25']);
  // Someone was in Saturday's shifts: it is asked for.
  assert.deepEqual(missingDays(book, '2027-04-26', ['2027-04-17', '2027-04-22']), ['2027-04-25', '2027-04-24']);
  // Not known (no signal): the Saturdays aside, as before.
  assert.deepEqual(missingDays(book, '2027-04-26'), ['2027-04-25', '2027-04-22']);
});
