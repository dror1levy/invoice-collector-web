// node --test web/marks.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flagPaths, zippoLighter } from './marks.js';

test('a Zippo lighter, by its name or its place', () => {
  for (const p of [{ name: 'מצית זיפו שלדים מחובקים' }, { name: 'Zippo Lighter' }, { name: '28378', nick: 'מצית זיפו כתר' }, { name: 'זיפו אלגנטי דמוי עץ', sub: 'מצתים' },
    { name: 'מצית זיפו עם נרתיק' }, { name: 'מצית ZIPPO-207' }]) assert.equal(zippoLighter(p), true, p.name);
});

test('not its fuel, flints or stand, nor another lighter', () => {
  for (const p of [{ name: 'דלק זיפו 125 מ"ל', sub: 'מצתים' }, { name: 'אבנים למצית זיפו', sub: 'מצתים' }, { name: 'סטנד תצוגה זיפו', sub: 'מצתים' }, { name: 'נרתיק למצית זיפו', sub: 'מצתים' },
    { name: 'דלק מצית זיפו' }, { name: 'מצית קליפר', sub: 'מצתים' }, { name: 'זיפו כובע', sub: 'כובעים' }, { name: '' }, null]) assert.equal(zippoLighter(p), false, p?.name);
});

test('the flag has 13 stripes and 50 stars', () => {
  const [red, , stars] = flagPaths().map(([, d]) => d);
  assert.equal(red.match(/M/g).length, 7);
  assert.equal(stars.match(/M/g).length, 50);
});
