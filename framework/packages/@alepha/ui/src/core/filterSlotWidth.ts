/**
 * What a slot holds beside its text: the icon, the clear cross and the
 * padding, and the button of a filter that can be removed.
 */
const CHROME_REM = 5.5;

/**
 * The room one character needs, in ems, for any sans-serif: rounded up, since
 * a slot a little wide shows a text whole and one a little narrow cuts it.
 */
const emOf = (char: string): number => {
  if (/[\s.,:;'’!|()ijltfr]/.test(char)) return 0.4;
  if (/[mwMW@%]/.test(char)) return 0.95;
  // CJK, Hangul, full-width forms and emoji fill a whole em.
  if ((char.codePointAt(0) ?? 0) >= 0x1100) return 1;
  if (/\p{Lu}/u.test(char)) return 0.75;
  return 0.6;
};

/**
 * The width a filter slot needs to show `text` whole, in rem.
 *
 * Counted from the characters and never measured from the font: an input's
 * own `size` attribute follows the font's metrics, so the slot grew when the
 * web font replaced the fallback one, and the filters after it moved, wrapped
 * and pushed the whole table down (#Q6192). The input's text is 1rem at most.
 */
export const filterSlotWidth = (text: string): number => {
  const ems = Array.from(text).reduce((sum, char) => sum + emOf(char), 0);
  return Math.round((CHROME_REM + ems) * 100) / 100;
};
