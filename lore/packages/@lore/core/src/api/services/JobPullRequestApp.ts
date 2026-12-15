import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { GitHubClient } from "./GitHubClient.ts";
import { GitHubTokenService } from "./GitHubTokenService.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * What the App does to a project's pull requests besides merging them
 * (#Q5106, epic #E211): comment, close, delete a job's branch, turn on
 * auto-merge. Each call is on the project's connected repository only, with
 * an installation token minted for that one repository and no more than
 * {@link MERGE_PERMISSIONS}.
 *
 * The merge hook (#Q5099) closes the sources a landing pull request landed,
 * and the lander (#Q5101) turns on auto-merge under the `github` policy or
 * on a merge-queue repository.
 */
export class JobPullRequestApp {
  /**
   * What the App asks for these calls and the merge: no more.
   */
  public static readonly MERGE_PERMISSIONS = {
    metadata: "read",
    contents: "write",
    pull_requests: "write",
  } as const;

  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly client = $inject(GitHubClient);
  protected readonly tokens = $inject(GitHubTokenService);

  /**
   * The project's connection, or a refusal saying it has none.
   */
  async connection(projectId: number): Promise<ProjectRepository> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection) {
      throw new BadRequestError("This project is not connected to GitHub");
    }
    return connection;
  }

  /**
   * An installation token for the connection's repository alone, with the
   * merge permissions.
   */
  async token(connection: ProjectRepository): Promise<string> {
    return (
      await this.tokens.installationToken({
        installationId: this.repositories.installationOf(
          connection,
          "The pull request lander",
        ),
        repositoryId: connection.repositoryId,
        permissions: { ...JobPullRequestApp.MERGE_PERMISSIONS },
      })
    ).token;
  }

  async comment(projectId: number, number: number, body: string) {
    const connection = await this.connection(projectId);
    await this.client.commentOnPullRequest(
      await this.token(connection),
      this.repo(connection),
      number,
      body,
    );
  }

  async close(projectId: number, number: number) {
    const connection = await this.connection(projectId);
    await this.client.closePullRequest(
      await this.token(connection),
      this.repo(connection),
      number,
    );
  }

  async deleteBranch(projectId: number, branch: string) {
    const connection = await this.connection(projectId);
    await this.client.deleteBranch(
      await this.token(connection),
      this.repo(connection),
      branch,
    );
  }

  async enableAutoMerge(projectId: number, number: number) {
    const connection = await this.connection(projectId);
    return await this.client.enableAutoMerge(
      await this.token(connection),
      this.repo(connection),
      number,
    );
  }

  protected repo(connection: ProjectRepository) {
    return { owner: connection.owner, name: connection.name };
  }
}
