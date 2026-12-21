import { $inject } from "alepha";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequestsError,
} from "alepha/server";

import { GitLabTransport } from "./GitLabTransport.ts";

/**
 * A GitLab project as Lore keeps it (#Q4971): its numeric id, and its full
 * path, which may run through subgroups (`org/dept/team/repo`).
 */
export interface GitLabProject {
  id: number;
  fullPath: string;
  /**
   * The namespace's full path (`org/dept/team`), the project's "owner".
   */
  namespace: string;
  /**
   * The project's own path, its last segment.
   */
  path: string;
  defaultBranch: string;
  private: boolean;
  webUrl: string;
  /**
   * The caller's access level on it, when GitLab says (`30` is Developer,
   * who may push).
   */
  accessLevel?: number;
}

/**
 * GitLab's answer to `GET /personal_access_tokens/self`: what a project,
 * group or personal access token may do, and until when.
 */
export interface GitLabTokenSelf {
  name?: string;
  scopes: string[];
  expiresAt?: string;
  active: boolean;
}

/**
 * A merge request as GitLab answers it, the fields Lore reads.
 */
export interface GitLabMergeRequest {
  id: number;
  iid: number;
  title: string;
  description?: string;
  state: string;
  draft: boolean;
  webUrl: string;
  sourceBranch: string;
  targetBranch: string;
  sourceProjectId?: number;
  targetProjectId?: number;
  sha: string;
  authorId?: number;
  authorUsername?: string;
  updatedAt?: string;
  mergedAt?: string;
  closedAt?: string;
}

/**
 * The calls Lore makes to a GitLab instance, gitlab.com or self-hosted
 * (#Q4971, epic #E208): REST v4 over {@link GitLabTransport}, no SDK, the
 * token in `PRIVATE-TOKEN`. An error becomes a Lore error naming the status
 * and the call, never GitLab's own text nor the token.
 */
export class GitLabClient {
  protected readonly transport = $inject(GitLabTransport);

