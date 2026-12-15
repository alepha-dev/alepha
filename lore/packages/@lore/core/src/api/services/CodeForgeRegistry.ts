import { BadRequestError } from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import type { CodeProvider } from "../schemas/codeProviderSchema.ts";

/**
 * The forges a project's repository may live on (#E208), each behind one
 * interface, so core never branches on GitHub or GitLab where a forge only
 * differs by its API: GitHub (`GitHubCodeForgeProvider`, an App
 * installation) and GitLab (`GitLabCodeForgeProvider`, a token, gitlab.com or
 * self-hosted) register here, as the `code` account providers register with
 * `AccountProviderRegistry`.
 *
 * What a forge does at its own pace (the GitHub App's install flow, the
 * GitLab webhook secret) stays in its own services: this is what every
 * caller asks of any forge.
 */
export class CodeForgeRegistry {
  protected readonly forges = new Map<CodeProvider, CodeForgeProvider>();

  public register(forge: CodeForgeProvider): void {
    this.forges.set(forge.id, forge);
  }

  public get(id: string): CodeForgeProvider | undefined {
    return this.forges.get(id as CodeProvider);
  }

  public list(): CodeForgeProvider[] {
    return [...this.forges.values()];
  }

  /**
   * The forge of this id, or the 400 naming the ones there are.
   */
  public require(id: string): CodeForgeProvider {
    const forge = this.get(id);
    if (!forge) {
      const known = [...this.forges.keys()];
      throw new BadRequestError(
        `Unknown forge "${id}"${known.length ? `: expected one of ${known.join(", ")}` : ""}`,
      );
    }
    return forge;
  }
}

/**
 * One forge, as Lore uses it once a `code` account reaches it.
 */
export interface CodeForgeProvider {
  /**
   * The account provider id and the rows' `codeProvider`.
   */
  id: CodeProvider;
  /**
   * How a sentence names it ("GitHub", "GitLab").
   */
  label: string;
  /**
   * The repositories the account reaches, that a project may connect: at
   * most `limit`, those it can push to first.
   */
  listRepositories: (
    account: Account,
    options?: { search?: string; limit?: number },
  ) => Promise<CodeForgeRepository[]>;
  /**
   * One repository the account reaches, by its id or its full path, or the
   * 403 saying it does not.
   */
  getRepository: (
    account: Account,
    ref: { id?: number; fullPath?: string },
  ) => Promise<CodeForgeRepository>;
  /**
   * A short-lived credential for a job working on the connected repository,
   * forge neutral (#E205's `/git-token`): read only or read-write.
   */
  mintGitToken: (input: {
    row: ProjectRepository;
    write: boolean;
  }) => Promise<CodeForgeGitToken>;
  /**
   * A pull request (a merge request) as the forge answers it now, or
   * undefined when it has none of that number.
   */
  getPullRequest: (
    row: ProjectRepository,
    number: number,
  ) => Promise<CodeForgePullRequest | undefined>;
  /**
   * Server-side checks before a job works a pull request: whether its
   * author may write to the repository (a job never runs an outsider's code
   * untrusted), whether it comes from a fork, and the ref that fetches its
   * head (`pull/<n>/head`, `merge-requests/<iid>/head`).
   */
  checkPullRequest: (
    row: ProjectRepository,
    number: number,
  ) => Promise<CodeForgePullRequestCheck>;
  /**
   * The ref that fetches a pull request's head on this forge.
   */
  pullRequestRef: (number: number) => string;
  /**
   * Whether a delivery is the forge's, for the repository it names: a
   * signature (GitHub's HMAC) or a token (GitLab's `X-Gitlab-Token`). Never
   * parses the body before this answers true.
   */
  verifyWebhook: (input: CodeForgeWebhookInput) => Promise<boolean>;
}

export interface CodeForgeRepository {
  id: number;
  /**
   * `owner/name`, or a GitLab `group/subgroup/project`.
   */
  fullPath: string;
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
  /**
   * Whether the account can push to it: only those are connected.
   */
  push: boolean;
  webUrl: string;
}

/**
 * The forge-neutral credential `/api/machines/commands/:id/git-token`
 * answers.
 */
export interface CodeForgeGitToken {
  provider: CodeProvider;
  host: string;
  username: string;
  token: string;
  expiresAt?: string;
  botName: string;
  botEmail: string;
  cliEnv: Record<string, string>;
}

export interface CodeForgePullRequest {
  externalId: number;
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "merged" | "closed";
  headRef: string;
  headSha: string;
  baseRef: string;
  authorLogin?: string;
}

export interface CodeForgePullRequestCheck {
  /**
   * The author can write to the repository (`write` or more on GitHub,
   * `access_level >= 30` on GitLab).
   */
  trusted: boolean;
  fork: boolean;
  ref: string;
  authorPermission?: string;
}

export interface CodeForgeWebhookInput {
  headers: Record<string, string | undefined>;
  body: string;
  row?: ProjectRepository;
}
