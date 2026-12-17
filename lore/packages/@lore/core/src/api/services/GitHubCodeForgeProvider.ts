import { $inject } from "alepha";
import { ForbiddenError } from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { GITHUB_BASE_URL } from "../schemas/codeProviderSchema.ts";
import {
  type CodeForgeGitToken,
  type CodeForgePullRequest,
  type CodeForgePullRequestCheck,
  type CodeForgeRepository,
  type CodeForgeWebhookInput,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import { GitHubAppService } from "./GitHubAppService.ts";
import { GitHubClient, type GitHubRepository } from "./GitHubClient.ts";
import { GitHubCodeAccounts } from "./GitHubCodeAccounts.ts";
import {
  type GitHubPermissions,
  GitHubTokenService,
} from "./GitHubTokenService.ts";
import { GitHubWebhookSignature } from "./GitHubWebhookSignature.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * GitHub behind `CodeForgeProvider` (#Q4970, epic #E208): what Lore asks of
 * a repository reached through a `github` code account, answered with the
 * instance App's existing pieces (`GitHubClient`, `GitHubTokenService`,
 * `GitHubWebhookSignature`). Every token is an installation token, one hour
 * and one repository at a time, minted from the App key: a GitHub account
 * holds no secret.
 *
 * The App's own flows keep their services: the install and its callback
 * (`ProjectRepositoryService`, `GitHubCodeAccounts`), the webhook receiver
 * and its handlers, workflows and the pull request lander, which stay
 * GitHub's in v1.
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

  constructor() {
    this.registry.register({
      id: "github",
      label: "GitHub",
      listRepositories: (account, options) =>
        this.listRepositories(account, options),
      getRepository: (account, ref) => this.getRepository(account, ref),
      mintGitToken: (input) => this.mintGitToken(input),
      getPullRequest: (row, number) => this.getPullRequest(row, number),
      checkPullRequest: (row, number) => this.checkPullRequest(row, number),
      pullRequestRef: (number) => `pull/${number}/head`,
      verifyWebhook: (input) => this.verifyWebhook(input),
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

  public async getPullRequest(
    row: ProjectRepository,
    number: number,
  ): Promise<CodeForgePullRequest | undefined> {
    const token = await this.repositories.readToken(row);
    let data: any;
    try {
      data = await this.client.getPullRequest(
        token,
        { owner: row.owner, name: row.name },
        number,
      );
    } catch {
      return undefined;
    }
    if (!data) return undefined;
    const merged = Boolean(data.merged) || Boolean(data.merged_at);
    return {
      externalId: Number(data.id),
      number: Number(data.number),
      title: this.client.text(data.title, 500),
      url: this.client.text(data.html_url, 1000),
      state: merged
        ? "merged"
        : data.state === "closed"
          ? "closed"
          : data.draft === true
            ? "draft"
            : "open",
      headRef: this.client.text(data.head?.ref, 255),
      headSha: this.client.text(data.head?.sha, 64),
      baseRef: this.client.text(data.base?.ref, 255),
      ...(data.user?.login
        ? { authorLogin: this.client.text(data.user.login, 100) }
        : {}),
    };
  }

  /**
   * Whether the author may write to the repository (`write`, `maintain` or
   * `admin`, or the App's own bot), and whether the head is a fork's.
   */
  public async checkPullRequest(
    row: ProjectRepository,
    number: number,
  ): Promise<CodeForgePullRequestCheck> {
    const token = await this.repositories.readToken(row);
    const data = await this.client.getPullRequest(
      token,
      { owner: row.owner, name: row.name },
      number,
    );
    const login = this.client.text(data?.user?.login, 100);
    const headRepo = Number(data?.head?.repo?.id) || undefined;
    const fork = headRepo !== row.repositoryId;
    let authorPermission = "none";
    if (login) {
      const bot = await this.tokens.botIdentity().catch(() => undefined);
      authorPermission =
        bot && login === bot.name
          ? "app"
          : await this.client.getCollaboratorPermission(
              token,
              { owner: row.owner, name: row.name },
              login,
            );
    }
    return {
      trusted: ["app", "admin", "maintain", "write"].includes(authorPermission),
      fork,
      ref: `pull/${number}/head`,
      authorPermission,
    };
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