  async request<T = any>(
    baseUrl: string,
    token: string | undefined,
    method: string,
    path: string,
    options: {
      body?: unknown;
      query?: Record<string, string | number | boolean | undefined>;
    } = {},
  ): Promise<{ status: number; data: T; headers: Record<string, string> }> {
    const url = new URL(`${baseUrl.replace(/\/+$/, "")}/api/v4${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": "Lore",
      ...(token ? { "private-token": token } : {}),
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
    };
    const response = await this.transport.send({
      method,
      url: url.toString(),
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
    const data = this.parse(response.body);
    if (response.status >= 300) {
      throw this.error(response.status, `${method} ${path}`);
    }
    return {
      status: response.status,
      data: data as T,
      headers: response.headers,
    };
  }

  /**
   * What the token may do (GitLab 15.5 and later), or undefined on a GitLab
   * that does not know the endpoint (a 404).
   */
  async tokenSelf(
    baseUrl: string,
    token: string,
  ): Promise<GitLabTokenSelf | undefined> {
    try {
      const { data } = await this.request(
        baseUrl,
        token,
        "GET",
        "/personal_access_tokens/self",
      );
      return {
        ...(this.text(data?.name, 100)
          ? { name: this.text(data.name, 100) }
          : {}),
        scopes: Array.isArray(data?.scopes)
          ? data.scopes.map((it: unknown) => this.text(it, 50)).filter(Boolean)
          : [],
        ...(this.text(data?.expires_at, 40)
          ? { expiresAt: this.text(data.expires_at, 40) }
          : {}),
        active: data?.active !== false && data?.revoked !== true,
      };
    } catch (error) {
      if (error instanceof NotFoundError) return undefined;
      throw error;
    }
  }

  /**
   * The user (or the bot user of a project or group token) behind a token.
   */
  async currentUser(
    baseUrl: string,
    token: string,
  ): Promise<{ id: number; username: string }> {
    const { data } = await this.request(baseUrl, token, "GET", "/user");
    return { id: Number(data?.id), username: this.text(data?.username, 100) };
  }

  /**
   * The projects the token can push to (Developer or above), most recently
   * active first, at most `limit`.
   */
  async listProjects(
    baseUrl: string,
    token: string,
    options: { search?: string; limit?: number } = {},
  ): Promise<GitLabProject[]> {
    const limit = Math.min(options.limit ?? 200, 1000);
    const out: GitLabProject[] = [];
    for (let page = 1; out.length < limit && page <= 10; page++) {
      const { data } = await this.request(baseUrl, token, "GET", "/projects", {
        query: {
          membership: true,
          min_access_level: 30,
          archived: false,
          order_by: "last_activity_at",
          per_page: 100,
          page,
          ...(options.search?.trim() ? { search: options.search.trim() } : {}),
        },
      });
      const items = Array.isArray(data) ? data : [];
      out.push(...items.map((it) => this.project(it)));
      if (items.length < 100) break;
    }
    return out.slice(0, limit);
  }

  /**
   * One project, by its numeric id or its full path.
   */
  async getProject(
    baseUrl: string,
    token: string,
    ref: number | string,
  ): Promise<GitLabProject> {
    const { data } = await this.request(
      baseUrl,
      token,
      "GET",
      `/projects/${encodeURIComponent(String(ref))}`,
    );
    return this.project(data);
  }

  /**
   * The sha `branch` of a project points at (#Q5850), or undefined when it
   * has no such branch.
   */
  async branchHead(
    baseUrl: string,
    token: string,
    projectId: number,
    branch: string,
  ): Promise<string | undefined> {
    try {
      const { data } = await this.request(
        baseUrl,
        token,
        "GET",
        `/projects/${projectId}/repository/branches/${encodeURIComponent(branch)}`,
      );
      const sha = (data as { commit?: { id?: unknown } })?.commit?.id;
      return typeof sha === "string" ? sha : undefined;
    } catch (error) {
      if (error instanceof NotFoundError) return undefined;
      throw error;
    }
  }

  async getMergeRequest(
    baseUrl: string,
    token: string,
    projectId: number,
    iid: number,
  ): Promise<GitLabMergeRequest | undefined> {
    try {
      const { data } = await this.request(
        baseUrl,
        token,
        "GET",
        `/projects/${projectId}/merge_requests/${iid}`,
      );
      return this.mergeRequest(data);
    } catch (error) {
      if (error instanceof NotFoundError) return undefined;
      throw error;
    }
  }

  /**
   * A user's access level on a project, inherited ones included: `0` when
   * they are no member.
   */
  async accessLevel(
    baseUrl: string,
    token: string,
    projectId: number,
    userId: number,
  ): Promise<number> {
    try {
      const { data } = await this.request(
        baseUrl,
        token,
        "GET",
        `/projects/${projectId}/members/all/${userId}`,
      );
      return Number(data?.access_level) || 0;
    } catch (error) {
      if (error instanceof NotFoundError) return 0;
      throw error;
    }
  }

  /**
   * Adds Lore's webhook to a project: pushes and merge requests, with the
   * secret GitLab sends back in `X-Gitlab-Token`.
   */
  async createHook(
    baseUrl: string,
    token: string,
    projectId: number,
    hook: { url: string; secret: string },
  ): Promise<{ id: number }> {
    const { data } = await this.request(
      baseUrl,
      token,
      "POST",
      `/projects/${projectId}/hooks`,
      {
        body: {
          url: hook.url,
          token: hook.secret,
          push_events: true,
          merge_requests_events: true,
          enable_ssl_verification: true,
        },
      },
    );
    return { id: Number(data?.id) };
  }

  async listHooks(
    baseUrl: string,
    token: string,
    projectId: number,
  ): Promise<Array<{ id: number; url: string }>> {
    const { data } = await this.request(
      baseUrl,
      token,
      "GET",
      `/projects/${projectId}/hooks`,
      { query: { per_page: 100 } },
    );
    return (Array.isArray(data) ? data : []).map((it: any) => ({
      id: Number(it?.id),
      url: this.text(it?.url, 2000),
    }));
  }

  async deleteHook(
    baseUrl: string,
    token: string,
    projectId: number,
    hookId: number,
  ): Promise<void> {
    await this.request(
      baseUrl,
      token,
      "DELETE",
      `/projects/${projectId}/hooks/${hookId}`,
    );
  }

  project(data: any): GitLabProject {
    const fullPath = this.text(data?.path_with_namespace, 1000);
    const path = this.text(data?.path, 255) || fullPath.split("/").at(-1) || "";
    const namespace =
      this.text(data?.namespace?.full_path, 500) ||
      fullPath.split("/").slice(0, -1).join("/");
    const access = Math.max(
      Number(data?.permissions?.project_access?.access_level) || 0,
      Number(data?.permissions?.group_access?.access_level) || 0,
    );
    return {
      id: Number(data?.id),
      fullPath,
      namespace,
      path,
      defaultBranch: this.text(data?.default_branch, 255) || "main",
      private: data?.visibility !== "public",
      webUrl: this.text(data?.web_url, 1000),
      ...(access ? { accessLevel: access } : {}),
    };
  }

  mergeRequest(data: any): GitLabMergeRequest {
    return {
      id: Number(data?.id),
      iid: Number(data?.iid),
      title: this.text(data?.title, 500),
      ...(this.text(data?.description, 65_536)
        ? { description: this.text(data.description, 65_536) }
        : {}),
      state: this.text(data?.state, 20),
      draft: data?.draft === true || data?.work_in_progress === true,
      webUrl: this.text(data?.web_url ?? data?.url, 1000),
      sourceBranch: this.text(data?.source_branch, 255),
      targetBranch: this.text(data?.target_branch, 255),
      ...(Number(data?.source_project_id)
        ? { sourceProjectId: Number(data.source_project_id) }
        : {}),
      ...(Number(data?.target_project_id)
        ? { targetProjectId: Number(data.target_project_id) }
        : {}),
      sha: this.text(data?.sha ?? data?.last_commit?.id, 64),
      ...(Number(data?.author?.id ?? data?.author_id)
        ? { authorId: Number(data?.author?.id ?? data?.author_id) }
        : {}),
      ...(this.text(data?.author?.username, 100)
        ? { authorUsername: this.text(data.author.username, 100) }
        : {}),
      ...(this.text(data?.updated_at, 40)
        ? { updatedAt: this.text(data.updated_at, 40) }
        : {}),
      ...(this.text(data?.merged_at, 40)
        ? { mergedAt: this.text(data.merged_at, 40) }
        : {}),
      ...(this.text(data?.closed_at, 40)
        ? { closedAt: this.text(data.closed_at, 40) }
        : {}),
    };
  }

  text(value: unknown, max: number): string {
    return typeof value === "string" ? value.slice(0, max) : "";
  }

  protected parse(body: string): unknown {
    if (!body) return undefined;
    try {
      return JSON.parse(body);
    } catch {
      return undefined;
    }
  }

  /**
   * A failed call in Lore's own words: the status and which call, never the
   * text GitLab answered, which could be anything the address chose to say
   * (#Q5180).
   */
  protected error(status: number, call: string): Error {
    const message = `GitLab answered ${status} to ${call}`;
    if (status === 429) {
      return new TooManyRequestsError("GitLab's rate limit is reached");
    }
    if (status === 404) return new NotFoundError(message);
    if (status === 401 || status === 403) return new ForbiddenError(message);
    if (status >= 300 && status < 400) {
      return new BadRequestError(
        `GitLab answered ${status}: check the instance's address`,
      );
    }
    if (status === 400 || status === 422) return new BadRequestError(message);
    return new ServiceUnavailableError(message);
  }
}
