import { AccountUsageRegistry } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { appInstances } from "../entities/appInstances.ts";

/**
 * What Ship deploys through an account, told to core's
 * `AccountUsageRegistry` (#Q4959, epic #E206): the copies whose target it is
 * (`app_instances.accountId`), each a use of `deploy` in the copy's project.
 * They refuse the account's delete, an unlend from that project, and a
 * narrowing that drops `deploy`. A deleted project's copies are not counted.
 * Nothing injects it: `LoreShipApi` lists it.
 */
export class DeployAccountUsage {
  protected readonly usage = $inject(AccountUsageRegistry);
  protected readonly instances = $repository(appInstances);
  protected readonly projects = $repository(projects);

  constructor() {
    this.usage.registerReferences((accountId) => this.references(accountId));
  }

  /**
   * The copies deploying through an account, named `app/env`.
   */
  async references(
    accountId: string,
  ): Promise<Array<{ name: string; projectId: number; capability: string }>> {
    const rows = await this.instances.findMany({
      where: { accountId: { eq: accountId } },
      columns: ["app", "env", "projectId"],
      orderBy: [
        { column: "app", direction: "asc" },
        { column: "env", direction: "asc" },
      ],
    });
    const ids = [...new Set(rows.map((row) => row.projectId))];
    const live = ids.length
      ? new Set(
          (
            await this.projects.findMany({
              where: { id: { inArray: ids } },
              columns: ["id"],
            })
          ).map((row) => row.id),
        )
      : new Set<number>();
    return rows
      .filter((row) => live.has(row.projectId))
      .map((row) => ({
        name: `${row.app}/${row.env}`,
        projectId: row.projectId,
        capability: "deploy",
      }));
  }
}
