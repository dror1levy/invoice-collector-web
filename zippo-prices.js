// TEMPORARY (owner, 2027-01-02): what each Zippo lighter sells for in Israeli shops, to price them fast.
// Removed, with every use of it, once the owner has priced them all.
import { zippoLighter } from './marks.js?v=220';

/** By the maker's model, in the product's details ("דגם: 47141"): the lowest and highest price found, 2027-01-02. */
const FOUND = {
  24011: [172, 209], 380049: [152, 195], 49024: [240, 245], 330055: [169, 215], 340004: [144, 165], 47104: [166, 195],
  330033: [140, 149], '250JD': [254, 295], 46694: [154, 179], 28496: [199, 209], 46249: [179, 195], 47144: [157, 185],
  29818: [254, 315], 46826: [152, 175], 330047: [205, 220], 47149: [123, 145],
};
/** Found in one shop only, the importer's. */
const ONE = { 47187: 165, 47141: 199, 46842: 169, 46588: 169, 47207: 155, 47191: 175, 47190: 155, 46957: 145, 47103: 195, 46480: 129 };
// Where several shops sell a model, the cheapest is about 15% under the importer and the dearest about 5% over it.
const LOW = 0.85, HIGH = 1.05;
/** The importer's price is about 1.95 times what the shop pays before VAT: for the models found nowhere. */
const OVER_COST = 1.95;

/** { low, high, about }: [about] says in words what an estimate is of; null for another product or nothing to go by. */
export function zippoRange(p, costBeforeVat) {
  if (!zippoLighter(p)) return null;
  const model = /דגם: *(\d+(?:JD)?)/.exec(p.spec ?? '')?.[1];
  if (FOUND[model]) return { low: FOUND[model][0], high: FOUND[model][1], about: null };
  const one = ONE[model] ?? (costBeforeVat > 0 ? costBeforeVat * OVER_COST : null);
  if (one == null) return null;
  return { low: Math.round(one * LOW), high: Math.round(one * HIGH), about: ONE[model] ? `הערכה, נמצא רק אצל היבואן ב־₪${one}` : 'הערכה לפי מחיר הקנייה, לא נמצא בחנויות' };
}
