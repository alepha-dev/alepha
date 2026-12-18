import { $inject } from "alepha";
import { ForbiddenError, HttpError } from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { GITHUB_BASE_URL } from "../schemas/codeProviderSchema.ts";
import {
  type CodeForgeAutoMergeResult,
  type CodeForgeChecksSnapshot,
  type CodeForgeCompareResult,
  type CodeForgeGitToken,
  type CodeForgeMergeResult,
  type CodeForgePullRequest,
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
 * GitHub behind `CodeForgeProvider` (#Q4970, epic #E208; lander operations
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
   * What the App asks for landing writes and merges: no more.
   */
  public static readonly MERGE_PERMISSIONS: GitHubPermissions = {
    metadata: "read",
    contents: "write",
    pull_requests: "write",
    workflows: "write",
  };

  /**
   * Check-run conclusions counted as failing in the checks snapshot.
   */
  public static readonly FAILING_CONCLUSIONS = [
    "failure",
    "timed_out",
    "cancelled",
    "action_required",
  ];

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
      supportsLanding: true,
      listRepositories: (account, options) =>
        this.listRepositories(account, options),
      getRepository: (account, ref) => this.getRepository(account, ref),
      mintGitToken: (input) => this.mintGitToken(input),
      getPullRequest: (row, number) => this.getPullRequest(row, number),
      pullRequestRef: (number) => `pull/${number}/head`,
      verifyWebhook: (input) => this.verifyWebhook(input),
      listPullRequests: (row, options) => this.listPullRequests(row, options),
      listPullRequestFiles: (row, number) =>
        this.listPullRequestFiles(row, number),
      canWriteWorkflows: (row) => this.canWriteWorkflows(row),
      compareCommits: (row, base, head) => this.compareCommits(row, base, head),
      mergePullRequest: (row, number, options) =>
        this.mergePullRequest(row, number, options),
      commentOnPullRequest: (row, number, body) =>
        this.commentOnPullRequest(row, number, body),
      closePullRequest: (row, number) => this.closePullRequest(row, number),
      deleteBranch: (row, branch) => this.deleteBranch(row, branch),
      enableAutoMerge: (row, number) => this.enableAutoMerge(row, number),
      refreshChecks: (row, headSha) => this.refreshChecks(row, headSha),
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
    let data: unknown;
    try {
      data = await this.client.getPullRequest(
        token,
        { owner: row.owner, name: row.name },
        number,
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        return undefined;
      }
      throw error;
    }
    return this.pullRequestOf(row, data);
  }

  public async listPullRequests(
    row: ProjectRepository,
    options: { state?: "open" | "closed" | "all"; limit?: number } = {},
  ): Promise<CodeForgePullRequest[]> {
    const token = await this.repositories.readToken(row);
    const listed = await this.client.listPullRequests(
      token,
      { owner: row.owner, name: row.name },
      { state: options.state ?? "open" },
      options.limit ?? 200,
    );
    const out: CodeForgePullRequest[] = [];
    for (const item of listed) {
      const pr = this.pullRequestOf(row, item);
      if (pr) out.push(pr);
    }
    return out;
  }

  public async listPullRequestFiles(
    row: ProjectRepository,
    number: number,
  ): Promise<string[]> {
    const token = await this.repositories.readToken(row);
    const files = await this.client.listPullRequestFiles(
      token,
      { owner: row.owner, name: row.name },
      number,
    );
    const paths: string[] = [];
    for (const item of files) {
      const file = this.text.object(item);
      const filename = this.text.text(file?.filename, 1000);
      if (filename) paths.push(filename);
      const previous = this.text.text(file?.previous_filename, 1000);
      if (previous) paths.push(previous);
    }
    return paths;
  }

  public async canWriteWorkflows(row: ProjectRepository): Promise<boolean> {
    if (row.installationId === undefined) return true;
    return await this.tokens.canWriteWorkflows(row.installationId);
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

  public async mergePullRequest(
    row: ProjectRepository,
    number: number,
    options: { sha: string; method?: "rebase" | "squash" | "merge" },
  ): Promise<CodeForgeMergeResult> {
    const token = await this.mergeToken(row);
    try {
      const merged = await this.client.mergePullRequest(
        token,
        { owner: row.owner, name: row.name },
        number,
        {
          sha: options.sha,
          merge_method: options.method ?? "rebase",
        },
      );
      if (!merged.merged) return { status: "refused" };
      return {
        status: "merged",
        ...(merged.sha ? { sha: merged.sha } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/merge queue/i.test(message)) return { status: "queue" };
      return { status: "refused", reason: message };
    }
  }

  public async commentOnPullRequest(
    row: ProjectRepository,
    number: number,
    body: string,
  ): Promise<void> {
    await this.client.commentOnPullRequest(
      await this.mergeToken(row),
      { owner: row.owner, name: row.name },
      number,
      body,
    );
  }

  public async closePullRequest(
    row: ProjectRepository,
    number: number,
  ): Promise<void> {
    await this.client.closePullRequest(
      await this.mergeToken(row),
      { owner: row.owner, name: row.name },
      number,
    );
  }

  public async deleteBranch(
    row: ProjectRepository,
    branch: string,
  ): Promise<void> {
    await this.client.deleteBranch(
      await this.mergeToken(row),
      { owner: row.owner, name: row.name },
      branch,
    );
  }

  public async enableAutoMerge(
    row: ProjectRepository,
    number: number,
  ): Promise<CodeForgeAutoMergeResult> {
    return await this.client.enableAutoMerge(
      await this.mergeToken(row),
      { owner: row.owner, name: row.name },
      number,
    );
  }

  /**
   * Reads a head commit's check runs and commit statuses from GitHub and
   * returns the normalized snapshot for `PullRequestStateService.refreshChecks`.
   * Returns undefined when GitHub cannot be read or holds nothing yet.
   */
  public async refreshChecks(
    row: ProjectRepository,
    headSha: string,
  ): Promise<CodeForgeChecksSnapshot | undefined> {
    if (!headSha) return undefined;
    const repo = { owner: row.owner, name: row.name };
    let runs: unknown[];
    let statusList: unknown[];
    try {
      const token = await this.repositories.readToken(row);
      [runs, statusList] = await Promise.all([
        this.client.listCheckRuns(token, repo, headSha),
        this.client.listCommitStatuses(token, repo, headSha),
      ]);
    } catch {
      return undefined;
    }
    if (runs.length === 0 && statusList.length === 0) return undefined;
    const suites: Record<string, string> = {};
    const failingChecks: CodeForgeChecksSnapshot["failingChecks"] = [];
    for (const it of runs) {
      const run = this.text.object(it);
      const id = this.text.integer(run?.id);
      if (!run || id === undefined) continue;
      const suiteId = this.text.integer(this.text.object(run.check_suite)?.id);
      const key = String(suiteId ?? `run-${id}`);
      const status = this.text.text(run.status, 20) ?? "queued";
      const conclusion = this.text.text(run.conclusion, 20) ?? "";
      const failing =
        status === "completed" &&
        GitHubCodeForgeProvider.FAILING_CONCLUSIONS.includes(conclusion);
      const value = failing
        ? `completed:${conclusion}`
        : status === "completed"
          ? `completed:${conclusion || "success"}`
          : `${status}:`;
      if (this.suiteRank(value) > this.suiteRank(suites[key])) {
        suites[key] = value;
      }
      if (failing) {
        const url = this.text.text(run.html_url, 500);
        failingChecks.push({
          id,
          name: this.text.text(run.name, 200) ?? `check ${id}`,
          ...(url ? { url } : {}),
        });
      }
    }
    const statuses: Record<string, string> = {};
    for (const it of statusList) {
      const status = this.text.object(it);
      const name = this.text.text(status?.context, 200);
      const state = this.text.text(status?.state, 20);
      if (name && state && !(name in statuses)) statuses[name] = state;
    }
    return {
      suites,
      statuses,
      failingChecks: failingChecks.slice(-20),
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

  protected async mergeToken(row: ProjectRepository): Promise<string> {
    return (
      await this.tokens.installationToken({
        installationId: this.repositories.installationOf(
          row,
          "The pull request lander",
        ),
        repositoryId: row.repositoryId,
        permissions: { ...GitHubCodeForgeProvider.MERGE_PERMISSIONS },
      })
    ).token;
  }

  protected suiteRank(value: string | undefined): number {
    if (value === undefined) return 0;
    if (
      GitHubCodeForgeProvider.FAILING_CONCLUSIONS.includes(
        value.split(":")[1] ?? "",
      )
    ) {
      return 3;
    }
    return value.startsWith("completed:") ? 1 : 2;
  }

  protected pullRequestOf(
    row: ProjectRepository,
    data: unknown,
  ): CodeForgePullRequest | undefined {
    const obj = this.text.object(data);
    if (!obj) return undefined;
    const number = this.text.integer(obj.number);
    const externalId = this.text.integer(obj.id);
    if (number === undefined || externalId === undefined) return undefined;
    const head = this.text.object(obj.head);
    const base = this.text.object(obj.base);
    const user = this.text.object(obj.user);
    const headRepo = this.text.object(head?.repo);
    const headRepoId = this.text.integer(headRepo?.id);
    const fork = headRepoId !== undefined && headRepoId !== row.repositoryId;
    const ref = this.text.text(head?.ref, 255) ?? "";
    const headRef = fork
      ? (
          this.text.text(head?.label, 255) ??
          `${this.text.text(headRepo?.full_name, 200) ?? "fork"}:${ref}`
        ).slice(0, 255)
      : ref;
    const merged = Boolean(obj.merged) || Boolean(obj.merged_at);
    const state: CodeForgePullRequest["state"] =
      obj.state === "closed"
        ? merged
          ? "merged"
          : "closed"
        : obj.draft === true
          ? "draft"
          : "open";
    const mergeableState = this.text.text(obj.mergeable_state, 20);
    const authorLogin = this.text.text(user?.login, 100);
    const authorExternalId = this.text.integer(user?.id);
    const updatedAt = this.text.text(obj.updated_at, 40);
    const mergedAt = this.text.text(obj.merged_at, 40);
    const closedAt = this.text.text(obj.closed_at, 40);
    const body = this.text.text(obj.body, 65_536);
    return {
      externalId,
      number,
      title: this.text.text(obj.title, 500) ?? `#${number}`,
      url:
        this.text.text(obj.html_url, 1000) ??
        `${row.baseUrl}/${row.owner}/${row.name}/pull/${number}`,
      state,
      headRef,
      headSha: this.text.text(head?.sha, 64) ?? "",
      baseRef: this.text.text(base?.ref, 255) ?? "",
      ...(authorLogin ? { authorLogin } : {}),
      ...(authorExternalId !== undefined ? { authorExternalId } : {}),
      ...(mergeableState ? { mergeableState } : {}),
      ...(obj.auto_merge ? { autoMerge: true } : {}),
      ...(fork ? { fork: true } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(mergedAt ? { mergedAt } : {}),
      ...(closedAt ? { closedAt } : {}),
      ...(body ? { body } : {}),
    };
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
