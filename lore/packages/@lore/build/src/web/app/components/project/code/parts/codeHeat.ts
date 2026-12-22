/**
 * How recent a line is, 0.1 to 1, on a logarithmic scale from an hour to
 * four months: a file edited this week and one edited last year must both
 * show which of their parts are the newer.
 */
export const codeHeat = (committedAt: number, nowMs: number): number => {
  const days = Math.max(nowMs / 1000 - committedAt, 0) / 86_400;
  const from = 0.04;
  const to = 120;
  const age = Math.log(Math.max(days, from) / from) / Math.log(to / from);
  return Math.min(1, Math.max(0.1, 1 - age));
};

/**
 * The age stripe's colour: the accent fading into the border.
 */
export const codeHeatColor = (committedAt: number, nowMs: number): string =>
  `color-mix(in oklab, var(--primary) ${Math.round(codeHeat(committedAt, nowMs) * 100)}%, var(--border))`;
