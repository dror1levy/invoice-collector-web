// What a product carries wherever it is sold (owner, 2027-01-02): a Zippo lighter is made in the USA and
// has the maker's lifetime guarantee. Told by its name, so a new one has it with nothing to fill in.
// Both sites draw it from here; the app's twin is core/Marks.kt.

const LIGHTER = ['מצית', 'מצת', 'lighter'];
/** Zippo's other products: the guarantee is of the lighter, not of its fuel, flints or stand. */
const NOT_LIGHTER = ['דלק', 'נוזל', 'בנזין', 'אבנים', 'אבני', 'צור', 'פתיל', 'פתילים', 'גז', 'סטנד', 'נרתיק',
  'fuel', 'fluid', 'flint', 'flints', 'wick', 'wicks', 'butane', 'insert', 'stand', 'pouch'];

/** Whether it is a Zippo windproof lighter: by its name, or by its place among the lighters. */
export function zippoLighter(p) {
  const words = [p?.name, p?.nick, p?.series].join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u);
  if (!words.includes('זיפו') && !words.includes('zippo')) return false;
  // "מצית זיפו עם נרתיק" is a lighter; "נרתיק למצית זיפו" is not.
  const named = words.find((w) => LIGHTER.includes(w) || NOT_LIGHTER.includes(w));
  return named ? LIGHTER.includes(named) : p.sub === 'מצתים';
}

export const USA = 'Made in USA';
export const LIFETIME = 'אחריות לכל החיים';
/** As the importer words it (zippo.co.il/service/warranty-usage, read 2027-01-02). */
export const LIFETIME_NOT = 'האחריות של זיפו היא על פעולת המצית. היא לא מכסה תבליט מודבק שנשבר או הדפס שנמחק.';

const star = (x, y, r) => 'M' + Array.from({ length: 10 }, (_, i) => {
  const a = -Math.PI / 2 + i * Math.PI / 5, d = i % 2 ? r * 0.382 : r;
  return `${(x + d * Math.cos(a)).toFixed(1)} ${(y + d * Math.sin(a)).toFixed(1)}`;
}).join('L') + 'z';

/** The flag's shapes, 247 × 130. [small]: fewer, wider stripes and dots for stars, clear at a row's size. */
export function flagPaths(small = false) {
  const n = small ? 7 : 13, tall = 130 / n, blue = tall * (small ? 4 : 7);
  const red = Array.from({ length: (n + 1) / 2 }, (_, i) => `M0 ${(2 * i * tall).toFixed(1)}h247v${tall.toFixed(1)}H0z`).join('');
  let stars = '';
  if (small) for (const [x, y] of [[22, 20], [60, 20], [41, 37], [22, 54], [60, 54], [79, 37]]) stars += `M${x} ${y - 6}l6 6l-6 6l-6 -6z`;
  else for (let row = 0; row < 9; row++) for (let i = 0; i < (row % 2 ? 5 : 6); i++) stars += star(8.23 * (1 + 2 * i + (row % 2)), 7 * (row + 1), 4);
  return [['#B22234', red], ['#3C3B6E', `M0 0h${small ? 101 : 98.8}v${blue.toFixed(1)}H0z`], ['#FFFFFF', stars]];
}
export const SHIELD = 'M12 1.5 3.5 4.7v6.1c0 5.4 3.6 9.9 8.5 11.7 4.9-1.8 8.5-6.3 8.5-11.7V4.7z';
/** Infinity, inside the shield. */
export const FOREVER = 'M12 11.6c-1.1-1.5-2-2.3-3.2-2.3a2.3 2.3 0 0 0 0 4.6c1.2 0 2.1-.8 3.2-2.3 1.1-1.5 2-2.3 3.2-2.3a2.3 2.3 0 0 1 0 4.6c-1.2 0-2.1-.8-3.2-2.3z';

const flag = (small) => `<svg class="mk-flag" viewBox="0 0 247 130" aria-hidden="true"><path fill="#fff" d="M0 0h247v130H0z"/>${flagPaths(small).map(([c, d]) => `<path fill="${c}" d="${d}"/>`).join('')}</svg>`;
const shield = `<svg class="mk-shield" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${SHIELD}"/><path fill="none" stroke="var(--surface)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="${FOREVER}"/></svg>`;

function made(tag, cls, html) {
  const el = document.createElement(tag);
  el.className = cls; el.innerHTML = html;
  return el;
}

/** Beside its name in a list: the flag and the shield; nothing for another product. */
export function rowMarks(p) {
  if (!zippoLighter(p)) return null;
  const el = made('span', 'mk-row', flag(true) + shield);
  el.setAttribute('role', 'img'); el.setAttribute('aria-label', `${USA}, ${LIFETIME}`); el.title = `${USA} · ${LIFETIME}`;
  return el;
}

/** On its card, under the picture: both in words, and what the guarantee leaves out. */
export function cardMarks(p) {
  if (!zippoLighter(p)) return null;
  return made('div', 'mk-card', `<div class="mk-two">
    <div class="mk">${flag(false)}<div><b dir="ltr">${USA}</b><span>מיוצר בארה״ב</span></div></div>
    <div class="mk">${shield}<div><b>${LIFETIME}</b><span>עובד, או מתוקן בחינם</span></div></div></div>
    <p>${LIFETIME_NOT}</p>`);
}
