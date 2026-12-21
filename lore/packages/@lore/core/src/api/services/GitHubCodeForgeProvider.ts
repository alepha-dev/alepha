import { $inject } from "alepha";
import { ForbiddenError } from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { GITHUB_BASE_URL } from "../schemas/codeProviderSchema.ts";
import {
  type CodeForgeCompareResult,
  type CodeForgeGitToken,
  type CodeForgeRepository,
  type CodeForgeWebhookInput,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import { GitHubAppService } from "./GitHubAppService.ts";
import { GitHubClient, type GitHubRepository } from "./GitHubClient.ts";
import { GitHubCodeAccounts } from "./GitHubCodeAccounts.ts";
import { GitHubText } from "./GitHubText.ts";
import {
  type GitHubPermissions,
  GitHubTokenService,
} from "./GitHubTokenService.ts";
import { GitHubWebhookSignature } from "./GitHubWebhookSignature.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * GitHub behind `CodeForgeProvider` (#Q4970, epic #E208; branch operations
 * #Q5369, epic #E218): what Lore asks of a repository reached through a
 * `github` code account, answered with the instance App's existing pieces
 * (`GitHubClient`, `GitHubTokenService`, `GitHubWebhookSignature`). Every
 * token is an installation token, one hour and one repository at a time,
 * minted from the App key: a GitHub account holds no secret.
 *
 * The App's own flows keep their services: the install and its callback
 * (`ProjectRepositoryService`, `GitHubCodeAccounts`), the webhook receiver
 * and its handlers, and workflows.
 */
export class GitHubCodeForgeProvider {
  /**
   * A job's two permission sets (#Q4365): `contents` follows the job's
   * source, and both post reviews and read checks.
   */
  public static readonly JOB_READ: GitHubPermissions = {
    contents: "read",
    pull_requests: "write",
    checks: "read",
    actions: "read",
    statuses: "read",
    metadata: "read",
  };

  public static readonly JOB_WRITE: GitHubPermissions = {
    ...GitHubCodeForgeProvider.JOB_READ,
    contents: "write",
    workflows: "write",
  };

  /**
   * What the App asks for to delete a branch: no more.
   */
  public static readonly BRANCH_PERMISSIONS: GitHubPermissions = {
    metadata: "read",
    contents: "write",
  };

  /**
   * The least a job's token has left when it is handed out: Bay renews at
   * ten minutes left, so a renewal always gets a token that outlives it.
   */
  public static readonly MIN_LIFETIME_MS = 30 * 60_000;

  protected readonly registry = $inject(CodeForgeRegistry);
  protected readonly client = $inject(GitHubClient);
  protected readonly tokens = $inject(GitHubTokenService);
  protected readonly apps = $inject(GitHubAppService);
  protected readonly signatures = $inject(GitHubWebhookSignature);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly accounts = $inject(GitHubCodeAccounts);
  protected readonly text = $inject(GitHubText);

  constructor() {
    this.registry.register({
      id: "github",
      label: "GitHub",
      listRepositories: (account, options) =>
        this.listRepositories(account, options),
      getRepository: (account, ref) => this.getRepository(account, ref),
      mintGitToken: (input) => this.mintGitToken(input),
      verifyWebhook: (input) => this.verifyWebhook(input),
      compareCommits: (row, base, head) => this.compareCommits(row, base, head),
      deleteBranch: (row, branch) => this.deleteBranch(row, branch),
      branchHead: (row, branch) => this.branchHead(row, branch),
    });
  }

  /**
   * The repositories the account's installation holds, at most `limit`,
   * filtered by `search` on the full name. An installation token cannot
   * tell what a member may push to: every one the App holds is offered,
   * since the account itself was created on that proof.
   */
  public async listRepositories(
    account: Account,
    options: { search?: string; limit?: number } = {},
  ): Promise<CodeForgeRepository[]> {
    const token = await this.tokens.installationToken({
      installationId: this.accounts.installationOf(account),
      permissions: GitHubTokenService.LIST,
    });
    const search = options.search?.trim().toLowerCase();
    return (await this.client.listInstallationRepositories(token.token))
      .filter((repo) => !search || repo.fullName.toLowerCase().includes(search))
      .slice(0, options.limit ?? 200)
      .map((repo) => this.repositoryOf(repo));
  }

  public async getRepository(
    account: Account,
    ref: { id?: number; fullPath?: string },
  ): Promise<CodeForgeRepository> {
    const repos = await this.listRepositories(account, { limit: 10_000 });
    const found = repos.find((repo) =>
      ref.id !== undefined
        ? repo.id === ref.id
        : repo.fullPath.toLowerCase() === ref.fullPath?.toLowerCase(),
    );
    if (!found) {
      throw new ForbiddenError(
        "The GitHub App's installation does not hold that repository",
      );
    }
    return found;
  }

  /**
   * An installation token for the connected repository alone, with a job's
   * read or write set, in the forge-neutral shape of `/git-token`.
   */
  public async mintGitToken(input: {
    row: ProjectRepository;
    write: boolean;
  }): Promise<CodeForgeGitToken> {
    const installationId = this.repositories.installationOf(
      input.row,
      "A GitHub token",
    );
    const [token, bot] = await Promise.all([
      this.tokens.installationToken({
        installationId,
        repositoryId: input.row.repositoryId,
        permissions: input.write
          ? GitHubCodeForgeProvider.JOB_WRITE
          : GitHubCodeForgeProvider.JOB_READ,
        minLifetimeMs: GitHubCodeForgeProvider.MIN_LIFETIME_MS,
      }),
      this.tokens.botIdentity(),
    ]);
    return {
      provider: "github",
      host: new URL(input.row.baseUrl || GITHUB_BASE_URL).host,
      username: "x-access-token",
      token: token.token,
      expiresAt: new Date(token.expiresAt)
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z"),
      botName: bot.name,
      botEmail: bot.email,
      cliEnv: { GH_TOKEN: token.token },
    };
  }

  public async compareCommits(
    row: ProjectRepository,
    base: string,
    head: string,
  ): Promise<CodeForgeCompareResult> {
    const token = await this.repositories.readToken(row);
    return await this.client.compareCommits(
      token,
      { owner: row.owner, name: row.name },
      base,
      head,
    );
  }

  /**
   * The sha a branch points at, or undefined when it does not exist.
   */
  public async branchHead(
    row: ProjectRepository,
    branch: string,
  ): Promise<string | undefined> {
    const token = await this.repositories.readToken(row);
    return await this.client.branchHead(
      token,
      { owner: row.owner, name: row.name },
      branch,
    );
  }

  public async deleteBranch(
    row: ProjectRepository,
    branch: string,
  ): Promise<void> {
    await this.client.deleteBranch(
      await this.branchToken(row),
      { owner: row.owner, name: row.name },
      branch,
    );
  }

  /**
   * GitHub's `X-Hub-Signature-256` over the raw body, with the App's
   * webhook secret: one secret for every installation.
   */
  public async verifyWebhook(input: CodeForgeWebhookInput): Promise<boolean> {
    const app = await this.apps.credentials();
    if (!app) return false;
    return await this.signatures.verify(
      new TextEncoder().encode(input.body),
      input.headers["x-hub-signature-256"],
      app.webhookSecret,
    );
  }

  protected async branchToken(row: ProjectRepository): Promise<string> {
    return (
      await this.tokens.installationToken({
        installationId: this.repositories.installationOf(
          row,
          "Deleting a branch",
        ),
        repositoryId: row.repositoryId,
        permissions: { ...GitHubCodeForgeProvider.BRANCH_PERMISSIONS },
      })
    ).token;
  }

  protected repositoryOf(repo: GitHubRepository): CodeForgeRepository {
    return {
      id: repo.id,
      fullPath: repo.fullName,
      owner: repo.owner,
      name: repo.name,
      defaultBranch: repo.defaultBranch,
      private: repo.private,
      push: repo.push ?? true,
      webUrl: `${GITHUB_BASE_URL}/${repo.fullName}`,
    };
  }
}
