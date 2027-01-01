// node --test web/similar.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexOf, similar, sound, SURE } from './similar.js';

const names = ['OXVA Xlim Go Pod Kit (Black)', 'OXVA Xlim Pro 2 (Blue)', 'OXVA Nexlim', 'Vozol Gear 10000', 'Elf Bar 600 Watermelon', 'Tesla Bar 80K Mango Ice', 'Tesla Bar 80K Grape',
  'Vaporesso Xros 4', 'חולצה טקטית שחורה', 'חולצה דרייפיט זית', 'חולצת ציצית', 'כפפות טקטיות', 'ביסלי גריל 70 גרם', 'במבה 80 גרם', 'קולה זירו 330 מ"ל', 'סנוס מנטה חזק', 'נוזל מנגו קרח 30ml', 'Sweet 60K תפוח אפרסק', 'Sweet 100K תפוח אפרסק', 'כומתה גולני', 'מצית גז', 'Zippo Lighter', 'פנס ראש', 'רצועה לנשק', 'פטל 1.5 ליטר'];
const list = names.map((name, id) => ({ id, name, aliases: name === 'Zippo Lighter' ? ['מצית זיפו'] : [] }));
const index = indexOf(list, (p) => [p.name, ...p.aliases]);
const first = (q) => similar(index, q)[0]?.p.name;

test('the same sound from both alphabets', () => {
  for (const [a, b] of [['ווזול', 'Vozol'], ['אוקסווה', 'Oxva'], ['אקסלים', 'Xlim'], ['ופורסו', 'Vaporesso'], ['טסלה', 'Tesla'], ['סוויט', 'Sweet'], ['אלף', 'Elf']]) assert.equal(sound(a), sound(b), a);
});

test('a variation of a name finds the product', () => {
  for (const [q, name] of [['vozol', names[3]], ['ווזול גיר', names[3]], ['vozzol gaer', names[3]], ['elfbar', names[4]], ['אלף בר', names[4]], ['x lim go', names[0]], ['אקסלים גו', names[0]],
    ['טסלה בר מנגו', names[5]], ['ביסלי גריל', names[12]], ['ביסלי', names[12]], ['גריל ביסלי 70 גר', names[12]], ['כפפה טקטית', names[9 + 2]], ['זיפו', names[21]], ['קולה זרו', names[14]], ['vaporeso xros', names[7]]]) assert.equal(first(q), name, q);
});

test('the very same name is sure; another product is not', () => {
  assert.ok(similar(index, 'vozol gear 10000')[0].score >= SURE);
  assert.ok(similar(index, 'Tesla Bar 80K Kiwi')[0].score < SURE);
});

test('something new finds nothing', () => {
  for (const q of ['מטען USB-C לרכב', 'גפרורים', 'מגבונים לחים', 'RedBull', 'ab', '']) assert.deepEqual(similar(index, q).map((x) => x.p.name), [], q);
});

test('a series does not hide the others', () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ id: i, name: `Tesla Bar טעם ${i}`, series: 'Tesla Bar' })).concat([{ id: 99, name: 'Tesla Kit', series: 'Tesla Kit' }]);
  const got = similar(indexOf(many, (p) => [p.name]), 'tesla', { kin: (p) => p.series });
  assert.equal(got.length, 3);
});
