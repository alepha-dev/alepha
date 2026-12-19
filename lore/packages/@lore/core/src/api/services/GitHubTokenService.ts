import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { GitHubAppService } from "./GitHubAppService.ts";
import { GitHubClient } from "./GitHubClient.ts";

/**
 * A permission set an installation token is narrowed to, GitHub's own
 * names (`contents`, `pull_requests`, ...) and levels.
 */
export type GitHubPermissions = Record<string, "read" | "write">;

/**
 * An installation token, as a caller holds it: never stored, never logged.
 */
export interface GitHubInstallationToken {
  token: string;
  expiresAt: string;
  permissions: Record<string, string>;
}

/**
 * The App's bot, for jobs that commit (#Q4363).
 */
export interface GitHubBotIdentity {
  name: string;
  email: string;
}

/**
 * Installation tokens (#Q4363, epic #E177): one hour, one repository, the
 * permissions the caller names, and nothing else.
 *
 * ## Narrow, always
 *
 * Every token is minted for one repository (`repository_ids`) and one
 * permission set. Lore's own reads (the connect check, the backfill, an
 * author's permission) use {@link READ}; a workflow dispatch asks
 * {@link DISPATCH}; an agent job's sets are `AgentJobService`'s (#Q4365).
 *
 * ## Reused in memory, never persisted
 *
 * A token is reused until five minutes before it expires, per installation,
 * repository and permission set, in this process's memory. Never written to
 * the database, a cache provider or a log; {@link forget} drops an
 * installation's on uninstall.
 */
export class GitHubTokenService {
  /**
   * Lore's own reads of a connected repository.
   */
  /**
   * Lists an installation's repositories (#Q4970): `metadata: read` alone,
   * the one set minted for every repository at once.
   */
  public static readonly LIST: GitHubPermissions = { metadata: "read" };

  public static readonly READ: GitHubPermissions = {
    metadata: "read",
    contents: "read",
    pull_requests: "read",
    checks: "read",
    statuses: "read",
    actions: "read",
  };

  /**
   * A workflow dispatch, re-run or cancel (#Q4366): `actions: write` alone.
   */
  public static readonly DISPATCH: GitHubPermissions = { actions: "write" };

  /**
   * How long before its expiry a cached token stops being handed out.
   */
  public static readonly MARGIN_MS = 5 * 60_000;

  /**
   * How long an installation's `workflows: "write"` grant is cached before
   * GitHub is asked again (#Q5570): cleared immediately on {@link forget}.
   */
  public static readonly WORKFLOWS_TTL_MS = 15 * 60_000;

  protected static readonly MAX_TOKEN_CACHE = 512;
  protected static readonly MAX_WORKFLOWS_KNOWN = 512;

