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
import { $repository, type SQLLike } from "alepha/orm";

import { codeCiPipelines } from "../entities/codeCiPipelines.ts";
import { codeCiRuns } from "../entities/codeCiRuns.ts";
import { codePullRequestComments } from "../entities/codePullRequestComments.ts";
import { codePullRequestReviews } from "../entities/codePullRequestReviews.ts";
import { codePullRequests } from "../entities/codePullRequests.ts";
import { codeRepositories } from "../entities/codeRepositories.ts";

/**
 * Build's step of a project merge (#E162, #E219, #E225, #Q5694): moves
 * `code_repositories` rows and their CI into the target project.
 * Because bare repositories live at `$DATA_DIR/git/<backendRef>.git`
 * (UUID-keyed), nothing on disk or in object storage moves. Under the 1
 * project = 1 repository constraint (`UNIQUE(project_id)`), a merge where both
 * source and target hold a Lore Git repository is refused so an operator
 * resolves it explicitly. Quality stays in `@lore/core` (`QualityProjectMerge`).
 */
export class BuildProjectMerge {
  protected readonly merge = $inject(ProjectMergeService);
  protected readonly tables = $inject(ProjectMergeTables);
  protected readonly repositories = $repository(codeRepositories);
  /**
   * Lore's own pull request tables, read by nothing since #Q5778: registered
   * only so their tables stay until #Q5781 drops them.
   */
  protected readonly retiredPullRequests = $repository(codePullRequests);
  protected readonly retiredComments = $repository(codePullRequestComments);
  protected readonly retiredReviews = $repository(codePullRequestReviews);

  protected static readonly moved: ProjectMergeTable[] = [
    {
      kind: "repository",
      entity: codeRepositories,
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

    const [sourceRepo, targetRepo] = await Promise.all([
      this.repositories.findOne({
        where: { projectId: { eq: context.sourceProjectId } },
      }),
      this.repositories.findOne({
        where: { projectId: { eq: context.targetProjectId } },
      }),
    ]);
    if (sourceRepo && targetRepo) {
      conflicts.push({
        kind: "repository",
        key: targetRepo.slug,
        sourceId: sourceRepo.id,
        targetId: targetRepo.id,
      });
    }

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
