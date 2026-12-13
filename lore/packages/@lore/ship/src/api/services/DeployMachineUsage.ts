import { MachineUsageRegistry } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { appInstances } from "../entities/appInstances.ts";
import { monitors } from "../entities/monitors.ts";
import { stackEnvironments } from "../entities/stackEnvironments.ts";
import { stacks } from "../entities/stacks.ts";

/**
 * What Ship deploys to a machine, told to core's `MachineUsageRegistry`
 * (#E205, #Q4968): the copies and stacks that name it, which refuse its
 * delete or the end of a loan, and the uptime monitors whose grace window
 * names it by slug, which follow a rename. Nothing injects it:
 * `LoreShipApi` lists it.
 */
export class DeployMachineUsage {
  protected readonly usage = $inject(MachineUsageRegistry);
  protected readonly instances = $repository(appInstances);
  protected readonly stacks = $repository(stacks);
  protected readonly stackEnvironments = $repository(stackEnvironments);
  protected readonly projects = $repository(projects);
  protected readonly monitors = $repository(monitors);

  constructor() {
    this.usage.registerReferences((machineId, projectId) =>
      this.references(machineId, projectId),
    );
    this.usage.registerPinRenames((from, to, projectId) =>
      this.renameGraceHosts(from, to, projectId),
    );
  }

  /**
   * The copies (`app/env`) and stacks deploying to a machine, scoped to one
   * project for a loan. A deleted project's rows are not counted: it deploys
   * nothing.
   */
  async references(machineId: string, projectId?: number): Promise<string[]> {
    const scope =
      projectId === undefined ? {} : { projectId: { eq: projectId } };
    const apps = await this.instances.findMany({
      where: { machineId: { eq: machineId }, ...scope },
      columns: ["app", "env", "projectId"],
    });
    const defaults = await this.stacks.findMany({
      where: { machineId: { eq: machineId }, ...scope },
      columns: ["name", "projectId"],
    });
    const overrides = await this.stackEnvironments.findMany({
      where: { machineId: { eq: machineId } },
      columns: ["stackId", "env"],
    });
    const owners = overrides.length
      ? await this.stacks.findMany({
          where: {
            id: { inArray: [...new Set(overrides.map((row) => row.stackId))] },
            ...scope,
          },
          columns: ["id", "name", "projectId"],
        })
      : [];
    const live = await this.liveProjects(
      [...apps, ...defaults, ...owners].map((row) => row.projectId),
    );
    const nameOf = new Map(
      owners
        .filter((stack) => live.has(stack.projectId))
        .map((stack) => [stack.id, stack.name]),
    );
    return [
      ...apps
        .filter((app) => live.has(app.projectId))
        .map((app) => `app ${app.app}/${app.env}`),
      ...defaults
        .filter((stack) => live.has(stack.projectId))
        .map((stack) => `stack ${stack.name}`),
      ...overrides
        .filter((row) => nameOf.has(row.stackId))
        .map((row) => `stack ${nameOf.get(row.stackId)}/${row.env}`),
    ];
  }

  /**
   * Repoints the project's monitors whose grace window names the renamed
   * machine's old slug.
   */
  async renameGraceHosts(
    from: string,
    to: string,
    projectId: number,
  ): Promise<void> {
    await this.monitors.updateMany(
      { projectId: { eq: projectId }, graceHost: { eq: from } },
      { graceHost: to },
    );
  }

  /**
   * Which of these projects still exist: the repository leaves out a
   * soft-deleted row.
   */
  protected async liveProjects(ids: number[]): Promise<Set<number>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Set();
    const rows = await this.projects.findMany({
      where: { id: { inArray: unique } },
      columns: ["id"],
    });
    return new Set(rows.map((row) => row.id));
  }
}
