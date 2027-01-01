// The words to the accountant that name what is attached (owner, 2027-01-01): the proof of the month's
// bank transfer for his services. The same rules on the phone (core/AccountantWords.kt).

/** "2026-12" → "12/2026". */
export const monthShort = (ym) => `${ym.slice(5, 7)}/${ym.slice(0, 4)}`;

/**
 * The one month whose pay and proof of payment the accountant's screen shows and sends (owner, 2027-01-01):
 * the last of the report's months ([all], "2026-12") that is over at [now]; in the report's first month, that one.
 */
export const lastMonth = (all, now) => all.filter((ym) => ym < now).at(-1) ?? all.find((ym) => ym === now) ?? null;

/** The line that names the proofs of [months] ("2026-12"), or null when there are none. */
export function receiptLine(months) {
  if (!months.length) return null;
  const list = months.map(monthShort);
  return list.length === 1 ? `• מצורפת אסמכתא להעברה הבנקאית על שירותיך עבור חודש ${list[0]}`
    : `• מצורפות אסמכתאות להעברות הבנקאיות על שירותיך עבור חודשים ${list.slice(0, -1).join(', ')} ו-${list.at(-1)}`;
}

/** [text] without the line of the proofs, also when it was reworded; a first line that is not one of the list stays. */
export const withoutReceipt = (text) => text.split('\n').filter((l, i) => !l.includes('אסמכת') || (i === 0 && !l.startsWith('•'))).join('\n');

/** [text] naming the proofs of [months] and no others: before the last line when that one leads to the link, else at the end. */
export function withReceipt(text, months) {
  const line = receiptLine(months), lines = withoutReceipt(text).split('\n');
  if (!line) return lines.join('\n');
  if (!lines.some((l) => l.trim())) return line;
  const end = lines.findLastIndex((l) => l.trim());
  lines.splice(end > 0 && lines[end].trim().endsWith(':') ? end : end + 1, 0, line);
  return lines.join('\n');
}
