// Products of the list that a name being typed may already be (owner, 2027-01-01), for an employee adding a
// new product: with a typing mistake, in Hebrew letters instead of English ones ("ווזול", Vozol), joined or
// apart ("x lim", Xlim), in another order, or by another name it is known by.

const FINAL = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
const norm = (t) => String(t ?? '').toLowerCase().replace(/[֑-ׇ]/g, '').replace(/['׳’`]/g, '').replace(/[ךםןףץ]/g, (c) => FINAL[c])
  // A number and its unit are two words: "60k" and "60 k" alike.
  .replace(/(\d)(?=[a-zא-ת])|([a-zא-ת])(?=\d)/g, '$1$2 ').replace(/[^\p{L}\p{N}.]+/gu, ' ').replace(/\.(?!\d)|(?<!\d)\./g, ' ').replace(/\s+/g, ' ').trim();
const wordsOf = (t) => norm(t).split(' ').filter(Boolean);

const HEB = { 'ב': 'b', 'ג': 'g', 'ד': 'd', 'ז': 'z', 'ח': 'h', 'ט': 't', 'כ': 'k', 'ל': 'l', 'מ': 'm', 'נ': 'n', 'ס': 's', 'פ': 'p', 'צ': 'c', 'ק': 'k', 'ר': 'r', 'ש': 's', 'ת': 't' };
const LAT = { b: 'b', v: 'b', w: 'b', c: 'k', d: 'd', f: 'p', g: 'g', j: 'g', k: 'k', l: 'l', m: 'm', n: 'n', p: 'p', q: 'k', r: 'r', s: 's', t: 't', x: 'ks', z: 'z' };
/** How a word sounds, by its consonants, the same from Hebrew and from English: "ווזול" and "vozol" are "bzl". */
export function sound(word) {
  const w = norm(word).replace(/ /g, '');
  let out;
  if (/[א-ת]/.test(w)) out = [...w.replace(/^ו+|וו/g, 'ב')].map((c) => HEB[c] ?? '').join('');
  else out = [...w.replace(/sch|sh/g, 's').replace(/tch|ch/g, '1').replace(/ph/g, 'f').replace(/th/g, 't').replace(/ck/g, 'k').replace(/c(?=[eiy])/g, 's')].map((c) => (c === '1' ? 'c' : LAT[c] ?? '')).join('');
  return out.replace(/(.)\1+/g, '$1');
}

/** How many letters apart, up to [max] (then max + 1); two letters swapped are one. */
function apart(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = [], row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    if (Math.min(...next) > max) return max + 1;
    before = row; row = next;
  }
  return row[b.length];
}

const isNumber = (w) => /^\d/.test(w);
/** From 0 to 1, how much two words are the same one; [sa], [sb]: their sounds. */
function alike(a, b, sa, sb) {
  if (a === b) return 1;
  if (isNumber(a) || isNumber(b)) return 0;
  const short = Math.min(a.length, b.length);
  // Still being typed, or a plural ("פוד", "פודים").
  if (short >= 3 && (a.startsWith(b) || b.startsWith(a))) return 0.9 - 0.03 * Math.min(5, Math.abs(a.length - b.length));
  if (short >= 3) {
    const max = short >= 7 ? 2 : short >= 4 ? 1 : 0, d = max ? apart(a, b, max) : 1;
    if (d <= max) return 0.9 - 0.1 * d;
  }
  if (sa && sa === sb) return sa.length >= 3 ? 0.8 : sa.length === 2 && short >= 3 ? 0.6 : 0;
  // A longer word with one sound off, in the other alphabet ("אלפבר", "elfbar").
  if (/[א-ת]/.test(a) !== /[א-ת]/.test(b) && Math.min(sa.length, sb.length) >= 4 && apart(sa, sb, 1) <= 1) return 0.6;
  return 0;
}

/** The index of [products] to look in: [namesOf](product) → its names, the one shown first. Made once a list. */
export function indexOf(products, namesOf) {
  const vocab = new Map(), rows = [];
  const put = (w) => { let v = vocab.get(w); if (!v) vocab.set(w, v = { w, s: sound(w), n: 0 }); return v; };
  for (const p of products) {
    const names = namesOf(p).filter(Boolean);
    const words = new Set(names.flatMap(wordsOf));
    // Words written apart are also looked for as one ("elf bar", "elfbar").
    for (const n of names) { const ws = wordsOf(n); for (let i = 0; i + 1 < ws.length; i++) if (!isNumber(ws[i]) && !isNumber(ws[i + 1])) words.add(ws[i] + ws[i + 1]); }
    const all = [...words].map(put);
    for (const v of all) v.n++;
    rows.push({ p, all, shown: wordsOf(names[0]).map(put) });
  }
  return { vocab: [...vocab.values()], rows, size: products.length };
}

const ENOUGH = 0.55;
/** At this much it is most likely the very same product. */
export const SURE = 0.88;
/**
 * The products most like [name], the closest first: [{p, score}], [limit] at most and two at most of one
 * [kin](product) (a series' flavors or sizes), so they don't hide the others.
 */
export function similar(index, name, { limit = 5, kin = () => null } = {}) {
  const ws = wordsOf(name);
  if (ws.join('').length < 3) return [];
  // The words as typed, and each two of them as one, which stands for both.
  const asked = ws.map((w, i) => ({ w, at: [i] }));
  for (let i = 0; i + 1 < ws.length; i++) if (!isNumber(ws[i]) && !isNumber(ws[i + 1])) asked.push({ w: ws[i] + ws[i + 1], at: [i, i + 1] });
  const hits = new Map(); // a word of the list → what it is alike of those typed
  const best = ws.map(() => 0), df = ws.map(() => 0);
  for (const v of index.vocab) for (const a of asked) {
    a.s ??= sound(a.w);
    const k = alike(a.w, v.w, a.s, v.s);
    if (!k) continue;
    if (!hits.has(v)) hits.set(v, []);
    hits.get(v).push([a.at, k]);
    for (const i of a.at) { best[i] = Math.max(best[i], k); df[i] += v.n; }
  }
  // A word of many products ("חולצה") says less than a word of a few. One nobody has says something too: it is new.
  const weight = ws.map((w, i) => (isNumber(w) ? 0.5 : 1) * (w.length < 2 ? 0.3 : 1) * (best[i] ? Math.log(2 + index.size / Math.min(index.size, df[i])) : Math.log(2 + index.size / 20)));
  const total = weight.reduce((a, b) => a + b, 0);
  const found = [];
  for (const { p, all, shown } of index.rows) {
    const got = ws.map(() => 0);
    for (const v of all) for (const [at, k] of hits.get(v) ?? []) for (const i of at) got[i] = Math.max(got[i], k);
    const typed = got.reduce((t, k, i) => t + k * weight[i], 0) / total;
    if (typed < 0.45) continue;
    // How much of the product's own name was typed: the exact name comes before a longer one.
    const own = shown.length ? shown.reduce((t, v) => t + Math.max(0, ...(hits.get(v) ?? []).map(([, k]) => k)), 0) / shown.length : 0;
    const score = 0.8 * typed + 0.2 * own;
    if (score >= ENOUGH) found.push({ p, score });
  }
  found.sort((a, b) => b.score - a.score || (b.p.count ?? 0) - (a.p.count ?? 0));
  const of = new Map(), out = [];
  for (const x of found) {
    const k = kin(x.p);
    if (k) { if ((of.get(k) ?? 0) >= 2) continue; of.set(k, (of.get(k) ?? 0) + 1); }
    out.push(x);
    if (out.length === limit) break;
  }
  return out;
}