  protected readonly client = $inject(GitHubClient);
  protected readonly apps = $inject(GitHubAppService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly cache = new Map<
    string,
    Promise<GitHubInstallationToken>
  >();
  protected readonly workflowsKnown = new Map<
    number,
    { at: number; granted: boolean }
  >();

  protected rememberToken(
    key: string,
    token: Promise<GitHubInstallationToken>,
  ): void {
    this.cache.delete(key);
    while (this.cache.size >= GitHubTokenService.MAX_TOKEN_CACHE) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    this.cache.set(key, token);
  }

  protected rememberWorkflowsGrant(
    installationId: number,
    granted: boolean,
  ): void {
    const now = this.dateTime.nowMillis();
    this.workflowsKnown.delete(installationId);
    if (this.workflowsKnown.size >= GitHubTokenService.MAX_WORKFLOWS_KNOWN) {
      for (const [id, entry] of this.workflowsKnown) {
        if (now - entry.at >= GitHubTokenService.WORKFLOWS_TTL_MS) {
          this.workflowsKnown.delete(id);
        }
      }
      while (
        this.workflowsKnown.size >= GitHubTokenService.MAX_WORKFLOWS_KNOWN
      ) {
        const oldest = this.workflowsKnown.keys().next().value;
        if (oldest === undefined) break;
        this.workflowsKnown.delete(oldest);
      }
    }
    this.workflowsKnown.set(installationId, { at: now, granted });
  }
  protected readonly workflowsPending = new Map<number, Promise<boolean>>();
  protected bot?: { at: number; identity: Promise<GitHubBotIdentity> };

  /**
   * How long the bot's identity is kept before GitHub is asked again: a
   * rename of the App on GitHub reaches the next commits within this.
   */
  public static readonly BOT_TTL_MS = 60 * 60_000;

  async installationToken(input: {
    installationId: number;
    /**
     * The one repository the token reaches. Absent, every repository of the
     * installation: only ever with {@link LIST}, which reads their names.
     */
    repositoryId?: number;
    permissions: GitHubPermissions;
    /**
     * The least a cached token must have left to be handed out, above
     * {@link MARGIN_MS}: a job's token is renewed at ten minutes left, and
     * must never get back the one it holds (#Q4365).
     */
    minLifetimeMs?: number;
  }): Promise<GitHubInstallationToken> {
    const requestedWorkflows = input.permissions.workflows === "write";
    const skipWorkflows =
      requestedWorkflows &&
      this.knownWorkflowsGrant(input.installationId) === false;
    const permissions = skipWorkflows
      ? this.withoutWorkflows(input.permissions)
      : input.permissions;
    const key = this.key({ ...input, permissions });
    const cached = this.cache.get(key);
    if (cached) {
      const token = await cached.catch(() => undefined);
      if (token && this.fresh(token, input.minLifetimeMs)) return token;
      this.cache.delete(key);
    }
    if (
      input.repositoryId === undefined &&
      input.permissions !== GitHubTokenService.LIST
    ) {
      throw new AlephaError(
        "An installation token for every repository only lists them",
      );
    }
    let workflowsDropped = false;
    const minting = this.client
      .createInstallationToken(input.installationId, {
        ...(input.repositoryId !== undefined
          ? { repository_ids: [input.repositoryId] }
          : {}),
        permissions: { ...permissions },
      })
      .then((result) => {
        workflowsDropped = Boolean(result.workflowsDropped);
        if (
          requestedWorkflows &&
          !skipWorkflows &&
          this.cache.get(key) === minting
        ) {
          const granted = result.workflowsDropped
            ? false
            : result.permissions.workflows !== undefined
              ? result.permissions.workflows === "write"
              : true;
          this.rememberWorkflowsGrant(input.installationId, granted);
        }
        return {
          token: result.token,
          expiresAt: result.expiresAt,
          permissions: result.permissions,
        };
      });
    this.rememberToken(key, minting);
    try {
      const token = await minting;
      if (
        requestedWorkflows &&
        !skipWorkflows &&
        workflowsDropped &&
        this.cache.get(key) === minting
      ) {
        const fallbackKey = this.key({
          ...input,
          permissions: this.withoutWorkflows(input.permissions),
        });
        this.cache.delete(key);
        this.rememberToken(fallbackKey, Promise.resolve(token));
      }
      return token;
    } catch (error) {
      if (this.cache.get(key) === minting) this.cache.delete(key);
      throw error;
    }
  }

  /**
   * Whether an installation has granted `workflows: "write"` (#Q5570):
   * answered from the cached token-minting outcome or
   * `GET /app/installations/:id`, cached for {@link WORKFLOWS_TTL_MS} and
   * cleared on {@link forget}.
   *
   * When no GitHub App is configured, GitHub is unreachable, or the response
   * omits a permissions map, answers `true` so a transient read failure never
   * falsely blocks workflow pull requests; if the installation actually lacks
   * `workflows: "write"`, the HTTP 422 fallback in {@link installationToken}
   * records `false` on the next write or merge attempt.
   */
  async canWriteWorkflows(installationId: number): Promise<boolean> {
    const known = this.knownWorkflowsGrant(installationId);
    if (known !== undefined) return known;
    const pending = this.workflowsPending.get(installationId);
    if (pending) return await pending;
    let lookup: Promise<boolean> | undefined;
    lookup = (async () => {
      if (!(await this.apps.credentials())) return true;
      const info = await this.client.getInstallation(installationId);
      if (!info.permissions) return true;
      const granted = info.permissions.workflows === "write";
      if (this.workflowsPending.get(installationId) === lookup) {
        this.rememberWorkflowsGrant(installationId, granted);
      }
      return granted;
    })()
      .catch(() => true)
      .finally(() => {
        if (this.workflowsPending.get(installationId) === lookup) {
          this.workflowsPending.delete(installationId);
        }
      });
    this.workflowsPending.set(installationId, lookup);
    return await lookup;
  }

  /**
   * Drops every cached token of an installation: uninstalled, suspended,
   * permissions updated, or a repository removed from it.
   */
  forget(installationId: number): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${installationId}:`)) this.cache.delete(key);
    }
    this.workflowsKnown.delete(installationId);
    this.workflowsPending.delete(installationId);
  }

  /**
   * The App's bot: `<slug>[bot]` and its noreply address, whose id is read
   * from `GET /users/<slug>[bot]`.
   *
   * The slug is the one GitHub has now (`GET /app`), not the one stored when
   * the App was created (#Q5146): renaming the App on GitHub renames its bot,
   * and the stored row follows. GitHub out of reach falls back to the stored
   * slug. Kept for {@link BOT_TTL_MS}.
   */
  async botIdentity(): Promise<GitHubBotIdentity> {
    const now = this.dateTime.nowMillis();
    if (!this.bot || now - this.bot.at >= GitHubTokenService.BOT_TTL_MS) {
      const identity = this.readBotIdentity();
      const entry = { at: now, identity };
      this.bot = entry;
      identity.catch(() => {
        if (this.bot === entry) this.bot = undefined;
      });
    }
    return await this.bot.identity;
  }

  protected async readBotIdentity(): Promise<GitHubBotIdentity> {
    const app = await this.apps.require();
    const live = await this.client.getApp().catch(() => undefined);
    if (live?.slug && live.slug !== app.slug) {
      await this.apps.follow(live).catch(() => undefined);
    }
    const name = `${live?.slug ?? app.slug}[bot]`;
    const id = await this.client.getUserId(name);
    return {
      name,
      email: id
        ? `${id}+${name}@users.noreply.github.com`
        : `${name}@users.noreply.github.com`,
    };
  }

  protected fresh(token: GitHubInstallationToken, minLifetimeMs = 0): boolean {
    const expires = Date.parse(token.expiresAt);
    return (
      Number.isFinite(expires) &&
      expires - Math.max(GitHubTokenService.MARGIN_MS, minLifetimeMs) >
        this.dateTime.nowMillis()
    );
  }

  protected knownWorkflowsGrant(installationId: number): boolean | undefined {
    const entry = this.workflowsKnown.get(installationId);
    if (!entry) return undefined;
    if (
      this.dateTime.nowMillis() - entry.at >=
      GitHubTokenService.WORKFLOWS_TTL_MS
    ) {
      this.workflowsKnown.delete(installationId);
      return undefined;
    }
    return entry.granted;
  }

  protected withoutWorkflows(
    permissions: GitHubPermissions,
  ): GitHubPermissions {
    const { workflows: _workflows, ...rest } = permissions;
    return rest;
  }

  protected key(input: {
    installationId: number;
    repositoryId?: number;
    permissions: GitHubPermissions;
  }): string {
    const permissions = Object.entries(input.permissions)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, level]) => `${name}=${level}`)
      .join(",");
    return `${input.installationId}:${input.repositoryId ?? "all"}:${permissions}`;
  }
}
