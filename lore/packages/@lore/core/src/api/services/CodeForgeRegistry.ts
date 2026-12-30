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
   * Whether a delivery is the forge's, for the repository it names: a
   * signature (GitHub's HMAC) or a token (GitLab's `X-Gitlab-Token`). Never
   * parses the body before this answers true.
   */
  verifyWebhook: (input: CodeForgeWebhookInput) => Promise<boolean>;
  /**
   * Compares `head` against `base` (commits ahead and behind). A `head` the
   * repository does not have is a 404; any other error means the forge did
   * not answer (#Q6371). Left out by a forge that cannot compare.
   */
  compareCommits?: (
    row: ProjectRepository,
    base: string,
    head: string,
  ) => Promise<CodeForgeCompareResult>;
  /**
   * Deletes a branch on the connected repository. Callers guard the branch
   * pattern (`lore/*`, never `lore/land`). Already-deleted branches succeed.
   */
  deleteBranch?: (row: ProjectRepository, branch: string) => Promise<void>;
  /**
   * Whether the connected repository has at least one enabled `pull_request`
   * Lore CI pipeline (#Q5505, #Q5509), used by built-in prompt rendering.
   */
  hasCiPipelines?: (row: ProjectRepository) => Promise<boolean>;
  /**
   * The commit sha a branch of the connected repository points at, or
   * undefined when the branch does not exist (#Q5850: Move to Lore reads
   * the external default branch's tip).
   */
  branchHead?: (
    row: ProjectRepository,
    branch: string,
  ) => Promise<string | undefined>;
  /**
   * Whether the project's own repository on this forge holds `sha` on its
   * default branch (#Q5850): an account-less forge, which answers for a
   * project with no connection yet.
   */
  holdsCommit?: (projectId: number, sha: string) => Promise<boolean>;
  /**
   * How the project's code is run (#Q5851): `setup`, `verify`, `cache`, from
   * the default branch's `lore.json`, else detected (#Q6183), `setup` from
   * the lockfile at `at` (a branch, tag or commit; of several, the first
   * that exists). Only the forge that hosts
   * the repository answers (Lore Git); an external forge says nothing.
   */
  projectConfig?: (
    projectId: number,
    at?: string | string[],
  ) => Promise<CodeForgeProjectConfig>;
}

export interface CodeForgeProjectConfig {
  setup?: string;
  verify?: string;
  /**
   * How long the check may take when it is several jobs (#Q6588).
   */
  verifyMinutes?: number;
  cache?: string[];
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
  /**
   * Every commit `head` has and `base` lacks. Absent when the
   * forge does not report them, or lists only a part of them.
   */
  aheadCommits?: Array<{ sha: string; message: string }>;
}

export interface CodeForgeWebhookInput {
  headers: Record<string, string | undefined>;
  body: string;
  row?: ProjectRepository;
}
