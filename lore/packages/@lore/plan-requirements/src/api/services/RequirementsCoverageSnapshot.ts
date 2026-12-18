import {
  chunkList,
  collectKeysetPages,
  ProjectSecurityService,
} from "@lore/core/api";
import { CapabilityRegistry, projectCapabilities } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DatabaseProvider } from "alepha/orm";

import { type Requirement, requirements } from "../entities/requirements.ts";
import { requirementsCoverageDays } from "../entities/requirementsCoverageDays.ts";
import type { RequirementResource } from "../schemas/requirementResourceSchema.ts";
import { RequirementService } from "./RequirementService.ts";

/**
 * Today's coverage snapshot (#E153, #Q3775, #Q5530): one row per project with
 * Plan's `requirements` option on, for all its requirements and for each
 * release holding at least one, replaced atomically so a second run the same
 * day is idempotent. What the Coverage over time card draws. `on` names the
 * day (`YYYY-MM-DD`); today by default.
 */
export class RequirementsCoverageSnapshot {
  /**
   * Maximum IDs per `inArray` chunk so bulk reads and deletes stay safely
   * inside SQLite and Postgres parameter limits (#Q5530).
   */
  protected static readonly CHUNK = 500;

  protected readonly database = $inject(DatabaseProvider);
  protected readonly capabilities = $repository(projectCapabilities);
  protected readonly registry = $inject(CapabilityRegistry);
  protected readonly requirements = $repository(requirements);
  protected readonly days = $repository(requirementsCoverageDays);
  protected readonly requirementService = $inject(RequirementService);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly dt = $inject(DateTimeProvider);

  public async snapshot(projectId?: number, on?: string): Promise<number> {
    const day = on ?? this.dt.nowISOString().slice(0, 10);
    const enabledIds = await this.resolveEnabledProjectIds(projectId);
    if (enabledIds.length === 0) return 0;

    const rawRows: Requirement[] = [];
    for (const chunk of chunkList(
      enabledIds,
      RequirementsCoverageSnapshot.CHUNK,
    )) {
      rawRows.push(
        ...(await collectKeysetPages((limit, afterId) =>
          this.requirements.findMany({
            where: {
              projectId: { inArray: chunk },
              ...(afterId === undefined ? {} : { id: { gt: afterId } }),
            },
            orderBy: [{ column: "id", direction: "asc" }],
            limit,
          }),
        )),
      );
    }

    const resources: RequirementResource[] = [];
    for (const chunk of chunkList(
      rawRows,
      RequirementsCoverageSnapshot.CHUNK,
    )) {
      resources.push(...(await this.requirementService.toResources(chunk)));
    }

    const byProject = new Map<number, RequirementResource[]>();
    for (const resource of resources) {
      const list = byProject.get(resource.projectId);
      if (list) {
        list.push(resource);
      } else {
        byProject.set(resource.projectId, [resource]);
      }
    }

    // When a single project is requested, always snapshot it (even with 0
    // requirements -> `all: 0/0`). When snapshotting all projects, only write
    // projects that hold at least one requirement.
    const projectsToWrite =
      projectId !== undefined ? [projectId] : [...byProject.keys()];
    if (projectsToWrite.length === 0) return 0;

    const inserts: Array<{
      projectId: number;
      day: string;
      scope: string;
      verified: number;
      covered: number;
      total: number;
    }> = [];

    for (const id of projectsToWrite) {
      const rows = byProject.get(id) ?? [];
      const scopes = new Map<string, RequirementResource[]>([["all", rows]]);
      for (const row of rows) {
        if (!row.targetRelease) continue;
        const key = `release:${row.targetRelease.id}`;
        const list = scopes.get(key);
        if (list) {
          list.push(row);
        } else {
          scopes.set(key, [row]);
        }
      }
      for (const [scope, list] of scopes) {
        inserts.push({
          projectId: id,
          day,
          scope,
          verified: list.filter((it) => it.status === "verified").length,
          covered: list.filter((it) => it.status !== "not_covered").length,
          total: list.length,
        });
      }
    }

    await this.database.transactional(async () => {
      for (const chunk of chunkList(
        projectsToWrite,
        RequirementsCoverageSnapshot.CHUNK,
      )) {
        await this.days.deleteMany({
          projectId: { inArray: chunk },
          day: { eq: day },
        });
      }
      if (inserts.length > 0) {
        await this.days.createMany(inserts);
      }
    });

    return inserts.length;
  }

  protected async resolveEnabledProjectIds(
    projectId?: number,
  ): Promise<number[]> {
    if (projectId !== undefined) {
      const plan = (await this.security.capabilitiesOf(projectId)).plan;
      return plan?.requirements === true ? [projectId] : [];
    }
    const planCaps = await collectKeysetPages((limit, afterId) =>
      this.capabilities.findMany({
        where: {
          key: { eq: "plan" },
          ...(afterId === undefined ? {} : { id: { gt: afterId } }),
        },
        columns: ["id", "projectId", "options"],
        orderBy: [{ column: "id", direction: "asc" }],
        limit,
      }),
    );
    const ids = new Set<number>();
    for (const cap of planCaps) {
      if (this.registry.optionsOf("plan", cap.options).requirements === true) {
        ids.add(cap.projectId);
      }
    }
    return [...ids];
  }
}
