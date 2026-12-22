import { $inject, AlephaError } from "alepha";
import {
  BadRequestError,
  ForbiddenError,
  HttpError,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequestsError,
} from "alepha/server";

import { GitHubAppJwt } from "./GitHubAppJwt.ts";
import { GitHubAppService } from "./GitHubAppService.ts";
import { GitHubTransport } from "./GitHubTransport.ts";

/**
 * Who a call is made as: the App itself (a JWT), one installation token, a
 * member's user token from the install callback, or nobody.
 */
export type GitHubAuth =
  | { as: "app" }
  | { as: "token"; token: string }
  | { as: "none" };

/**
 * A repository as Lore keeps it.
 */
export interface GitHubRepository {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  /**
   * Whether the caller may push, when a user token listed it: GitHub's
   * `permissions.push`. Undefined on an installation token's listing.
   */
  push?: boolean;
}

/**
 * GitHub's own answer, with the parsed body.
 */
export interface GitHubAnswer<T = any> {
  status: number;
  data: T;
  headers: Record<string, string>;
}

/**
 * The calls Lore makes to GitHub as the instance's App (#Q4363, epic #E177):
 * a typed `fetch` wrapper over {@link GitHubTransport}, no SDK.
 *
 * Every call carries `X-GitHub-Api-Version`; the rate-limit headers of the
 * last answer are kept on {@link rateLimit}; an error becomes a Lore error
 * whose message is GitHub's (capped) and never a token. A revoked
 * installation or a repository it no longer holds is a 404 that says so,
 * never a 500.
 *
 * Tokens are the caller's: {@link GitHubTokenService} mints and caches the
 * installation ones, the install callback holds its user token for one
 * call.
 */
export class GitHubClient {
  protected readonly apps = $inject(GitHubAppService);
  protected readonly jwt = $inject(GitHubAppJwt);
  protected readonly transport = $inject(GitHubTransport);

  /**
   * What GitHub's last answer said of the rate limit: requests left, and
   * when the window resets (epoch seconds).
   */
  public rateLimit: { remaining?: number; reset?: number } = {};

