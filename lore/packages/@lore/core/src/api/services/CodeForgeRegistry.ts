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
   * How a sentence names it ("GitHub", "GitLab", "Lore").
   */
  label: string;
  /**
   * Whether connecting a repository on this forge requires an external code
   * account (`true` by default; `false` for Lore-hosted repositories, #Q5378).
   */
  requiresAccount?: boolean;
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
   * Account-less repository listing for a forge with `requiresAccount: false`
   * (such as Lore Git, #Q5378).
   */
  listProjectRepositories?: (
    projectId: number,
    options?: { search?: string; limit?: number; baseUrl?: string },
  ) => Promise<CodeForgeRepository[]>;
  /**
   * Account-less single-repository lookup for a forge with
   * `requiresAccount: false` (#Q5378).
   */
  getProjectRepository?: (
    projectId: number,
    ref: { id?: number; fullPath?: string },
    options?: { baseUrl?: string },
  ) => Promise<CodeForgeRepository>;
  /**
   * A short-lived credential for a job working on the connected repository,
   * forge neutral (#E205's `/git-token`): read only or read-write.
   */
  mintGitToken: (input: {
    row: ProjectRepository;
    write: boolean;
    job?: { id: string; userId?: string };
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
   * The ref that fetches a pull request's head on this forge.
   */
  pullRequestRef: (number: number) => string;
  /**
   * Whether a delivery is the forge's, for the repository it names: a
   * signature (GitHub's HMAC) or a token (GitLab's `X-Gitlab-Token`). Never
   * parses the body before this answers true.
   */
  verifyWebhook: (input: CodeForgeWebhookInput) => Promise<boolean>;
  /**
   * Whether the pull request lander runs on this forge (#Q5369). Forges that
   * do not implement landing yet leave this false or unset so hourly
   * reconciliation and sweeps skip them cleanly while direct lander calls
   * refuse.
   */
  supportsLanding?: boolean;
  /**
   * Lists pull requests of the connected repository.
   */
  listPullRequests?: (
    row: ProjectRepository,
    options?: { state?: "open" | "closed" | "all"; limit?: number },
  ) => Promise<CodeForgePullRequest[]>;
  /**
   * Lists file paths touched by a pull request (including previous paths on
   * renames), for guards such as `.github/workflows/*` (#Q5413). Omitted on
   * forges where no landing guard needs it.
   */
  listPullRequestFiles?: (
    row: ProjectRepository,
    number: number,
  ) => Promise<string[]>;
  /**
   * Whether the connected repository's credentials can push and merge edits to
   * `.github/workflows/*` (#Q5570). Omitted or `true` means workflow edits are
   * permitted; `false` means the forge refuses them (for example a GitHub App
   * installation that has not approved `workflows: "write"` yet).
   */
  canWriteWorkflows?: (row: ProjectRepository) => Promise<boolean>;
  /**
   * Compares `head` against `base` (commits ahead and behind).
   */
  compareCommits?: (
    row: ProjectRepository,
    base: string,
    head: string,
  ) => Promise<CodeForgeCompareResult>;
  /**
   * Merges a pull request at `sha` (rebase by default). Returns `{ status:
   * "queue" }` when a repository's merge queue refuses a direct merge, and
   * `{ status: "refused" }` on other merge refusals.
   */
  mergePullRequest?: (
    row: ProjectRepository,
    number: number,
    options: { sha: string; method?: "rebase" | "squash" | "merge" },
  ) => Promise<CodeForgeMergeResult>;
  /**
   * Posts a comment on a pull request.
   */
  commentOnPullRequest?: (
    row: ProjectRepository,
    number: number,
    body: string,
  ) => Promise<void>;
  /**
   * Closes a pull request without merging it.
   */
  closePullRequest?: (row: ProjectRepository, number: number) => Promise<void>;
  /**
   * Deletes a branch on the connected repository. Callers guard the branch
   * pattern (`lore/*`, never `lore/land`). Already-deleted branches succeed.
   */
  deleteBranch?: (row: ProjectRepository, branch: string) => Promise<void>;
  /**
   * Turns on the forge's native auto-merge (rebase) for a pull request.
   * Omitted on forges without auto-merge.
   */
  enableAutoMerge?: (
    row: ProjectRepository,
    number: number,
  ) => Promise<CodeForgeAutoMergeResult>;
  /**
   * Reads a commit's checks as a normalized snapshot for
   * `PullRequestStateService.refreshChecks`. Omitted on forges whose checks
   * are pushed or native. Returns undefined when nothing was readable.
   */
  refreshChecks?: (
    row: ProjectRepository,
    headSha: string,
  ) => Promise<CodeForgeChecksSnapshot | undefined>;
  /**
   * Whether the connected repository has at least one enabled `pull_request`
   * Lore CI pipeline (#Q5505, #Q5509), used by built-in prompt rendering.
   */
  hasCiPipelines?: (row: ProjectRepository) => Promise<boolean>;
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
  authorExternalId?: number;
  mergeableState?: string;
  checks?: "none" | "pending" | "passing" | "failing";
  review?: "none" | "requested" | "approved" | "changes_requested";
  autoMerge?: boolean;
  fork?: boolean;
  updatedAt?: string;
  mergedAt?: string;
  closedAt?: string;
  body?: string;
}

export interface CodeForgeCompareResult {
  aheadBy: number;
  behindBy: number;
  /**
   * Git tree SHA of `base` (the default branch tip), when the forge reports it.
   */
  baseTreeSha?: string;
  /**
   * Git tree SHA of `head`, when the forge reports it.
   */
  headTreeSha?: string;
  /**
   * Git tree SHA of the merge-base commit between `base` and `head`, when the
   * forge reports it.
   */
  mergeBaseTreeSha?: string;
}

export type CodeForgeMergeResult =
  | { status: "merged"; sha?: string }
  | { status: "queue" }
  | { status: "refused"; reason?: string };

export type CodeForgeAutoMergeResult =
  | { enabled: true }
  | { enabled: false; refusal: string };

export interface CodeForgeChecksSnapshot {
  suites: Record<string, string>;
  statuses: Record<string, string>;
  failingChecks: Array<{
    id: number;
    name: string;
    url?: string;
  }>;
}

export interface CodeForgeWebhookInput {
  headers: Record<string, string | undefined>;
  body: string;
  row?: ProjectRepository;
}
