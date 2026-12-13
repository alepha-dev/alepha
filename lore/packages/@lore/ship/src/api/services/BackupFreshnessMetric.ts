import {
  DashboardMetricRegistry,
  type DashboardMetricResolver,
  type DashboardResolvable,
} from "@lore/core/api";
import {
  type DashboardCardValue,
  DashboardMetricCatalog,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import { BayRemovalService } from "./BayRemovalService.ts";

type CardValue = Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">;
type Row = NonNullable<DashboardCardValue["rows"]>[number];

/**
 * `backupFreshness` (#Q4523): one row per copy in scope deployed on a
 * machine, linking to its Backups tab. A machine reports no backup state yet
 * (#Q5091): its copies are listed untoned, never as fresh, rather than
 * dropped. Empty (`noBackup`) when no copy in scope is on a machine.
 */
export class BackupFreshnessMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "backupFreshness";

  protected readonly catalog = $inject(DashboardMetricCatalog);
  protected readonly instances = $repository(appInstances);
  protected readonly bay = $inject(BayRemovalService);

  async resolveAll(
    cards: DashboardResolvable[],
  ): Promise<Map<number, CardValue>> {
    const out = new Map<number, CardValue>();
    for (const entry of cards) {
      out.set(entry.card.id, await this.resolve(entry));
    }
    return out;
  }

  protected async resolve(entry: DashboardResolvable): Promise<CardValue> {
    const project = entry.scope.projects[0];
    if (!project) return { empty: "noBackup", detail: {} };
    const slug = project.slug ?? "";

    const sigilIds = entry.scope.sigilIds;
    if (sigilIds && sigilIds.length === 0) {
      return { empty: "noBackup", detail: {} };
    }
    const copies = await this.instances.findMany({
      where: {
        projectId: { eq: project.id },
        ephemeral: { eq: false },
        machineId: { isNotNull: true },
        ...(sigilIds ? { sigilId: { inArray: sigilIds } } : {}),
      },
      orderBy: [
        { column: "app", direction: "asc" },
        { column: "env", direction: "asc" },
      ],
    });

    const rows = (
      await Promise.all(
        copies.map(async (copy) =>
          (await this.bay.machineTarget(copy)).status === "ok"
            ? this.machineRow(copy, slug)
            : undefined,
        ),
      )
    ).filter((row) => row !== undefined);
    if (rows.length === 0) return { empty: "noBackup", detail: {} };

    const link = this.catalog
      .get(this.metric)
      .link(entry.card.scope, { projectSlug: slug });
    return {
      value: 0,
      rows,
      detail: { copies: rows.length },
      ...(link ? { link } : {}),
    };
  }

  /**
   * A copy deployed on a machine, which reports no backup state yet: its
   * name and a link to its Backups tab, untoned.
   */
  protected machineRow(copy: AppInstance, slug: string): Row {
    return {
      id: `${copy.app}/${copy.env}`,
      title: "",
      state: "neutral",
      ...(slug
        ? {
            link: {
              route: "appBackups",
              params: { projectSlug: slug, app: copy.app, env: copy.env },
            },
          }
        : {}),
    };
  }
}
