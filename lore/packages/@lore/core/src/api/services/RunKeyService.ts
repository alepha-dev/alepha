import { $hook, $inject, Alepha, type Middleware, z } from "alepha";
import { ApiKeyService } from "alepha/api/keys";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { McpServerProvider } from "alepha/mcp";
import { $repository } from "alepha/orm";
import { currentUserAtom, type UserAccountToken } from "alepha/security";
import {
  ForbiddenError,
  type ServerRequest,
  ServerRouterProvider,
} from "alepha/server";

import { type JobKey, jobKeys } from "../entities/jobKeys.ts";
import { projects } from "../entities/projects.ts";
import type { HostJobSummary } from "./HostJobs.ts";
import { JobKeyService } from "./JobKeyService.ts";
import { McpProjectScope } from "./McpProjectScope.ts";

/**
 * Run keys (#Q5852): the API credential a protected CI job or a prompt run
 * holds, so the `lore` CLI works inside it with no `LORE_API_KEY` to
 * configure and no login on the machine.
 *
 * A run key is a framework API key (`ak_lorerun_...`) owned like the job key
 * (the member who started the run, else the project owner), plus a
 * `job_keys` row of `kind: "run"`, revoked with the job's own key when the
 * job ends. A framework key reaches every project its owner reaches, so what
 * holds this one to its project is enforced here, server side:
 *
 * - **pinned**: every action it calls runs pinned to the row's project
 *   (`McpProjectScope`, seeded on `/api` too), so a `$ownsProject` resolving
 *   another project throws. On `/mcp` the job key's own hook pins the call;
 * - **default-deny**: an action whose route resolves no project (the
 *   account, API keys, another project's list, OAuth) is refused before it
 *   runs, so the key never mints another key. A route resolves a project
 *   when `$ownsProject` gates it (`McpProjectScope.PROJECT_GATE` in its
 *   middleware's metadata), or when it is one of {@link RESOLVING_ROUTES}, whose handler
 *   reports the project itself. On `/mcp`, a tool that takes no `project`
 *   is refused. Any other path (pages, git, OAuth) is refused outright;
 * - **scoped**: its `api_keys.permissions` are {@link PERMISSIONS}, under
 *   its owner's rank. Pipeline and CI secret writes stay refused, as under
 *   any job key (`refuseJobKey`), and git smart HTTP refuses it.
 */
export class RunKeyService {
  /**
   * The prefix every run key's token carries. It begins with `ak`, the
   * prefix the framework's key resolver reads, and fits the key's
   * 10-character `tokenPrefix` column.
   */
  public static readonly PREFIX = "ak_lorerun";

  /**
   * What a CI job's run key may do, under its owner's rank: read the project
   * and its quests, push and read artifacts, manage releases, push quality
   * reports, and deploy. `app:read` goes with `deploy:manage` (#Q6802):
   * `lore stack deploy` reads the stacks first and follows its deploy after.
   * It shows an app's plain variables, never a secret's value.
   */
  public static readonly PERMISSIONS = [
    "project:read",
    "quest:read",
    "artifact:read",
    "artifact:push",
    "release:read",
    "release:manage",
    "quality:push",
    "app:read",
    "deploy:manage",
  ];

  /**
   * What an agent job's run key may do: the same, without `quest:read` and
   * `app:read`. A prompt run reads quests through Lore's MCP, where its job
   * key's pins and the hiding of untrusted text hold; the API applies neither.
   * `app:read` is for the pipelines that deploy.
   */
  public static readonly AGENT_PERMISSIONS = RunKeyService.PERMISSIONS.filter(
    (permission) => permission !== "quest:read" && permission !== "app:read",
  );

  /**
   * What a dry run's run key may do (#Q6102): read. It pushes, releases and
   * deploys nothing.
   */
  public static readonly REHEARSAL_PERMISSIONS =
    RunKeyService.AGENT_PERMISSIONS.filter((permission) =>
      permission.endsWith(":read"),
    );

  /**
   * Routes that resolve their project in their handler, which reports it to
   * `McpProjectScope`: the CLI names a project by its slug.
   */
  public static readonly RESOLVING_ROUTES: ReadonlySet<string> = new Set([
    "GET /api/projects/by-slug/:slug",
  ]);

  /**
   * The action registry, which the `lore` CLI reads before any call of its
   * own (#Q5969). It names no project and holds no project's data, only the
   * routes this key's scope may call, each of which is checked on its own.
   */
  public static readonly REGISTRY_ROUTES: ReadonlySet<string> = new Set([
    "GET /api/_links",
  ]);