  async request<T = any>(
    method: string,
    path: string,
    options: {
      auth: GitHubAuth;
      body?: unknown;
      query?: Record<string, string | number | undefined>;
      base?: string;
      accept?: string;
      /**
       * Reads the answer's body in place of `JSON.parse`, for a list whose
       * integers can pass 2^53.
       */
      parse?: (body: string) => unknown;
    },
  ): Promise<GitHubAnswer<T>> {
    const url = new URL(`${options.base ?? GitHubAppService.API_BASE}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers = this.apps.headers({
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...(options.accept ? { accept: options.accept } : {}),
    });
    const authorization = await this.authorization(options.auth);
    if (authorization) headers.authorization = authorization;
    const response = await this.transport.send({
      method,
      url: url.toString(),
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
    this.readRateLimit(response.headers);
    const data =
      options.parse && response.status < 400
        ? this.parse(response.body, options.parse)
        : this.parse(response.body);
    if (response.status >= 400) {
      throw this.error(response.status, data, response.headers);
    }
    return {
      status: response.status,
      data: data as T,
      headers: response.headers,
    };
  }

  // ---- installations ----------------------------------------------------

  async createInstallationToken(
    installationId: number,
    body: { repository_ids?: number[]; permissions: Record<string, string> },
  ): Promise<{
    token: string;
    expiresAt: string;
    permissions: Record<string, string>;
    workflowsDropped?: boolean;
  }> {
    try {
      const answer = await this.request<{
        token: string;
        expires_at: string;
        permissions: Record<string, string>;
      }>("POST", `/app/installations/${installationId}/access_tokens`, {
        auth: { as: "app" },
        body,
      });
      return {
        token: answer.data.token,
        expiresAt: answer.data.expires_at,
        permissions: answer.data.permissions ?? {},
      };
    } catch (error) {
      // Backward compatibility for installations that have not re-approved
      // `workflows: "write"` yet (#Q5570): retry without `workflows` on 422 so
      // non-workflow jobs and merges keep working.
      if (
        error instanceof HttpError &&
        error.status === 422 &&
        body.permissions.workflows
      ) {
        const { workflows: _workflows, ...fallbackPermissions } =
          body.permissions;
        try {
          const fallback = await this.request<{
            token: string;
            expires_at: string;
            permissions: Record<string, string>;
          }>("POST", `/app/installations/${installationId}/access_tokens`, {
            auth: { as: "app" },
            body: { ...body, permissions: fallbackPermissions },
          });
          return {
            token: fallback.data.token,
            expiresAt: fallback.data.expires_at,
            permissions: fallback.data.permissions ?? {},
            workflowsDropped: true,
          };
        } catch (retryError) {
          throw this.installationError(retryError);
        }
      }
      throw this.installationError(error);
    }
  }

  /**
   * The App as GitHub has it (#Q4561): who owns it, a user or an
   * organization, which decides where its settings page lives; and its slug,
   * name and page, which follow a rename on GitHub (#Q5146).
   */
  async getApp(): Promise<{
    slug?: string;
    name?: string;
    htmlUrl?: string;
    ownerLogin?: string;
    ownerType?: string;
  }> {
    const answer = await this.request("GET", "/app", { auth: { as: "app" } });
    return {
      slug: this.text(answer.data?.slug, 100) || undefined,
      name: this.text(answer.data?.name, 100) || undefined,
      htmlUrl: this.text(answer.data?.html_url, 512) || undefined,
      ownerLogin: this.text(answer.data?.owner?.login, 100) || undefined,
      ownerType: this.text(answer.data?.owner?.type, 32) || undefined,
    };
  }

  async getInstallation(installationId: number): Promise<{
    id: number;
    account?: string;
    suspended: boolean;
    permissions?: Record<string, string>;
  }> {
    try {
      const answer = await this.request(
        "GET",
        `/app/installations/${installationId}`,
        {
          auth: { as: "app" },
        },
      );
      const rawPermissions = answer.data?.permissions;
      const permissions =
        rawPermissions &&
        typeof rawPermissions === "object" &&
        !Array.isArray(rawPermissions)
          ? Object.fromEntries(
              Object.entries(rawPermissions as Record<string, unknown>).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string",
              ),
            )
          : undefined;
      return {
        id: Number(answer.data.id),
        account: this.text(answer.data.account?.login, 100) || undefined,
        suspended: Boolean(answer.data.suspended_at),
        ...(permissions && Object.keys(permissions).length > 0
          ? { permissions }
          : {}),
      };
    } catch (error) {
      throw this.installationError(error);
    }
  }

  /**
   * The repositories an installation token reaches.
   */
  async listInstallationRepositories(
    token: string,
  ): Promise<GitHubRepository[]> {
    return await this.pages(
      "/installation/repositories",
      { as: "token", token },
      (data) => (data.repositories ?? []).map((r: any) => this.repository(r)),
    );
  }

  /**
   * The installations of this App that the user behind `userToken` can
   * reach (#Q4651): where a member whose organization already has the App
   * installed picks a repository from.
   */
  async listUserInstallations(
    userToken: string,
    limit = 1000,
  ): Promise<number[]> {
    const ids = await this.pages<number>(
      "/user/installations",
      { as: "token", token: userToken },
      (data) =>
        (data.installations ?? []).map((it: any) => Number(it?.id) || 0),
      {},
      limit,
    );
    return ids.filter((id) => id > 0);
  }

  /**
   * The repositories of an installation that the user behind `userToken`
   * can reach (#Q4362): the proof the member picks one they can reach.
   */
  async listUserInstallationRepositories(
    userToken: string,
    installationId: number,
    limit = 1000,
  ): Promise<GitHubRepository[]> {
    return await this.pages(
      `/user/installations/${installationId}/repositories`,
      { as: "token", token: userToken },
      (data) => (data.repositories ?? []).map((r: any) => this.repository(r)),
      {},
      limit,
    );
  }

  /**
   * Exchanges the user code of the install callback for a user token
   * (#Q4362), with the App's client id and secret. The token is the
   * caller's, for one call.
   */
  async exchangeUserCode(
    code: string,
  ): Promise<{ token: string; userId?: number }> {
    const app = await this.apps.require();
    const answer = await this.request<{
      access_token?: string;
      error?: string;
    }>("POST", "/login/oauth/access_token", {
      auth: { as: "none" },
      base: "https://github.com",
      accept: "application/json",
      body: {
        client_id: app.clientId,
        client_secret: app.clientSecret,
        code,
      },
    });
    const token = answer.data.access_token;
    if (!token) {
      throw new BadRequestError(
        "GitHub refused the authorization code: install again from Lore",
      );
    }
    let userId: number | undefined;
    try {
      const user = await this.request("GET", "/user", {
        auth: { as: "token", token },
      });
      userId = Number(user.data.id) || undefined;
    } catch {
      userId = undefined;
    }
    return { token, userId };
  }

  // ---- repositories -----------------------------------------------------

  async getRepository(
    token: string,
    repositoryId: number,
  ): Promise<GitHubRepository> {
    const answer = await this.request("GET", `/repositories/${repositoryId}`, {
      auth: { as: "token", token },
    });
    return this.repository(answer.data);
  }

  async listPullRequests(
    token: string,
    repo: { owner: string; name: string },
    query: {
      state: "open" | "closed" | "all";
      sort?: string;
      direction?: string;
    },
    limit = 100,
  ): Promise<any[]> {
    return await this.pages(
      `/repos/${this.slug(repo)}/pulls`,
      { as: "token", token },
      (data) => (Array.isArray(data) ? data : []),
      { ...query },
      limit,
    );
  }

  async getPullRequest(
    token: string,
    repo: { owner: string; name: string },
    number: number,
  ): Promise<any> {
    return (
      await this.request("GET", `/repos/${this.slug(repo)}/pulls/${number}`, {
        auth: { as: "token", token },
      })
    ).data;
  }

  /**
   * Files changed by a pull request (#Q5413): up to GitHub's 3,000-file cap.
   */
  async listPullRequestFiles(
    token: string,
    repo: { owner: string; name: string },
    number: number,
    limit = 3000,
  ): Promise<any[]> {
    return await this.pages(
      `/repos/${this.slug(repo)}/pulls/${number}/files`,
      { as: "token", token },
      (data) => (Array.isArray(data) ? data : []),
      {},
      limit,
    );
  }

  /**
   * How `head` stands against `base` (#Q5207, #Q5533): GitHub's `ahead_by`
   * and `behind_by`, plus the tree SHAs of `base`, `head` and their
   * merge-base so the lander can tell a ghost rebase-merge (same tree as the
   * default branch tip) from a head genuinely behind `base`. The commits
   * ahead come with it, unless GitHub cut the list (#Q6062).
   */
  async compareCommits(
    token: string,
    repo: { owner: string; name: string },
    base: string,
    head: string,
  ): Promise<{
    aheadBy: number;
    behindBy: number;
    baseTreeSha?: string;
    headTreeSha?: string;
    mergeBaseTreeSha?: string;
    aheadCommits?: Array<{ sha: string; message: string }>;
  }> {
    const data = (
      await this.request(
        "GET",
        `/repos/${this.slug(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
        { auth: { as: "token", token } },
      )
    ).data as {
      ahead_by?: number;
      behind_by?: number;
      base_commit?: { commit?: { tree?: { sha?: string } } };
      merge_base_commit?: { commit?: { tree?: { sha?: string } } };
      commits?: Array<{
        sha?: string;
        commit?: { message?: string; tree?: { sha?: string } };
      }>;
    };
    const aheadBy = data?.ahead_by ?? 0;
    const behindBy = data?.behind_by ?? 0;
    const baseTreeSha =
      typeof data?.base_commit?.commit?.tree?.sha === "string"
        ? data.base_commit.commit.tree.sha
        : undefined;
    const mergeBaseTreeSha =
      typeof data?.merge_base_commit?.commit?.tree?.sha === "string"
        ? data.merge_base_commit.commit.tree.sha
        : undefined;
    const commits = Array.isArray(data?.commits) ? data.commits : [];
    const tip = commits.length > 0 ? commits[commits.length - 1] : undefined;
    let headTreeSha =
      tip &&
      (tip.sha === head || (aheadBy > 0 && commits.length >= aheadBy)) &&
      typeof tip.commit?.tree?.sha === "string"
        ? tip.commit.tree.sha
        : undefined;
    // GitHub caps `commits` at 250 in compare responses; fall back to reading
    // the head commit directly only when diverged and the tip was truncated.
    if (!headTreeSha && behindBy > 0 && aheadBy > 0 && baseTreeSha) {
      try {
        const commit = (
          await this.request<{ commit?: { tree?: { sha?: string } } }>(
            "GET",
            `/repos/${this.slug(repo)}/commits/${encodeURIComponent(head)}`,
            { auth: { as: "token", token } },
          )
        ).data;
        if (typeof commit?.commit?.tree?.sha === "string") {
          headTreeSha = commit.commit.tree.sha;
        }
      } catch {
        // Leave headTreeSha undefined: caller treats the comparison as behindBase.
      }
    }
    return {
      aheadBy,
      behindBy,
      ...(baseTreeSha ? { baseTreeSha } : {}),
      ...(headTreeSha ? { headTreeSha } : {}),
      ...(mergeBaseTreeSha ? { mergeBaseTreeSha } : {}),
      ...(Array.isArray(data?.commits) && commits.length >= aheadBy
        ? {
            aheadCommits: commits.map((it) => ({
              sha: it.sha ?? "",
              message: it.commit?.message ?? "",
            })),
          }
        : {}),
    };
  }

  /**
   * Merges a pull request (#Q4690), as a rebase by default. `sha` is the
   * head the caller checked: GitHub refuses the merge (409) when the branch
   * moved since, so a push made after the checks went green never lands
   * unchecked.
   */
  async mergePullRequest(
    token: string,
    repo: { owner: string; name: string },
    number: number,
    body: { sha: string; merge_method?: "rebase" | "squash" | "merge" },
  ): Promise<{ merged: boolean; sha?: string }> {
    const answer = await this.request(
      "PUT",
      `/repos/${this.slug(repo)}/pulls/${number}/merge`,
      {
        auth: { as: "token", token },
        body: { merge_method: "rebase", ...body },
      },
    );
    return {
      merged: answer.data?.merged === true,
      ...(typeof answer.data?.sha === "string" ? { sha: answer.data.sha } : {}),
    };
  }

  /**
   * Comments on a pull request (#Q5106): the conversation of a pull request
   * is its issue's.
   */
  async commentOnPullRequest(
    token: string,
    repo: { owner: string; name: string },
    number: number,
    body: string,
  ): Promise<void> {
    await this.request(
      "POST",
      `/repos/${this.slug(repo)}/issues/${number}/comments`,
      { auth: { as: "token", token }, body: { body } },
    );
  }

  /**
   * Closes a pull request unmerged (#Q5106).
   */
  async closePullRequest(
    token: string,
    repo: { owner: string; name: string },
    number: number,
  ): Promise<void> {
    await this.request("PATCH", `/repos/${this.slug(repo)}/pulls/${number}`, {
      auth: { as: "token", token },
      body: { state: "closed" },
    });
  }

  /**
   * The sha `branch` points at (#Q5850), or undefined when GitHub has no
   * such branch.
   */
  async branchHead(
    token: string,
    repo: { owner: string; name: string },
    branch: string,
  ): Promise<string | undefined> {
    const ref = branch.split("/").map(encodeURIComponent).join("/");
    try {
      const data = (
        await this.request("GET", `/repos/${this.slug(repo)}/branches/${ref}`, {
          auth: { as: "token", token },
        })
      ).data as { commit?: { sha?: unknown } };
      return typeof data?.commit?.sha === "string"
        ? data.commit.sha
        : undefined;
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined;
      throw error;
    }
  }

  /**
   * Deletes a job's branch (#Q5106): a `lore/*` branch only, never another,
   * and never `lore/land` (the landing job's, which the caller keeps while a
   * batch is open). A branch already gone is not an error.
   */
  async deleteBranch(
    token: string,
    repo: { owner: string; name: string },
    branch: string,
  ): Promise<void> {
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
    const ref = branch.split("/").map(encodeURIComponent).join("/");
    try {
      await this.request(
        "DELETE",
        `/repos/${this.slug(repo)}/git/refs/heads/${ref}`,
        { auth: { as: "token", token } },
      );
    } catch (error) {
      // 422 "Reference does not exist", or a 404: already deleted.
      if (
        error instanceof HttpError &&
        (error.status === 404 || error.status === 422)
      ) {
        return;
      }
      throw error;
    }
  }

  /**
   * Turns on auto-merge with the rebase method (#Q5106): GraphQL only, with
   * the pull request's node id read from GitHub now, since the row keeps
   * none. GitHub's refusal (auto-merge off in the repository's settings, a
   * plan without it, a pull request already clean) is answered, never
   * thrown away: the caller decides what it means.
   */
  async enableAutoMerge(
    token: string,
    repo: { owner: string; name: string },
    number: number,
  ): Promise<{ enabled: true } | { enabled: false; refusal: string }> {
    const pull = await this.getPullRequest(token, repo, number);
    const nodeId = this.text(pull?.node_id, 200);
    if (!nodeId) {
      return {
        enabled: false,
        refusal: `GitHub did not give pull request #${number}'s node id`,
      };
    }
    const answer = await this.request<{
      data?: unknown;
      errors?: Array<{ message?: string }>;
    }>("POST", "/graphql", {
      auth: { as: "token", token },
      body: {
        query:
          "mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: REBASE }) { pullRequest { number } } }",
        variables: { id: nodeId },
      },
    });
    const errors = answer.data?.errors ?? [];
    if (errors.length > 0) {
      return {
        enabled: false,
        refusal:
          errors
            .map((it) => this.text(it?.message, 300))
            .filter(Boolean)
            .join("; ") || "GitHub refused auto-merge",
      };
    }
    return { enabled: true };
  }

  async listCheckRuns(
    token: string,
    repo: { owner: string; name: string },
    ref: string,
  ): Promise<any[]> {
    return await this.pages(
      `/repos/${this.slug(repo)}/commits/${encodeURIComponent(ref)}/check-runs`,
      { as: "token", token },
      (data) => data.check_runs ?? [],
    );
  }

  async listCheckSuites(
    token: string,
    repo: { owner: string; name: string },
    ref: string,
  ): Promise<any[]> {
    return await this.pages(
      `/repos/${this.slug(repo)}/commits/${encodeURIComponent(ref)}/check-suites`,
      { as: "token", token },
      (data) => data.check_suites ?? [],
    );
  }

  async listCommitStatuses(
    token: string,
    repo: { owner: string; name: string },
    ref: string,
  ): Promise<any[]> {
    return await this.pages(
      `/repos/${this.slug(repo)}/commits/${encodeURIComponent(ref)}/statuses`,
      { as: "token", token },
      (data) => (Array.isArray(data) ? data : []),
    );
  }

  // ---- workflows --------------------------------------------------------

  async listWorkflows(
    token: string,
    repo: { owner: string; name: string },
  ): Promise<any[]> {
    return await this.pages(
      `/repos/${this.slug(repo)}/actions/workflows`,
      { as: "token", token },
      (data) => data.workflows ?? [],
    );
  }

  /**
   * A file's text at a ref, or undefined when it is not there.
   */
  async getFileText(
    token: string,
    repo: { owner: string; name: string },
    path: string,
    ref?: string,
  ): Promise<string | undefined> {
    try {
      const answer = await this.request(
        "GET",
        `/repos/${this.slug(repo)}/contents/${path.split("/").map(encodeURIComponent).join("/")}`,
        { auth: { as: "token", token }, query: { ref } },
      );
      if (typeof answer.data.content !== "string") return undefined;
      const binary = atob(answer.data.content.replace(/\s+/g, ""));
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined;
      throw error;
    }
  }

  /**
   * Whether `base` is in `head`'s history: GitHub's compare of the two says
   * `ahead` (head has commits base lacks) or `identical`; `behind` and
   * `diverged` are not. `undefined` when GitHub cannot say yet: a 404 for a
   * head it does not hold (a commit deployed before it was pushed). A 404
   * for a base the repository does not hold, while it holds the head, is
   * `false`. One commit per page: only the status is read.
   */
  async isAncestor(
    token: string,
    repo: { owner: string; name: string },
    base: string,
    head: string,
  ): Promise<boolean | undefined> {
    try {
      const answer = await this.request<{ status?: string }>(
        "GET",
        `/repos/${this.slug(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
        { auth: { as: "token", token }, query: { per_page: 1 } },
      );
      return (
        answer.data.status === "ahead" || answer.data.status === "identical"
      );
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
    try {
      await this.request(
        "GET",
        `/repos/${this.slug(repo)}/commits/${encodeURIComponent(head)}`,
        { auth: { as: "token", token } },
      );
      return false;
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined;
      throw error;
    }
  }

  async dispatchWorkflow(
    token: string,
    repo: { owner: string; name: string },
    workflowId: number,
    body: { ref: string; inputs?: Record<string, string> },
  ): Promise<void> {
    await this.request(
      "POST",
      `/repos/${this.slug(repo)}/actions/workflows/${workflowId}/dispatches`,
      { auth: { as: "token", token }, body },
    );
  }

  async listWorkflowRuns(
    token: string,
    repo: { owner: string; name: string },
    query: { workflowId?: number; per_page?: number } = {},
  ): Promise<any[]> {
    const path =
      query.workflowId !== undefined
        ? `/repos/${this.slug(repo)}/actions/workflows/${query.workflowId}/runs`
        : `/repos/${this.slug(repo)}/actions/runs`;
    const answer = await this.request("GET", path, {
      auth: { as: "token", token },
      query: { per_page: query.per_page ?? 20 },
    });
    return answer.data.workflow_runs ?? [];
  }

  async rerunWorkflowRun(
    token: string,
    repo: { owner: string; name: string },
    runId: number,
    failedOnly: boolean,
  ): Promise<void> {
    await this.request(
      "POST",
      `/repos/${this.slug(repo)}/actions/runs/${runId}/${failedOnly ? "rerun-failed-jobs" : "rerun"}`,
      { auth: { as: "token", token } },
    );
  }

  async cancelWorkflowRun(
    token: string,
    repo: { owner: string; name: string },
    runId: number,
  ): Promise<void> {
    await this.request(
      "POST",
      `/repos/${this.slug(repo)}/actions/runs/${runId}/cancel`,
      {
        auth: { as: "token", token },
      },
    );
  }

  // ---- the App's hook deliveries ---------------------------------------

  /**
   * One page of the App's recent deliveries, newest first, and the cursor of
   * the next one. A delivery's `id` is its exact digits: GitHub's ids pass
   * 2^53, where a JS number rounds them to another delivery (#Q5335).
   */
  async listHookDeliveries(cursor?: string): Promise<{
    deliveries: Array<{
      id: string;
      guid: string;
      status_code: number;
      delivered_at: string;
      redelivery: boolean;
    }>;
    next?: string;
  }> {
    const answer = await this.request("GET", "/app/hook/deliveries", {
      auth: { as: "app" },
      query: { per_page: 100, cursor },
      parse: GitHubClient.parseWithStringIds,
    });
    const link = answer.headers.link ?? "";
    const next = /[?&]cursor=([^&>]+)[^>]*>;\s*rel="next"/.exec(link)?.[1];
    return {
      deliveries: Array.isArray(answer.data) ? answer.data : [],
      ...(next ? { next: decodeURIComponent(next) } : {}),
    };
  }

  async redeliverHookDelivery(deliveryId: string): Promise<void> {
    if (!/^\d{1,30}$/.test(deliveryId)) {
      throw new AlephaError(
        `Not a hook delivery id: ${deliveryId.slice(0, 40)}`,
      );
    }
    await this.request("POST", `/app/hook/deliveries/${deliveryId}/attempts`, {
      auth: { as: "app" },
    });
  }

  async getUserId(login: string): Promise<number | undefined> {
    try {
      const answer = await this.request(
        "GET",
        `/users/${encodeURIComponent(login)}`,
        {
          auth: { as: "none" },
        },
      );
      return Number(answer.data.id) || undefined;
    } catch {
      return undefined;
    }
  }

  // ---- helpers ----------------------------------------------------------

  repository(data: any): GitHubRepository {
    const owner = this.text(data?.owner?.login, 100);
    const name = this.text(data?.name, 100);
    return {
      id: Number(data?.id),
      owner,
      name,
      fullName: `${owner}/${name}`,
      defaultBranch: this.text(data?.default_branch, 255) || "main",
      private: Boolean(data?.private),
      ...(typeof data?.permissions?.push === "boolean"
        ? { push: data.permissions.push }
        : {}),
    };
  }

  /**
   * A text field from GitHub, as data: a string, capped, or empty.
   */
  text(value: unknown, max: number): string {
    return typeof value === "string" ? value.slice(0, max) : "";
  }

  protected slug(repo: { owner: string; name: string }): string {
    return `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  }

  /**
   * Reads every page of a list (100 a page), up to `limit` items.
   */
  protected async pages<T>(
    path: string,
    auth: GitHubAuth,
    items: (data: any) => T[],
    query: Record<string, string | number | undefined> = {},
    limit = 1000,
  ): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; out.length < limit && page <= 20; page++) {
      const answer = await this.request("GET", path, {
        auth,
        query: { ...query, per_page: 100, page },
      });
      const batch = items(answer.data);
      out.push(...batch);
      if (batch.length < 100 || !/rel="next"/.test(answer.headers.link ?? "")) {
        break;
      }
    }
    return out.slice(0, limit);
  }

  protected async authorization(auth: GitHubAuth): Promise<string | undefined> {
    if (auth.as === "none") return undefined;
    if (auth.as === "token") return `Bearer ${auth.token}`;
    const app = await this.apps.require();
    return `Bearer ${await this.jwt.sign(app.appId, app.privateKey)}`;
  }

  protected readRateLimit(headers: Record<string, string>): void {
    const remaining = Number(headers["x-ratelimit-remaining"]);
    const reset = Number(headers["x-ratelimit-reset"]);
    if (Number.isFinite(remaining)) this.rateLimit.remaining = remaining;
    if (Number.isFinite(reset)) this.rateLimit.reset = reset;
  }

  protected parse(
    body: string,
    parse: (body: string) => unknown = JSON.parse,
  ): any {
    if (!body) return {};
    try {
      return parse(body);
    } catch {
      return {};
    }
  }

  /**
   * `JSON.parse`, with every `"id"` integer read as its digits, never as a
   * number that rounds past 2^53. A `"id":` inside a string value is escaped
   * (`\"id\":`), so only keys match.
   */
  static parseWithStringIds(this: void, body: string): unknown {
    return JSON.parse(body.replace(/"id"(\s*):(\s*)(-?\d+)/g, '"id"$1:$2"$3"'));
  }

  /**
   * GitHub's refusal as a Lore error. GitHub's own message is kept, capped,
   * since it is what tells an operator what to fix; a token never is, since
   * none is ever in an answer body.
   */
  protected error(
    status: number,
    data: any,
    headers: Record<string, string>,
  ): Error {
    const said = this.text(data?.message, 200);
    const message = `GitHub answered ${status}${said ? `: ${said}` : ""}`;
    if (
      status === 429 ||
      (status === 403 && headers["x-ratelimit-remaining"] === "0")
    ) {
      return new TooManyRequestsError(
        `GitHub's rate limit is reached: ${said || "try again later"}`,
      );
    }
    if (status === 404) return new NotFoundError(message);
    if (status === 401 || status === 403) return new ForbiddenError(message);
    if (status === 422) return new HttpError({ status: 422 }, { message });
    if (status === 400) return new BadRequestError(message);
    return new ServiceUnavailableError(message);
  }

  /**
   * A refusal on an installation call, said as what it means.
   */
  protected installationError(error: unknown): unknown {
    if (!(error instanceof HttpError)) return error;
    if (error.status === 404) {
      return new NotFoundError(
        "The GitHub App is no longer installed there: connect the repository again",
      );
    }
    if (error.status === 422) {
      return new NotFoundError(
        "The GitHub App's installation no longer holds this repository: add it to the installation, or connect again",
      );
    }
    if (error.status === 403) {
      return new ForbiddenError(
        "The GitHub App's installation is suspended, or does not grant what was asked",
      );
    }
    return error;
  }
}
