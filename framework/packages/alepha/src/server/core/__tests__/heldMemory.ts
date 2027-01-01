/**
 * The memory something still holds. Bun collects when it likes, and until then
 * `heapUsed` counts every chunk already let go of, so it collects first.
 *
 * Slow: call it once per megabyte read, not once per chunk.
 */
export const heldMemory = (): number => {
  (globalThis as { Bun?: { gc(sync: boolean): void } }).Bun?.gc(true);
  return process.memoryUsage().heapUsed;
};
