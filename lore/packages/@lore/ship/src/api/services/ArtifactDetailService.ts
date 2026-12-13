import { ProjectRoster } from "@lore/core/api";
import { accounts, machines } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { appInstances } from "../entities/appInstances.ts";
import { deployments } from "../entities/deployments.ts";
import type { ArtifactDetail } from "../schemas/artifactDetailSchema.ts";
import { DeployedBuildService } from "./DeployedBuildService.ts";

/**
 * What surrounds a tag: the copies of its app and the runs that shipped it.
 *
 * The rows of the tag itself stay `ArtifactService`'s. This reads the deploy
 * side, which that service has no business depending on: it is what a deploy
 * depends on, not the other way round.
 */
export class ArtifactDetailService {
  /**
   * How many runs of one tag the page lists. `latest` is redeployed on every
   * green push of `main`, so a page reading them all grows without bound.
   */
  public static readonly MAX_RUNS = 100;

  protected readonly instances = $repository(appInstances);
  protected readonly deployments = $repository(deployments);
  protected readonly machines = $repository(machines);
  protected readonly accounts = $repository(accounts);
  protected readonly builds = $inject(DeployedBuildService);
  protected readonly roster = $inject(ProjectRoster);

  public async surroundings(
    projectId: number,
    app: string,
    tag: string,
  ): Promise<Pick<ArtifactDetail, "copies" | "deployments">> {
    const instances = await this.instances.findMany({
      where: { projectId: { eq: projectId }, app: { eq: app } },
    });

    const machineIds = [
      ...new Set(
        instances.flatMap((it) => (it.machineId ? [it.machineId] : [])),
      ),
    ];
    const accountIds = [
      ...new Set(
        instances.flatMap((it) => (it.accountId ? [it.accountId] : [])),
      ),
    ];
    const [machineRows, accountRows, builds, runs, members] = await Promise.all(
      [
        machineIds.length
          ? this.machines.findMany({
              where: { id: { inArray: machineIds } },
              columns: ["id", "slug", "label"],
            })
          : Promise.resolve([]),
        accountIds.length
          ? this.accounts.findMany({
              where: { id: { inArray: accountIds } },
              columns: ["id", "name", "provider"],
            })
          : Promise.resolve([]),
        this.builds.latest(instances.map((it) => it.id)),
        this.deployments.findMany({
          // ⚠️ Named columns: `log` is left behind on purpose (#Q2682).
          columns: [
            "id",
            "instanceId",
            "sha256",
            "status",
            "url",
            "error",
            "createdAt",
            "startedAt",
            "finishedAt",
            "createdBy",
          ],
          where: {
            projectId: { eq: projectId },
            app: { eq: app },
            tag: { eq: tag },
          },
          orderBy: [{ column: "createdAt", direction: "desc" }],
          limit: ArtifactDetailService.MAX_RUNS,
        }),
        // The Deployments tab's Author column (#Q3669): one read of the
        // project's members, rather than a user lookup per run.
        this.roster.of(projectId),
      ],
    );

    const byMachine = new Map(machineRows.map((row) => [row.id, row]));
    const byAccount = new Map(accountRows.map((row) => [row.id, row]));
    const envs = new Map(instances.map((row) => [row.id, row.env]));
    const names = new Map(members.map((it) => [it.userId, it.label]));

    return {
      copies: instances
        .map((instance) => {
          const machine = instance.machineId
            ? byMachine.get(instance.machineId)
            : undefined;
          const account = instance.accountId
            ? byAccount.get(instance.accountId)
            : undefined;
          const build = builds.get(instance.id);
          return {
            id: instance.id,
            env: instance.env,
            ...(machine
              ? { machine: { slug: machine.slug, label: machine.label } }
              : {}),
            ...(account
              ? { account: { name: account.name, provider: account.provider } }
              : {}),
            ...(build
              ? {
                  deployed: {
                    tag: build.tag,
                    sha256: build.sha256,
                    at: build.at,
                  },
                }
              : {}),
          };
        })
        .sort((a, b) => a.env.localeCompare(b.env)),
      deployments: runs.map(({ createdBy, ...run }) => ({
        ...run,
        env: envs.get(run.instanceId),
        ...(createdBy && names.get(createdBy)
          ? { author: names.get(createdBy) }
          : {}),
      })),
    };
  }
}
