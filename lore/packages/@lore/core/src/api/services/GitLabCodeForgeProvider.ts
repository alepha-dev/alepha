import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { BadRequestError, ForbiddenError } from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { CODE_CAPABILITY } from "../schemas/codeProviderSchema.ts";
import { AccountService } from "./AccountService.ts";
import {
  type CodeForgeGitToken,
  type CodeForgePullRequest,
  type CodeForgePullRequestCheck,
  type CodeForgeRepository,
  type CodeForgeWebhookInput,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import { GitLabClient, type GitLabProject } from "./GitLabClient.ts";
import { GitLabCodeAccounts } from "./GitLabCodeAccounts.ts";

/**
 * GitLab behind `CodeForgeProvider` (#Q4971, epic #E208): gitlab.com and
 * self-hosted, reached with the token of the `gitlab` code account a
 * connection names (`codeAccountId`).
 *
 * - **Repositories** are GitLab projects the token can push to (Developer,
 *   access level 30, or above), subgroups included (`org/dept/team/repo`).
 * - **A job's git token** is the account's own token, `username: "oauth2"`:
 *   GitLab cannot mint a narrower one, so a read job carries it too. Bay
 *   scopes the credential helper to the instance's host.
 * - **A merge request** is fetched at `merge-requests/<iid>/head`; its
 *   author is trusted at access level 30 or above, and a fork is a source
 *   project that is not the target.
 * - **A webhook** carries `X-Gitlab-Token`, the secret written when the
 *   repository was connected; Lore keeps only its SHA-256
 *   (`webhookSecretHash`) and compares in constant time.
 *
 * Workflows and the pull request lander stay GitHub's in v1: they refuse a
 * GitLab connection (`ProjectRepositoryService.installationOf`).
 */
export class GitLabCodeForgeProvider {
  /**
   * GitLab's Developer: may push, so may be trusted with a job.
   */
  public static readonly DEVELOPER = 30;

  /**
   * How long a job holds the token before Bay asks again: the token itself
   * may live a year, but a renewal is when Lore checks the account is still
   * the project's (not revoked, still lent).
   */
  public static readonly RENEW_MS = 60 * 60_000;

  protected readonly registry = $inject(CodeForgeRegistry);
  protected readonly client = $inject(GitLabClient);
  protected readonly gitlab = $inject(GitLabCodeAccounts);
  protected readonly service = $inject(AccountService);
  protected readonly dateTime = $inject(DateTimeProvider);

  constructor() {
    this.registry.register({
      id: "gitlab",
      label: "GitLab",
      listRepositories: (account, options) =>
        this.listRepositories(account, options),
      getRepository: (account, ref) => this.getRepository(account, ref),
      mintGitToken: (input) => this.mintGitToken(input),
      getPullRequest: (row, number) => this.getPullRequest(row, number),
      checkPullRequest: (row, number) => this.checkPullRequest(row, number),
      pullRequestRef: (number) => `merge-requests/${number}/head`,
      verifyWebhook: (input) => this.verifyWebhook(input),
    });
  }

  public async listRepositories(
    account: Account,
    options: { search?: string; limit?: number } = {},
  ): Promise<CodeForgeRepository[]> {
    const token = await this.tokenOf(account);
    return (
      await this.client.listProjects(
        this.gitlab.baseUrlOf(account),
        token,
        options,
      )
    ).map((project) => this.repositoryOf(project));
  }

  public async getRepository(
    account: Account,
    ref: { id?: number; fullPath?: string },
  ): Promise<CodeForgeRepository> {
    const token = await this.tokenOf(account);
    const key = ref.id ?? ref.fullPath?.replace(/^\/+|\/+$/g, "");
    if (key === undefined || key === "") {
      throw new BadRequestError(
        "Name the GitLab project by its id or its path",
      );
    }
    try {
      return this.repositoryOf(
        await this.client.getProject(
          this.gitlab.baseUrlOf(account),
          token,
          key,
        ),
      );
    } catch {
      throw new ForbiddenError(
        "The GitLab account's token does not reach that project",
      );
    }
  }

  /**
   * The account's token, for the connected repository's host alone.
   */
  public async mintGitToken(input: {
    row: ProjectRepository;
    write: boolean;
  }): Promise<CodeForgeGitToken> {
    const account = await this.accountOf(input.row);
    if (
      account.expiresAt &&
      Date.parse(account.expiresAt) <= this.dateTime.nowMillis()
    ) {
      throw new ForbiddenError(
        `The GitLab account "${account.name}"'s token expired: rotate it`,
      );
    }
    const token = await this.tokenOf(account);
    const host = new URL(input.row.baseUrl).host;
    const username =
      typeof account.config.username === "string" && account.config.username
        ? account.config.username
        : "lore";
    return {
      provider: "gitlab",
      host,
      username: "oauth2",
      token,
      expiresAt: this.renewBy(account.expiresAt),
      botName: username,
      botEmail: `${username}@noreply.${new URL(input.row.baseUrl).hostname}`,
      cliEnv: {
        GITLAB_TOKEN: token,
        GITLAB_HOST: input.row.baseUrl,
      },
    };
  }

  public async getPullRequest(
    row: ProjectRepository,
    number: number,
  ): Promise<CodeForgePullRequest | undefined> {
    const account = await this.accountOf(row);
    const mr = await this.client.getMergeRequest(
      row.baseUrl,
      await this.tokenOf(account),
      row.repositoryId,
      number,
    );
    if (!mr) return undefined;
    return {
      externalId: mr.id,
      number: mr.iid,
      title: mr.title,
      url: mr.webUrl,
      state:
        mr.state === "merged"
          ? "merged"
          : mr.state === "closed" || mr.state === "locked"
            ? "closed"
            : mr.draft
              ? "draft"
              : "open",
      headRef: mr.sourceBranch,
      headSha: mr.sha,
      baseRef: mr.targetBranch,
      ...(mr.authorUsername ? { authorLogin: mr.authorUsername } : {}),
    };
  }

  public async checkPullRequest(
    row: ProjectRepository,
    number: number,
  ): Promise<CodeForgePullRequestCheck> {
    const account = await this.accountOf(row);
    const token = await this.tokenOf(account);
    const mr = await this.client.getMergeRequest(
      row.baseUrl,
      token,
      row.repositoryId,
      number,
    );
    if (!mr) {
      throw new BadRequestError(
        `No merge request !${number} on ${row.fullPath}`,
      );
    }
    const level = mr.authorId
      ? await this.client.accessLevel(
          row.baseUrl,
          token,
          row.repositoryId,
          mr.authorId,
        )
      : 0;
    return {
      trusted: level >= GitLabCodeForgeProvider.DEVELOPER,
      fork:
        mr.sourceProjectId !== undefined &&
        mr.sourceProjectId !== row.repositoryId,
      ref: `merge-requests/${number}/head`,
      authorPermission: GitLabCodeForgeProvider.permissionOf(level),
    };
  }

  /**
   * When a job's copy of the token is renewed: within the hour, or at the
   * token's own expiry when that comes first.
   */
  protected renewBy(expiresAt: string | undefined): string {
    const soon = this.dateTime.nowMillis() + GitLabCodeForgeProvider.RENEW_MS;
    const own = expiresAt ? Date.parse(expiresAt) : Number.NaN;
    return new Date(Number.isNaN(own) ? soon : Math.min(soon, own))
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
  }

  /**
   * A GitLab access level as GitHub's words for it, so the trust rules read
   * one vocabulary.
   */
  public static permissionOf(level: number): string {
    if (level >= 50) return "admin";
    if (level >= 40) return "maintain";
    if (level >= 30) return "write";
    if (level >= 20) return "triage";
    if (level > 0) return "read";
    return "none";
  }

  /**
   * `X-Gitlab-Token` against the connection's stored SHA-256, in constant
   * time over the digests.
   */
  public async verifyWebhook(input: CodeForgeWebhookInput): Promise<boolean> {
    const token = input.headers["x-gitlab-token"];
    const expected = input.row?.webhookSecretHash;
    if (!token || !expected) return false;
    const actual = await GitLabCodeForgeProvider.hash(token);
    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < actual.length; i++) {
      diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    return diff === 0;
  }

  /**
   * The hex SHA-256 a webhook secret is kept as.
   */
  public static async hash(secret: string): Promise<string> {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(secret),
    );
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  /**
   * The code account a connection names, while its project may still use
   * it, or the refusal saying why not.
   */
  public async accountOf(row: ProjectRepository): Promise<Account> {
    if (!row.codeAccountId) {
      throw new BadRequestError(
        `${row.fullPath} names no GitLab account: connect it again`,
      );
    }
    const refusal = await this.service.refusalFor(
      row.projectId,
      { id: row.codeAccountId },
      CODE_CAPABILITY,
    );
    if (refusal) throw new ForbiddenError(refusal);
    return await this.service.get(row.codeAccountId);
  }

  public async tokenOf(account: Account): Promise<string> {
    if (account.provider !== GitLabCodeAccounts.PROVIDER) {
      throw new BadRequestError(`"${account.name}" is not a GitLab account`);
    }
    const token = await this.service.secretOf(account);
    if (!token) {
      throw new BadRequestError(`"${account.name}" holds no token`);
    }
    return token;
  }

  protected repositoryOf(project: GitLabProject): CodeForgeRepository {
    return {
      id: project.id,
      fullPath: project.fullPath,
      owner: project.namespace,
      name: project.path,
      defaultBranch: project.defaultBranch,
      private: project.private,
      push: (project.accessLevel ?? 0) >= GitLabCodeForgeProvider.DEVELOPER,
      webUrl: project.webUrl,
    };
  }
}
