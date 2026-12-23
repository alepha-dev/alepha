export interface AnalyticsHole {
  /**
   * Index of the first and the last bucket, both included.
   */
  from: number;
  to: number;
}

/**
 * The runs of consecutive missing buckets.
 */
export const analyticsHoles = (
  buckets: string[],
  missing: string[],
): AnalyticsHole[] => {
  const holes: AnalyticsHole[] = [];
  const absent = new Set(missing);
  for (const [index, bucket] of buckets.entries()) {
    if (!absent.has(bucket)) continue;
    const last = holes.at(-1);
    if (last && last.to === index - 1) last.to = index;
    else holes.push({ from: index, to: index });
  }
  return holes;
};
