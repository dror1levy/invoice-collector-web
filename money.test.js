// node --test web/money.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFinal, missingDays } from './money.js';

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

test('a day read from the register is final once it was closed around its hour', () => {
  const at = (d, t) => +new Date(`${d}T${t}:00`), sun = '2027-01-03', thu = '2027-01-07', fri = '2027-01-08';
  for (const t of ['19:10', '20:00', '20:30', '22:00']) assert.equal(isFinal(sun, at(sun, t), at(sun, t) + 15 * 60e3), true);
  assert.equal(isFinal(sun, at(sun, '20:30'), at(sun, '20:00')), false);
  assert.equal(isFinal(sun, at(sun, '14:00'), at(sun, '21:00')), false);
  assert.equal(isFinal(sun, null, at(sun, '23:00')), false);
  assert.equal(isFinal(sun, null, at('2027-01-04', '08:00')), true);
  assert.equal(isFinal(thu, at(thu, '19:30'), at(thu, '23:00')), false);
  assert.equal(isFinal(fri, at(fri, '15:20'), at(fri, '16:00')), true);
  assert.equal(isFinal(sun, at(sun, '20:30'), undefined), false);
});
