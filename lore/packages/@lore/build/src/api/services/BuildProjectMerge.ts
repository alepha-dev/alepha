import {
  type ProjectMergeChange,
  type ProjectMergeConflict,
  type ProjectMergeContext,
  ProjectMergeService,
  type ProjectMergeStepPlan,
  type ProjectMergeTable,
  ProjectMergeTables,
} from "@lore/core/api";
import { $inject } from "alepha";
import type { SQLLike } from "alepha/orm";

import { codeCiPipelines } from "../entities/codeCiPipelines.ts";
import { codeCiRuns } from "../entities/codeCiRuns.ts";
import { codePullRequests } from "../entities/codePullRequests.ts";
import { codeRepositories } from "../entities/codeRepositories.ts";

/**
 * Build's step of a project merge (#E162, #E219, #E225): moves
 * `code_repositories` and `code_pull_requests` rows into the target project.
 * Because bare repositories live at `$DATA_DIR/git/<backendRef>.git`
 * (UUID-keyed), nothing on disk or in object storage moves. Colliding slugs
 * are refused so an operator resolves them explicitly. Quality stays in
 * `@lore/core` (`QualityProjectMerge`).
 */
export class BuildProjectMerge {
  protected readonly merge = $inject(ProjectMergeService);
  protected readonly tables = $inject(ProjectMergeTables);

  protected static readonly moved: ProjectMergeTable[] = [
    {
      kind: "repository",
      entity: codeRepositories,
      keys: ["slug"],
      onCollision: "refuse",
    },
    {
      kind: "pull request",
      entity: codePullRequests,
    },
    {
      kind: "ci pipeline",
      entity: codeCiPipelines,
    },
    {
      kind: "ci run",
      entity: codeCiRuns,
    },
  ];

  constructor() {
    this.tables.prepare(BuildProjectMerge.moved);
    this.merge.registerStep({
      order: 25,
      name: "build",
      tables: BuildProjectMerge.moved.map((table) => table.entity.name),
      plan: (context) => this.plan(context),
    });
  }

  protected async plan(
    context: ProjectMergeContext,
  ): Promise<Omit<ProjectMergeStepPlan, "name">> {
    const moved: Record<string, number> = {};
    const changed: ProjectMergeChange[] = [];
    const conflicts: ProjectMergeConflict[] = [];
    const statements: SQLLike[] = [];
    for (const table of BuildProjectMerge.moved) {
      const result = await this.tables.move(context, table);
      moved[table.entity.name] = result.moved;
      changed.push(...result.changed);
      conflicts.push(...result.conflicts);
      statements.push(...result.statements);
    }
    return {
      moved,
      renumbered: [],
      joined: [],
      changed,
      conflicts,
      statements,
    };
  }
}
