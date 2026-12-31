import { $repository, type SQL, sql } from "alepha/orm";

import { quests } from "../entities/quests.ts";
import type { QuestCommit } from "../schemas/questCommitSchema.ts";

/**
 * Writes the commit trails a push changed (#Q6696): each quest has a trail of
 * its own, and all of them go in one statement, where a push landing fifteen
 * quests ran fifteen.
 */
export class QuestCommitTrailWriter {
  protected readonly quests = $repository(quests);

  /**
   * Replaces the whole trail of each quest, by quest id.
   */
  public async save(trails: ReadonlyMap<number, QuestCommit[]>): Promise<void> {
    if (trails.size === 0) return;
    const id = this.quests.table.id;
    const cases = [...trails].map(
      ([questId, trail]) => sql`WHEN ${questId} THEN ${this.json(trail)}`,
    );
    await this.quests.updateMany({ id: { inArray: [...trails.keys()] } }, {
      commits: sql`CASE ${id} ${sql.join(cases, sql` `)} END`,
    } as never);
  }

  /**
   * A trail as the column stores it. Through `text` on Postgres: a parameter
   * cast straight to `jsonb` is encoded twice by the driver.
   */
  protected json(trail: QuestCommit[]): SQL {
    const value = JSON.stringify(trail);
    return this.quests.provider.dialect === "sqlite"
      ? sql`${value}`
      : sql`CAST(CAST(${value} AS text) AS jsonb)`;
  }
}
