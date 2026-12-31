// Local testing only (?dev): made-up mornings and sales, by the server's own rules (cloud/stock/openings.js,
// sales.js). Nothing here reaches Nayax, and the pages load it only on this computer.
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const LATE = [20, -9, 23, 81, 6, 33, 51, -3, 12, 0, 20, 22, 41, -1, 23, 15, -18, 18, 48, 30, 14, -10, 3, 141];
let rec = JSON.parse(localStorage.getItem('dev-openings') ?? 'null');

/** [people]: [{key, name}], the employees; [op]: openings, openingWho, sales or daySales. */
export async function devNayax(me, op, body, staff) {
  // The admin site's list may not have come yet.
  const people = staff.length ? staff : [['noa', 'נועה'], ['uri', 'אורי'], ['tal', 'טל']].map(([k, name]) => ({ key: `dev-key-${k}`, name }));
  if (op === 'sales') {
    const { RANGES, summary } = await import('../cloud/stock/sales.js');
    const days = {}, now = Date.now(), usual = [6600, 2400, 2000, 2250, 2800, 1800, 0], part = [0, 0, 0, 0, 0, 0, 1, 4, 9, 11, 9, 7, 7, 7, 8, 8, 8, 7, 6, 5, 2, 1];
    for (let i = 0; i < 365; i++) {
      const d = iso(now - i * 864e5), w = new Date(d + 'T12:00:00Z').getUTCDay();
      if (usual[w]) days[d] = Object.fromEntries(part.map((p, h) => [h, [p, Math.round(usual[w] * p / 100 * (0.8 + (i * 7 % 5) / 10))]]).filter(([, [n]]) => n));
    }
    return { at: now, ranges: Object.fromEntries(Object.entries(RANGES).map(([k, n]) => [k, summary(days, iso(now - n * 864e5), iso(now - 864e5))])) };
  }
  if (op === 'daySales') {
    const { linesOf } = await import('../cloud/stock/daysales.js');
    const amounts = [30, 45, 120, 18, 60, 48, 48, 75, 210, 25, 32.5, 90, 15, 50], charges = [];
    const lines = amounts.map((a, i) => {
      const x = { transactionId: i, transactionNumber: 1000 + i, documentDate: `${body.date}T${String(8 + (i >> 1)).padStart(2, '0')}:${String(i * 17 % 60).padStart(2, '0')}:00`, amount: i === 6 ? -a : a, transactionTypeId: i === 6 ? 6 : 2, isFullReturned: i === 5 };
      if (i % 3) charges.push({ transactionNumber: x.transactionNumber, amount: x.amount, transactionDate: x.documentDate });
      return x;
    });
    const list = linesOf(lines, body.date, charges, 30 + 18 - 48 + 25 + 15);
    return { date: body.date, at: Date.now(), count: list.filter((x) => !x.back).length, total: list.reduce((t, x) => t + x.amount, 0), list };
  }
  const O = await import('../cloud/stock/openings.js');
  if (!rec) {
    rec = { at: Date.now(), days: {}, who: {} };
    for (let i = 1; i < 62; i++) {
      const d = iso(Date.now() - i * 864e5), m = 480 + LATE[i % LATE.length];
      rec.days[d] = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      if (i % 6) rec.who[d] = people[i * 5 % 7 % people.length].key;
    }
  }
  const store = O.memoryOpenings(rec, { people: [...people, { key: 'owner', name: 'בעלים' }] }, (r) => { rec = r; localStorage.setItem('dev-openings', JSON.stringify(r)); });
  return structuredClone(await O.openingOps(async () => ({ off: true }), store)[op](me, body));
}
