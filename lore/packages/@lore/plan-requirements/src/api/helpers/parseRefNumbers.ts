/**
 * The numbers a refs query names (`"3,12,12,x"` reads `[3, 12]`): anything
 * that is not a positive integer is dropped rather than refused, like every
 * list filter, and at most {@link MAX_REF_NUMBERS} are kept. `undefined` when
 * the query names none, which asks for every row.
 */
export const parseRefNumbers = (
  csv: string | undefined,
): number[] | undefined => {
  if (csv === undefined || csv.trim() === "") return undefined;
  return [
    ...new Set(
      csv
        .split(",")
        .map((entry) => Number(entry.trim()))
        .filter((n) => Number.isSafeInteger(n) && n > 0),
    ),
  ].slice(0, MAX_REF_NUMBERS);
};

/**
 * How many numbers one refs call reads: no hand-written body names more,
 * and the cap keeps a crafted query from turning into a huge `IN`.
 */
export const MAX_REF_NUMBERS = 500;

/**
 * The response of every refs action: what a `[[#U3]]` link and the `[[`
 * picker need, two columns and nothing else.
 */
export interface RefRow {
  number: number;
  title: string;
}
