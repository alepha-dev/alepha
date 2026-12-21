import {
  ErrorForwardRegistry,
  type ProjectErrorForward,
  ReportsPages,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository, type PgQueryWhere } from "alepha/orm";

import { quests } from "../entities/quests.ts";
import { linkedProjectErrorIds } from "../schemas/questSourceSchema.ts";

/**
 * Work's half of "opened to fixed" (#Q3009): which quest an error became, and
 * when it was done.
 */
export class WorkErrorForwards {
  protected readonly registry = $inject(ErrorForwardRegistry);
  protected readonly quests = $repository(quests);
  protected readonly pages = $inject(ReportsPages);

  constructor() {
    this.registry.register((projectId) => this.forwards(projectId));
  }

  /**
   * An error forwarded more than once answers for its last quest: it came
   * back, and the first one did not fix it.
   */
  protected async forwards(projectId: number): Promise<ProjectErrorForward[]> {
    const rows = await this.pages.all((after) =>
      this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          source: { like: '%"projectErrorId%' },
          ...after,
        } as PgQueryWhere<typeof quests.schema>,
        columns: ["id", "source", "completedAt"],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
    const forwards = new Map<number, ProjectErrorForward>();
    for (const row of rows) {
      for (const errorId of linkedProjectErrorIds(row.source)) {
        forwards.set(errorId, {
          errorId,
          ...(row.completedAt ? { completedAt: row.completedAt } : {}),
        });
      }
    }
    return [...forwards.values()];
  }
}