  /**
   * Routes that only dispatch other actions, each of which is checked on
   * its own.
   */
  public static readonly DISPATCH_ROUTES: ReadonlySet<string> = new Set([
    "POST /api/_batch",
  ]);

  /**
   * What a key outlives its job's timeout by.
   */
  public static readonly MARGIN_SECONDS = 900;

  protected readonly alepha = $inject(Alepha);
  protected readonly rows = $repository(jobKeys);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly apiKeys = $inject(ApiKeyService);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly scope = $inject(McpProjectScope);
  protected readonly router = $inject(ServerRouterProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Mints a run key for a job and answers its token, once. A second mint for
   * the same job (a redelivered spec pull) revokes the first. Revoked with
   * the job's other keys when it ends (`JobKeyService.revoke`).
   */
  public async mint(job: HostJobSummary): Promise<string> {
    await this.jobKeys.revoke(job.id, "run");
    const userId = job.startedBy ?? (await this.ownerOf(job.projectId));
    const owner = await this.users.findOne({ where: { id: { eq: userId } } });
    // Every account is a `user` (the realm's default role), stored or not:
    // the scope below is checked against what its roles may grant.
    const stored = (owner as { roles?: string[] } | undefined)?.roles ?? [];
    const roles = stored.length > 0 ? stored : ["user"];
    const expiresAt = new Date(
      this.dateTime.nowMillis() +
        (job.input.timeoutSeconds + RunKeyService.MARGIN_SECONDS) * 1000,
    );
    const { apiKey, token } = await this.apiKeys.create({
      userId,
      name: `run ${job.id}`,
      description: `Run key of host job ${job.id} (${job.kind})`,
      roles,
      permissions:
        job.kind === "ci"
          ? RunKeyService.PERMISSIONS
          : job.input.key?.rehearsal
            ? RunKeyService.REHEARSAL_PERMISSIONS
            : RunKeyService.AGENT_PERMISSIONS,
      expiresAt,
      prefix: RunKeyService.PREFIX,
      // It lives for one job and is revoked when the job ends.
      expiryNotice: false,
    });
    await this.rows.create({
      apiKeyId: apiKey.id,
      jobId: job.id,
      projectId: job.projectId,
      userId,
      kind: "run",
      ...(job.bot ? { bot: job.bot } : {}),
      expiresAt: expiresAt.toISOString(),
    });
    return token;
  }

  /**
   * The run key a caller authenticated with, or undefined for any other
   * credential.
   */
  public async keyOf(
    user: UserAccountToken | undefined,
  ): Promise<JobKey | undefined> {
    const key = await this.jobKeys.scopeOf(user);
    return key?.kind === "run" ? key : undefined;
  }

  /**
   * A run key reaches Lore's API and MCP only: any other path (pages, git,
   * OAuth, files) is refused before it is resolved, by its token's prefix.
   */
  protected readonly onRequest = $hook({
    on: "server:request:before",
    priority: "first",
    handler: ({ request }) => {
      const path = request.url.pathname;
      if (
        path.startsWith("/api/") ||
        path === "/mcp" ||
        path.startsWith("/mcp/")
      ) {
        return;
      }
      if (this.isRunToken(request)) {
        throw new ForbiddenError("A run key reaches Lore's API and MCP only");
      }
    },
  });

  /**
   * Wraps every route under `/api`, outermost, so the check runs before the
   * route's own gate: an action called locally (an MCP tool's, a batch's)
   * runs it too.
   */
  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.router.pushMiddleware("/api/*", [this.middleware]);
    },
  });

  protected readonly middleware: Middleware = (<
    T extends (...args: any[]) => any,
  >(
    handler: T,
  ): T =>
    (async (...args: any[]) => {
      await this.admit(args[0] as ServerRequest | undefined);
      return handler(...args);
    }) as unknown as T) as Middleware;

  /**
   * Pins a run key's call to its project, and refuses it on a route that
   * resolves none. Anything else passes untouched.
   */
  public async admit(request: ServerRequest | undefined): Promise<void> {
    const user =
      this.alepha.store.get(currentUserAtom) ??
      (this.alepha.store.get("alepha.http.request") as ServerRequest)?.user;
    if (user?.credential?.type !== "api-key") return;
    const key = await this.keyOf(user);
    if (!key) return;
    if (key.revokedAt) {
      throw new ForbiddenError("This run key is revoked");
    }
    this.scope.hold(key.projectId);
    // A route called inside one whose gate passed on the project (a project
    // action calling another) is part of that call. Never inside a
    // dispatcher (`_batch`): the project its first entry resolved is the
    // whole request's, and each later entry is checked on its own.
    if (
      this.scope.resolvedProject() !== undefined &&
      !this.insideDispatcher()
    ) {
      return;
    }
    if (!this.resolvesProject(request)) {
      throw new ForbiddenError(
        "A run key reaches its own project's routes only",
      );
    }
  }

  /**
   * Whether the HTTP request this call belongs to is a dispatcher's
   * (`POST /api/_batch`), whose entries share one request scope.
   */
  protected insideDispatcher(): boolean {
    const outer = this.alepha.store.get("alepha.http.request") as
      | ServerRequest
      | undefined;
    const metadata = outer?.metadata as
      | { routePath?: string; routeMethod?: string }
      | undefined;
    if (!metadata?.routePath) return false;
    return RunKeyService.DISPATCH_ROUTES.has(
      `${String(metadata.routeMethod ?? "").toUpperCase()} ${metadata.routePath}`,
    );
  }

  /**
   * Whether the route `request` reached resolves its project: gated by
   * `$ownsProject`, one of {@link RESOLVING_ROUTES}, the action registry, or
   * a dispatcher.
   */
  protected resolvesProject(request: ServerRequest | undefined): boolean {
    const metadata = request?.metadata as
      | { routePath?: string; routeMethod?: string }
      | undefined;
    const path = metadata?.routePath;
    const method = String(metadata?.routeMethod ?? "").toUpperCase();
    if (!path || !method) return false;
    const name = `${method} ${path}`;
    if (
      RunKeyService.RESOLVING_ROUTES.has(name) ||
      RunKeyService.REGISTRY_ROUTES.has(name) ||
      RunKeyService.DISPATCH_ROUTES.has(name)
    ) {
      return true;
    }
    const route = this.router
      .getRoutes()
      .find(
        (it) => !it.placeholder && it.path === path && it.method === method,
      );
    return !!route?.handler.metadata.some(
      (it) => it.meta?.[McpProjectScope.PROJECT_GATE] !== undefined,
    );
  }

  /**
   * On `/mcp`, a run key calls the tools that name a project only: the job
   * key's hook pins the call to its project, and a tool taking no `project`
   * (the account, the project list) would resolve none.
   */
  protected readonly onToolCall = $hook({
    on: "mcp:tool:call:begin",
    handler: async ({ name, context }) => {
      const request = this.alepha.store.get("alepha.http.request") as
        | { user?: UserAccountToken }
        | undefined;
      const user =
        request?.user ?? (context?.data as UserAccountToken | undefined);
      if (user?.credential?.type !== "api-key") return;
      if (!(await this.keyOf(user))) return;
      const tool = this.alepha.inject(McpServerProvider).getTool(name);
      // An action exposed as a tool goes through the action's own check.
      if (!tool) return;
      const params = tool.options.schema?.params;
      if (!params || !("project" in z.schema.shape(params))) {
        throw new ForbiddenError(
          `A run key reaches its own project's tools only: '${name}' names no project`,
        );
      }
    },
  });

  /**
   * Whether a request carries a run key, as a bearer, a Basic password or an
   * `api_key` query parameter.
   */
  protected isRunToken(request: {
    url: URL;
    headers: { authorization?: string };
  }): boolean {
    const prefix = `${RunKeyService.PREFIX}_`;
    if (request.url.searchParams.get("api_key")?.startsWith(prefix)) {
      return true;
    }
    const authorization = request.headers.authorization ?? "";
    const bearer = /^Bearer\s+(\S+)$/i.exec(authorization);
    if (bearer?.[1]) return bearer[1].startsWith(prefix);
    const basic = /^Basic\s+(\S+)$/i.exec(authorization);
    if (!basic?.[1]) return false;
    try {
      const decoded = atob(basic[1]);
      return decoded.slice(decoded.indexOf(":") + 1).startsWith(prefix);
    } catch {
      return false;
    }
  }

  protected async ownerOf(projectId: number): Promise<string> {
    const project = await this.projects.getOne({
      where: { id: { eq: projectId } },
    });
    return project.createdBy;
  }
}
