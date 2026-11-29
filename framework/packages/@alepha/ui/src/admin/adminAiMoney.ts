/**
 * An estimated spend in `currency`, or "-" when there is none.
 *
 * The code comes from an admin form: one `Intl` does not know falls back to
 * the number and the code side by side rather than throwing out of a render.
 */
export const formatAiMoney = (
  l: (value: number, options: { number: Intl.NumberFormatOptions }) => string,
  value: number | undefined,
  currency: string,
): string => {
  if (value === undefined) {
    return "-";
  }
  try {
    return l(value, { number: { style: "currency", currency } });
  } catch {
    return `${l(value, { number: { maximumFractionDigits: 2 } })} ${currency}`;
  }
};
