/**
 * An SVG path through the points that have a value, broken where one has
 * none. A point alone between two holes becomes a dot, through the round cap
 * of a segment of no length.
 */
export const analyticsPath = (
  values: (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number,
): string => {
  let path = "";
  let drawing = false;
  for (const [index, value] of values.entries()) {
    if (value === null) {
      drawing = false;
      continue;
    }
    const point = `${round(x(index))} ${round(y(value))}`;
    if (!drawing) path += `M${point}`;
    if (drawing || (values[index + 1] ?? null) === null) path += `L${point}`;
    drawing = true;
  }
  return path;
};

const round = (value: number): number => Math.round(value * 100) / 100;
