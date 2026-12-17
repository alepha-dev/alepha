import type { DurationLike } from "alepha/datetime";

export interface LiveRefreshOptions {
  /**
   * How long a cached entry stays fresh before a focus return revalidates it.
   *
   * @default [10, "seconds"]
   */
  staleTime?: DurationLike;
  /**
   * Polling interval while `live` is `true`. Skips ticks automatically while
   * the document is hidden.
   *
   * @default [15, "seconds"]
   */
  runEvery?: DurationLike;
}

export interface LiveRefreshConfig {
  staleTime: DurationLike;
  refetchOnFocus: boolean;
  runEvery: DurationLike | undefined;
}

/**
 * Default `useQuery` options for a detail view that keeps itself current:
 *
 * - **On tab return**: `refetchOnFocus: true`, bounded by `staleTime` (10 s by
 *   default) so rapid tab switches do not hammer the server.
 * - **Periodic polling only while live**: `runEvery` (15 s by default) is set
 *   only when `live` is `true` (e.g. an in-progress run or task) and `undefined`
 *   otherwise. `useAction` / `useQuery` automatically skips ticks while
 *   `document.hidden` is `true`.
 * - **Pause over edits**: pass `enabled: false` to `useQuery` while an editor,
 *   draft, or edit drawer is open.
 */
export const liveRefresh = (
  live: boolean,
  options?: LiveRefreshOptions,
): LiveRefreshConfig => ({
  staleTime: options?.staleTime ?? LIVE_REFRESH_STALE,
  refetchOnFocus: true,
  runEvery: live ? (options?.runEvery ?? LIVE_REFRESH_EVERY) : undefined,
});

/**
 * Whether a refreshed record should replace the one currently rendered: it
 * differs structurally, and its `updatedAt` timestamp is not older than the
 * current copy's.
 *
 * An older in-flight read (that started before a local mutation landed) is
 * ignored; an equal `updatedAt` with changed content still refreshes so
 * server-computed fields that do not bump `updatedAt` update cleanly.
 */
export const isRefresh = (
  next: { updatedAt?: string },
  current: { updatedAt?: string },
): boolean => {
  if (next.updatedAt && current.updatedAt) {
    const at = (value: string) => new Date(value).getTime();
    if (at(next.updatedAt) < at(current.updatedAt)) return false;
  }
  return JSON.stringify(next) !== JSON.stringify(current);
};

const LIVE_REFRESH_STALE: DurationLike = [10, "seconds"];
const LIVE_REFRESH_EVERY: DurationLike = [15, "seconds"];
