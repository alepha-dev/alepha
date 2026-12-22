/**
 * One line of a code glyph: the 16 px grid's stroke, in the glyph's colour.
 */
export const stroke = (d: string, w = 1.25) => (
  <path
    d={d}
    fill="none"
    stroke="currentColor"
    strokeWidth={w}
    strokeLinecap="round"
    strokeLinejoin="round"
  />
);
