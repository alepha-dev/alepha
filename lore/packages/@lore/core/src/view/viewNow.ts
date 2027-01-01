/**
 * The time, for a view: every view reads it here.
 */
export const viewNow = (): number =>
  // alepha-allow no-date-now: a view runs in the host's frame, with no container and so no DateTimeProvider
  Date.now();
