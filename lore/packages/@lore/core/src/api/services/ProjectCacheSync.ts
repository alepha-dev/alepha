import { $inject, z } from "alepha";
import { $logger } from "alepha/logger";
import { DbCacheProvider } from "alepha/orm";
import { $topic } from "alepha/topic";

/**
 * Broadcasts `DbCacheProvider` table invalidations across Lore replicas over
 * `$topic` (Redis pub/sub when `REDIS_URL` is set, in-process otherwise)
 * (#Q5631).
 *
 * `Repository` already invalidates the writing process's own `DbCacheProvider`;
 * sibling replicas only hear about it through this topic so cached tables such
 * as `project_capabilities` drop stale entries immediately instead of waiting
 * out their 30-second TTL.
 */
export class ProjectCacheSync {
  protected readonly log = $logger();
  protected readonly dbCache = $inject(DbCacheProvider);
  protected readonly instanceId = crypto.randomUUID();

  protected readonly invalidations = $topic({
    name: "lore:db-cache:invalidate",
    schema: {
      payload: z.object({
        table: z.text(),
        instanceId: z.text(),
      }),
    },
    handler: async ({ payload }) => {
      if (payload.instanceId === this.instanceId) {
        return;
      }
      await this.dbCache.invalidateTable(payload.table);
    },
  });

  /**
   * Notify sibling replicas to drop cached queries for `table`. Best-effort:
   * a transient pub/sub failure never aborts the write, and negative
   * capability checks still re-read uncached DB rows as a backstop.
   */
  public async broadcastTableInvalidation(table: string): Promise<void> {
    try {
      await this.invalidations.publish({
        table,
        instanceId: this.instanceId,
      });
    } catch (error) {
      this.log.warn("Failed to broadcast DbCache table invalidation", {
        table,
        error,
      });
    }
  }
}
