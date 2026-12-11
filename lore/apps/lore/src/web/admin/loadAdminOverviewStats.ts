import type { AdminOverviewStats } from "@lore/core/schemas";
import type { Alepha } from "alepha";
import { QueryCache } from "alepha/react";

const OVERVIEW_STATS_KEY = ["admin-overview-stats"];
const OVERVIEW_STATS_STALE_MS = 30_000;

/**
 * Fetches `/admin/overview-stats` once for every tile mounted on the admin
 * dashboard (#Q4966), deduplicating concurrent tile mounts through `QueryCache`
 * and reusing the result for 30 s across back-and-forth admin navigation.
 */
export const loadAdminOverviewStats = async (
  alepha: Alepha,
  client: { getAdminOverviewStats: () => Promise<AdminOverviewStats> },
): Promise<AdminOverviewStats> => {
  const cache = alepha.inject(QueryCache);
  if (cache.isFresh(OVERVIEW_STATS_KEY, OVERVIEW_STATS_STALE_MS)) {
    const cached = cache.get(OVERVIEW_STATS_KEY)?.data as
      | AdminOverviewStats
      | undefined;
    if (cached) return cached;
  }
  return cache.dedupe(OVERVIEW_STATS_KEY, async () => {
    const stats = await client.getAdminOverviewStats();
    cache.set(OVERVIEW_STATS_KEY, stats);
    return stats;
  });
};
