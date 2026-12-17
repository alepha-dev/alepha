import { ProjectCountRegistry } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository, sql } from "alepha/orm";

import { monitors } from "../entities/monitors.ts";
import { projectErrors } from "../entities/projectErrors.ts";

/**
 * Deploy's per-project counts, registered on core's `ProjectCountRegistry`
 * (#E75, #Q2623, #Q5394): open errors for the Home cards and dock hover card,
 * and active down monitors for the dock hover card.
 */
export class DeployProjectCounts {
  protected readonly counts = $inject(ProjectCountRegistry);
  protected readonly projectErrorRows = $repository(projectErrors);
  protected readonly monitorRows = $repository(monitors);

  constructor() {
    const b = this.projectErrorRows.table;
    const m = this.monitorRows.table;
    // Errors carry no soft delete.
    this.counts.register({
      key: "openErrors",
      select: () => sql`
        SELECT ${b.projectId} AS project_id, COUNT(*) AS n
        FROM ${b}
        WHERE ${b.projectId} IN (SELECT id FROM ids)
          AND ${b.status} = 'open'
        GROUP BY ${b.projectId}
      `,
    });
    // Active monitors currently down (#Q5394).
    this.counts.register({
      key: "downMonitors",
      select: () => {
        const activeFilter =
          this.monitorRows.provider.dialect === "sqlite"
            ? sql`${m.active} = 1`
            : sql`${m.active} = TRUE`;
        return sql`
          SELECT ${m.projectId} AS project_id, COUNT(*) AS n
          FROM ${m}
          WHERE ${m.projectId} IN (SELECT id FROM ids)
            AND ${activeFilter}
            AND ${m.status} = 'down'
          GROUP BY ${m.projectId}
        `;
      },
    });
  }
}
