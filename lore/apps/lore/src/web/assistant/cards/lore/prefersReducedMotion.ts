/**
 * Whether the reader asked for less motion. False where nothing can tell (a
 * server render, a test).
 */
export const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false);
