import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

import type { ProjectRepository } from "../entities/projectRepositories.ts";
import {
  type CodeForgeAutoMergeResult,
  type CodeForgeProvider,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * What Lore does to a project's pull requests besides merging them
 * (#Q5106, epic #E211; forge-agnostic since #Q5369, epic #E218): comment,
 * close, delete a job's branch, turn on auto-merge. Each call goes through
 * the connected repository's {@link CodeForgeProvider}.
 *
 * The merge hook (#Q5099) closes the sources a landing pull request landed,
 * and the lander (#Q5101) turns on auto-merge under the `github` policy or
 * on a merge-queue repository.
 */
export class JobPullRequestApp {
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly forges = $inject(CodeForgeRegistry);

  /**
   * The project's connection, or a refusal saying it has none.
   */
  async connection(projectId: number): Promise<ProjectRepository> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection) {
      throw new BadRequestError(
        "This project is not connected to a repository",
      );
    }
    return connection;
  }

  protected forgeOf(connection: ProjectRepository): CodeForgeProvider {
    return this.forges.require(connection.codeProvider);
  }

  async comment(projectId: number, number: number, body: string) {
    const connection = await this.connection(projectId);
    const forge = this.forgeOf(connection);
    if (!forge.commentOnPullRequest) {
      throw new BadRequestError(
        `The pull request lander is not supported for ${forge.label} yet`,
      );
    }
    await forge.commentOnPullRequest(connection, number, body);
  }

  async close(projectId: number, number: number) {
    const connection = await this.connection(projectId);
    const forge = this.forgeOf(connection);
    if (!forge.closePullRequest) {
      throw new BadRequestError(
        `The pull request lander is not supported for ${forge.label} yet`,
      );
    }
    await forge.closePullRequest(connection, number);
  }

  /**
   * Deletes a job's branch: a `lore/*` branch only, never another, and never
   * `lore/land`. Enforced here for every forge (#Q5369).
   */
  async deleteBranch(projectId: number, branch: string) {
    if (
      !branch.startsWith("lore/") ||
      branch === "lore/land" ||
      branch.includes("..") ||
      branch.includes(":")
    ) {
      throw new BadRequestError(
        `Lore deletes only a job's branch (lore/*), not ${branch.slice(0, 255)}`,
      );
    }
    const connection = await this.connection(projectId);
    const forge = this.forgeOf(connection);
    if (!forge.deleteBranch) {
      throw new BadRequestError(
        `The pull request lander is not supported for ${forge.label} yet`,
      );
    }
    await forge.deleteBranch(connection, branch);
  }

  async enableAutoMerge(
    projectId: number,
    number: number,
  ): Promise<CodeForgeAutoMergeResult> {
    const connection = await this.connection(projectId);
    const forge = this.forgeOf(connection);
    if (!forge.enableAutoMerge) {
      return {
        enabled: false,
        refusal: `${forge.label} does not support auto-merge`,
      };
    }
    return await forge.enableAutoMerge(connection, number);
  }
}
