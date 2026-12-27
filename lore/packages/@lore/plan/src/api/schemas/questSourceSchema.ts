import { type Infer, z } from "alepha";

/**
 * Provenance of a quest that was spawned from an automated source rather
 * than authored directly. Absent for hand-authored quests.
 *
 * Currently the only producer is the Errors inbox "forward to quest"
 * action — it stamps `projectErrorId` (and `projectErrorIds` when several
 * error groups share one root-cause quest) so the quest links back to the
 * error rows it triaged.
 *
 * Stored as an opaque JSON object on `quests.source` — additive, safe on SQLite
 * (a nullable column add, never a table rebuild). New fields can be added
 * to this schema without a migration.
 */
export const questSourceSchema = z.object({
  /**
   * The primary `projectErrors` row this quest was forwarded from. Kept for
   * backwards-compatible reads of existing JSON rows; when multiple errors are
   * linked, `projectErrorIds` holds the full list and `projectErrorId` holds
   * the first one.
   */
  projectErrorId: z.integer().optional(),
  /**
   * All `projectErrors` rows linked to this quest when one root cause fires
   * across several routes or rules (#Q5385).
   */
  projectErrorIds: z.array(z.integer()).optional(),
});

export type QuestSource = Infer<typeof questSourceSchema>;

/**
 * Deduplicated linked error IDs from `source`, normalizing both the legacy
 * singular `projectErrorId` and the many-to-one `projectErrorIds` field.
 */
export const linkedProjectErrorIds = (
  source?: QuestSource | Record<string, unknown> | null,
): number[] => {
  if (!source) return [];
  const seen = new Set<number>();
  const single = (source as QuestSource).projectErrorId;
  if (typeof single === "number" && Number.isInteger(single)) {
    seen.add(single);
  }
  const many = (source as QuestSource).projectErrorIds;
  if (Array.isArray(many)) {
    for (const id of many) {
      if (typeof id === "number" && Number.isInteger(id)) {
        seen.add(id);
      }
    }
  }
  return [...seen];
};
