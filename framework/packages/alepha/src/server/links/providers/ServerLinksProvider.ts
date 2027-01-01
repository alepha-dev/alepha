import {
  $hook,
  $inject,
  $store,
  Alepha,
  AlephaError,
  type AppSurfaceAction,
  MIDDLEWARE_PROTECTED,
  type MiddlewareMetadata,
  type RequestMetrics,
  RuntimeRulesProvider,
  type RuntimeUnit,
  TimeoutError,
  z,
} from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $logger } from "alepha/logger";
import type {
  SecureOptions,
  SecurityProvider,
  UserAccountToken,
} from "alepha/security";
import {
  $action,
  $route,
  $sse,
  BadRequestError,
  type ClientRequestEntry,
  errorNameByStatus,
  HttpError,
  type ClientRequestOptions,
  type RequestConfigSchema,
  ServerProvider,
  type ServerRequest,
  ServerSurfaceProvider,
  ServerTimingProvider,
  serverApiOptions,
  serverRulesOptions,
} from "alepha/server";

import { ActionNotFoundError } from "../errors/ActionNotFoundError.ts";
import type { ApiRegistryResponse } from "../schemas/apiLinksResponseSchema.ts";
import { BatchCollector } from "../services/BatchCollector.ts";
import { type HttpClientLink, LinkProvider } from "./LinkProvider.ts";
import { RemotePrimitiveProvider } from "./RemotePrimitiveProvider.ts";

export class ServerLinksProvider {
  /**
   * Stable id, so a container loaded in another module graph (the build's)
   * can reach this provider by name.
   */
  public static readonly id: string = "alepha.server.links.ServerLinksProvider";

  protected readonly serverApi = $store(serverApiOptions);
  protected readonly serverRules = $store(serverRulesOptions);
  protected readonly alepha = $inject(Alepha);
  protected readonly linkProvider = $inject(LinkProvider);
  protected readonly remoteProvider = $inject(RemotePrimitiveProvider);
  protected readonly serverProvider = $inject(ServerProvider);
  protected readonly serverTimingProvider = $inject(ServerTimingProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly log = $logger();

  /**
   * Resolved once on start. Undefined when alepha/security is not loaded.
   */
  protected securityProvider: SecurityProvider | undefined;

  /**
   * Registry responses by identity key (see {@link registryCacheKey}).
   *
   * Bounded and least-recently-used: the key set is the realm-and-role
   * combinations a deployment actually serves, which is a handful for most
   * applications and unbounded for a tenant that mints roles per customer.
   */
  protected registryCache = new Map<string, RegistryCacheEntry>();

  /**
   * How many identities the registry cache keeps.
   *
   * Well past any fixed role set, small enough that an application inventing
   * role combinations cannot turn this into a leak.
   */
  protected static readonly MAX_REGISTRY_CACHE = 128;

  /**
   * The audiences registered with {@link registerAudience}.
   */
  protected readonly audiences: LinkAudience[] = [];

  /**
   * Keep some actions out of `/api/_links` for everyone but one kind of
   * caller, recognised by its credential rather than by a user.
   *
   * An audience owns links (by path, typically a prefix) and admits a caller
   * from its `authorization` header. A link an audience owns is listed, and
   * its schema served, only to a caller that audience admits; to anyone else
   * it does not exist, not even as a restricted action. That is the
   * machine-facing half of an API: a Bay presenting its own bearer sees the
   * actions it calls, while a browser or an anonymous caller sees none of
   * them.
   *
   * Listing is not enforcement: each owned action still checks the
   * credential itself (a middleware on the action). The registry is cached
   * per identity AND per set of admitted audiences.
   */
  public registerAudience(audience: LinkAudience): void {
    if (this.audiences.some((it) => it.name === audience.name)) {
      throw new AlephaError(
        `Link audience "${audience.name}" is registered twice`,
      );
    }
    this.audiences.push(audience);
    this.registryCache.clear();
  }

  /**
   * The names of the audiences that admit this caller, sorted.
   */
  protected async admittedAudiences(authorization?: string): Promise<string[]> {
    if (this.audiences.length === 0 || !authorization) {
      return [];
    }
    const admitted: string[] = [];
    for (const audience of this.audiences) {
      try {
        if (await audience.admits(authorization)) {
          admitted.push(audience.name);
        }
      } catch (error) {
        this.log.warn(
          `Link audience ${audience.name} failed to check a caller`,
          error,
        );
      }
    }
    return admitted.sort();
  }

  /**
   * Whether `link` is owned by an audience that did not admit the caller.
   */
  protected hiddenByAudience(
    link: HttpClientLink,
    admitted: readonly string[],
  ): boolean {
    for (const audience of this.audiences) {
      if (audience.owns(link) && !admitted.includes(audience.name)) {
        return true;
      }
    }
    return false;
  }

  public get prefix() {
    return this.serverApi.prefix;
  }

  public readonly onRoute = $hook({
    on: "configure",
    // Built on the first read of the links, not here (#Q3396). A duplicate
    // action name still fails at start: that check is cheap, the links are
    // not.
    handler: () => {
      this.linkProvider.setOwnServer(this.serverProvider);
      const names = new Set<string>();
      for (const action of this.alepha.primitives($action)) {
        if (names.has(action.name)) {
          throw new AlephaError(
            `Duplicate action name "${action.name}". Each action must have a unique name.`,
          );
        }
        names.add(action.name);
      }
      this.linkProvider.deferRegistration(() => this.registerLinks());
    },
  });

  protected linksRegistered = false;

  /**
   * Every action and `$sse` as a local link, and the build list's rows for
   * the classes declared and not created yet.
   */
  public registerLinks(): void {
    // Once: a build forces it, and a build that prerenders emitted
    // `configure` too.
    if (this.linksRegistered) {
      return;
    }
    // Every link is built first and registered only once all of them are
    // known to fit (#Q3483): a throw half-way used to leave the map partly
    // built for the life of the process, every action after the failing one
    // missing and no further error. Now nothing is registered, the flag
    // stays down, and the next read fails the same way, loudly.
    const links = this.collectLinks();
    const names = new Set<string>();
    for (const link of links) {
      if (names.has(link.name) || this.linkProvider.hasLocalLink(link.name)) {
        throw new AlephaError(
          `Duplicate action name "${link.name}". Each action must have a unique name.`,
        );
      }
      names.add(link.name);
    }
    this.linksRegistered = true;
    for (const link of links) {
      this.linkProvider.registerLink(link as any);
    }
  }

  /**
   * Every action and `$sse` as a local link, and the build list's rows for
   * the classes declared and not created yet. Registers nothing.
   */
  protected collectLinks(): Array<{ name: string } & Record<string, any>> {
    const links: Array<{ name: string } & Record<string, any>> = [];
    const created = new Set<string>();

    // convert all $action to local links
    for (const action of this.alepha.primitives($action)) {
      const bodyContentType = action.getBodyContentType();
      created.add(`${action.group}:${action.name}`);

      links.push({
        name: action.name,
        group: action.group,
        schema: action.options.schema,
        contentType:
          bodyContentType && bodyContentType !== "application/json"
            ? bodyContentType
            : undefined,
        secured: this.securedOptions(action.middlewares),
        method: action.method === "GET" ? undefined : action.method,
        prefix: action.prefix,
        path: action.path,
        rules: action.options.rules,
        silent: action.options.silent,
        // by local, we mean that it can be called directly via the handler
        handler: (
          config: ClientRequestEntry<RequestConfigSchema>,
          options: ClientRequestOptions = {},
        ) => action.run(config, options),
      });
    }

    // The actions of classes declared and not created yet (#Q3403), from
    // the build list: the same row, `secured` included, so `/api/_links`
    // answers without creating them. The local handler creates the class
    // on its first call; the schema is read, creating it, only when the
    // schemas endpoint asks.
    const surface = this.alepha.inject(ServerSurfaceProvider);
    const createdSse = new Set(
      this.alepha.primitives($sse).map((it) => `${it.group}:${it.name}`),
    );
    for (const { action: row } of surface.declaredActions()) {
      // A `$sse` of a class not created yet (#Q3485): listed like a created
      // one, so a client can call it. Skipping it hid the stream from the
      // registry, and the client answered "Action chat not found".
      if (row.kind === "sse") {
        if (!createdSse.has(`${row.group}:${row.name}`)) {
          links.push(this.declaredSseLink(surface, row));
        }
        continue;
      }
      // The same action, created since the list was read (#Q3483): it is
      // already above. Another class's action of the same name is not
      // skipped, and fails as the duplicate it is.
      if (created.has(`${row.group}:${row.name}`)) {
        continue;
      }
      const link: { name: string } & Record<string, any> = {
        name: row.name,
        group: row.group,
        contentType: row.contentType,
        secured: row.secured,
        method: row.method === "GET" ? undefined : row.method,
        prefix: this.prefix,
        path: row.path,
        handler: async (
          config: ClientRequestEntry<RequestConfigSchema>,
          options: ClientRequestOptions = {},
        ) => {
          const action = await surface.resolveActionAsync(row);
          if (!action) {
            throw new AlephaError(
              `Action '${row.name}' is listed but its class registered no such action`,
            );
          }
          return action.run(config, options);
        },
      };
      Object.defineProperty(link, "schema", {
        enumerable: true,
        get: () => surface.resolveAction(row)?.options.schema,
      });
      Object.defineProperty(link, "rules", {
        enumerable: true,
        get: () => surface.resolveAction(row)?.options.rules,
      });
      Object.defineProperty(link, "silent", {
        enumerable: true,
        get: () => surface.resolveAction(row)?.options.silent,
      });
      links.push(link);
    }

    // convert all $sse to local links
    for (const sse of this.alepha.primitives($sse)) {
      links.push({
        name: sse.name,
        group: sse.group,
        kind: "sse",
        schema: {
          body: sse.schema?.body,
        },
        method: "POST",
        prefix: sse.prefix,
        path: sse.path,
        handler: async (config: unknown) => {
          return sse.run(config as any) as any;
        },
      });
    }
    return links;
  }

  /**
   * The local link of a declared class's `$sse`: its handler creates the
   * class, then runs the stream it registered.
   */
  protected declaredSseLink(
    surface: ServerSurfaceProvider,
    row: AppSurfaceAction,
  ): { name: string } & Record<string, any> {
    const find = () =>
      this.alepha
        .primitives($sse)
        .find((it) => it.name === row.name && it.group === row.group);
    const link: { name: string } & Record<string, any> = {
      name: row.name,
      group: row.group,
      kind: "sse",
      secured: row.secured,
      method: "POST",
      prefix: this.prefix,
      path: row.path,
      handler: async (config: unknown) => {
        await surface.resolveActionAsync(row);
        const sse = find();
        if (!sse) {
          throw new AlephaError(
            `Stream '${row.name}' is listed but its class registered no such stream`,
          );
        }
        return sse.run(config as any) as any;
      },
    };
    Object.defineProperty(link, "schema", {
      enumerable: true,
      get: () => {
        surface.resolveAction(row);
        return { body: find()?.schema?.body };
      },
    });
    return link;
  }

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      try {
        this.securityProvider = this.alepha.inject<SecurityProvider>(
          "alepha.security.SecurityProvider",
        );
      } catch {
        this.log.debug(
          "Security module is not loaded: permission checks are disabled",
        );
      }
    },
  });

  /**
   * API registry endpoint: returns all available actions for the user.
   *
   * Response is filtered by the user's permissions.
   * Cached per identity (see {@link registryCacheKey}), with ETag support.
   */
  public readonly links = $route({
    path: LinkProvider.path.apiLinks,
    handler: async ({ user, headers, reply }) => {
      const entry = await this.registryEntry({
        user,
        authorization: headers.authorization,
      });

      // ETag match → 304
      if (headers["if-none-match"] === entry.etag) {
        reply.setStatus(304);
        reply.setHeader("etag", entry.etag);
        return;
      }

      reply.setHeader("etag", entry.etag);
      reply.setHeader("content-type", "application/json");
      reply.body = entry.json;
    },
  });

  /**
   * On-demand schemas endpoint: returns JSON Schemas for requested actions.
   *
   * Schemas are filtered by the user's permissions (same logic as the registry).
   */
  public readonly schemas = $route({
    method: "POST",
    path: "/api/_links/schemas",
    schema: {
      body: z.object({
        actions: z.array(z.text()),
      }),
      response: z.record(
        z.text(),
        z.object({
          body: z.string().optional(),
          response: z.string().optional(),
        }),
      ),
    },
    handler: async ({ body, user, headers }) => {
      // Schemas are read off the actions: classes made lazy chunks are
      // imported first (#Q3407).
      await this.alepha.loadDeclared();
      const admitted = await this.admittedAudiences(headers.authorization);
      const result: Record<string, { body?: string; response?: string }> = {};

      for (const name of body.actions) {
        const link = this.linkProvider
          .getServerLinks()
          .find((l) => l.name === name && !l.host);

        if (!link) continue;
        if (this.hiddenByAudience(link, admitted)) continue;
        if (!this.isLinkAccessible(link, user)) continue;

        const entry: { body?: string; response?: string } = {};
        if (link.schema?.body) {
          entry.body = JSON.stringify(link.schema.body);
        }
        if (link.schema?.response) {
          entry.response = JSON.stringify(link.schema.response);
        }
        result[name] = entry;
      }

      return result as any;
    },
  });

  /**
   * Batch endpoint: execute multiple actions in a single HTTP request.
   * Each sub-request is independent: errors in one don't affect others.
   */
  public readonly batch = $route({
    method: "POST",
    path: "/api/_batch",
    schema: {
      body: z.array(
        z.object({
          action: z.text(),
          params: z.record(z.text(), z.any()).optional(),
          query: z.record(z.text(), z.any()).optional(),
          body: z.record(z.text(), z.any()).optional(),
        }),
      ),
      response: z.array(
        z.object({
          action: z.text(),
          status: z.integer(),
          data: z.any().optional(),
          error: z.text().optional(),
          /**
           * A failed entry's error name, as the single-request path sends
           * it, so the client rebuilds the same class (#Q3104).
           */
          name: z.text().optional(),
          /**
           * The batch request's id, the one its logs and reports carry.
           */
          requestId: z.text().optional(),
          /**
           * A failed entry's error data beyond its status (a 400's `part`
           * and `issues`), as the single-request path sends it: a 5xx in
           * production keeps it too, minus `details`.
           */
          errorData: z.record(z.text(), z.any()).optional(),
        }),
      ),
    },
    handler: async (request) => {
      const { body } = request;
      if (body.length > BatchCollector.MAX_BATCH_SIZE) {
        // The caller sent too many entries: that is a bad request, not a
        // server fault. A bare AlephaError surfaced as a 500.
        throw new BadRequestError(
          `Batch size ${body.length} exceeds maximum of ${BatchCollector.MAX_BATCH_SIZE}`,
        );
      }

      const outerUnit = this.runtimeRules.currentUnit();
      if (outerUnit) {
        // Each local entry is judged against its own RuntimeUnit below, and
        // multi-entry response size is judged with top-action attribution once
        // all entries settle, so ServerRuntimeRules skips outer judging (#Q5484).
        outerUnit.state.batch = true;
      }

      const durations: number[] = Array.from({ length: body.length }, () => 0);
      const results: PromiseSettledResult<unknown>[] = Array.from({
        length: body.length,
      });
      const sizeRecords: Array<BatchEntrySizeRecord | undefined> = Array.from({
        length: body.length,
      });

      const runEntry = async (
        entry: (typeof body)[number],
        i: number,
      ): Promise<void> => {
        const start = performance.now();
        try {
          const outcome = await this.inEntryUnit(entry.action, () =>
            this.followEntry(request, entry),
          );
          results[i] = { status: "fulfilled", value: outcome.value };
          sizeRecords[i] = outcome.sizeRecord;
        } catch (reason) {
          results[i] = { status: "rejected", reason };
        } finally {
          durations[i] = performance.now() - start;
        }
      };

      if (this.shouldSerializeLocalBatch()) {
        // Synchronous single-connection database drivers (`bun:sqlite`,
        // `node:sqlite`) run every statement on the JS thread, so running local
        // entries together with `Promise.allSettled` gains no DB concurrency
        // while smearing one slow query across every in-flight sibling's
        // `Server-Timing` duration (#Q4965). Run local entries one at a time so
        // each metric reflects that entry's own cost; remote entries still run
        // concurrently because they wait on network I/O.
        const links = this.linkProvider.getServerLinks();
        const local: Array<[number, (typeof body)[number]]> = [];
        const remote: Array<[number, (typeof body)[number]]> = [];
        for (const [i, entry] of body.entries()) {
          const link = links.find((it) => it.name === entry.action);
          // No link here: a published remote's action, or nobody's.
          if (link && !link.host) {
            local.push([i, entry]);
          } else {
            remote.push([i, entry]);
          }
        }
        await Promise.all([
          (async () => {
            for (const [i, entry] of local) {
              await runEntry(entry, i);
            }
          })(),
          ...remote.map(([i, entry]) => runEntry(entry, i)),
        ]);
      } else {
        // Async I/O drivers (Postgres, D1, remote HTTP) overlap work across
        // entries: each metric is wall-clock time from batch start to entry
        // settlement. For async I/O this attributes each entry's own wait; note
        // that synchronous JS event-loop blocking in one entry still shows up
        // in concurrent siblings' wall times.
        await Promise.all(body.map((entry, i) => runEntry(entry, i)));
      }
      request.reply.headers["server-timing"] = this.batchTiming(
        request.reply.headers["server-timing"],
        body.map((entry) => entry.action),
        durations,
      );

      this.judgeBatchAggregateResponseSize(outerUnit, body.length, sizeRecords);

      const entries: Array<{
        action: string;
        status: number;
        data?: any;
        error?: string;
        name?: string;
        requestId?: string;
        errorData?: Record<string, any>;
      }> = [];

      for (const [i, result] of results.entries()) {
        const action = body[i].action;

        if (result.status === "fulfilled") {
          entries.push({ action, status: 200, data: result.value });
          continue;
        }

        const reason = result.reason;
        const status = reason?.status ?? 500;
        const message = reason?.message ?? "Internal error";

        if (this.isCutShort(request, reason)) {
          // What the single-request path does of a disconnect
          // (`ServerRouterProvider.abortedResponse`): one debug line, and
          // nothing to report (#Q6850).
          this.log.debug("Batch action aborted by its client", { action });
        } else {
          this.log.warn("Batch action failed", {
            action,
            status,
            message,
            error: reason,
          });

          await this.reportSubRequestError(request, action, reason);
        }

        // Same rule the single-request path applies in `sendError`: a 5xx
        // message is internal (DB URLs, upstream errors, credentials in a
        // connection string) and must not reach the client in production.
        // 4xx messages are deliberate, client-facing context and are kept.
        // Without this the batch endpoint was a way around the sanitizer,
        // and it is the path the React client uses by default.
        entries.push({
          action,
          status,
          error:
            status >= 500 && this.alepha.isProduction()
              ? "Internal Server Error"
              : message,
          // What the single-request path answers with, so a batched read
          // fails the way the same read alone does: the same class on the
          // client, and the reference a person can quote to support
          // (#Q3104). It used to arrive as a bare status and message.
          name: this.errorName(reason, status),
          requestId: request.requestId,
          errorData: this.errorData(reason, status),
        });
      }

      return entries;
    },
  });

  /**
   * Whether local batch entries should run sequentially rather than under
   * `Promise.allSettled` (#Q4965).
   *
   * True when a synchronous single-connection database driver (`bun:sqlite`,
   * `node:sqlite`) is active: its statements serialize on the JS thread anyway,
   * so running local entries sequentially preserves throughput while ensuring
   * each entry's `Server-Timing` reports its own cost instead of waiting behind
   * a slow sibling.
   */
  protected shouldSerializeLocalBatch(): boolean {
    return this.alepha.store.getUntracked("alepha.orm.sync" as any) === true;
  }

  /**
   * The `Server-Timing` value of a batch: one metric per entry, named by its
   * action, with its index as the description (an action may appear twice),
   * appended to what the request already carries. Sent in production too:
   * the actions are already in the URL, and a slow batch is read in the
   * browser's network panel of the deployed app, not in a dev build.
   *
   * On synchronous SQLite drivers local entries run one at a time, so each
   * duration is that entry's own cost. On async drivers entries run
   * concurrently and each duration is wall time from batch start to settlement.
   */
  protected batchTiming(
    existing: string | undefined,
    actions: string[],
    durations: number[],
  ): string {
    const metrics = actions.map(
      (action, i) =>
        `${action.replace(/[^a-zA-Z0-9-]/g, "-")};desc="#${i}";dur=${(durations[i] ?? 0).toFixed(1)}`,
    );
    return existing ? `${existing}, ${metrics.join(", ")}` : metrics.join(", ");
  }

  /**
   * Run a batch entry as a runtime unit of its own: a request to
   * the entry's action, with that action's rule overrides and its own
   * `alepha.request.metrics` carrier.
   *
   * ORM rules, `request.slow-action`, and `response.too-large` are judged
   * against the entry's unit so a violation names the action, never
   * `/api/_batch`: twelve entries of one list action, each counting its
   * page, are not a query in a loop, and a slow or oversized entry blames
   * that action while honoring its `rules` overrides (#Q5484). A remote
   * entry runs nothing here and stays in the batch's unit; its serialized
   * size still feeds the outer aggregate check.
   */
  protected async inEntryUnit<T>(
    action: string,
    fn: () => Promise<T>,
  ): Promise<{ value: T; sizeRecord?: BatchEntrySizeRecord }> {
    const link = this.linkProvider
      .getServerLinks()
      .find((it) => it.name === action);
    const responseSizeOptions = this.serverRules["response.too-large"];
    if (!link || link.host) {
      // A remote entry runs in the batch's unit: the event loop probe keeps
      // blaming the batch while one runs (#Q5841).
      const batchUnit = this.runtimeRules.currentUnit();
      if (batchUnit) {
        batchUnit.state.batchRemote = true;
      }
      const value = await fn();
      return {
        value,
        sizeRecord: responseSizeOptions?.enabled
          ? {
              action,
              bytes: this.serializedBytes(value),
              local: false,
              excludedFromAggregate: false,
            }
          : undefined,
      };
    }

    const unit = this.runtimeRules.createUnit({
      kind: "request",
      route: `${link.prefix ?? ""}/${link.path}`.replace(/\/+/g, "/"),
      method: link.method ?? "GET",
      overrides: link.rules,
      silent: link.silent,
    });
    // Seen by the event loop probe while it runs and once it has ended
    // (#Q5841): `loop.blocked` names the entry, not `POST /api/_batch`. The
    // batch's own unit is its parent, so the probe knows which one it
    // replaces.
    const batchUnit = this.runtimeRules.currentUnit();
    if (batchUnit) {
      unit.parent = batchUnit;
    }
    this.runtimeRules.startRun(unit);
    const entryMetrics: RequestMetrics = {};
    const outerMetrics = this.alepha.store.getUntracked(
      "alepha.request.metrics",
    );
    const start = performance.now();
    let fulfilled = false;
    let value!: T;
    let sizeRecord: BatchEntrySizeRecord | undefined;

    try {
      value = await this.alepha.context.overlay(
        RuntimeRulesProvider.UNIT_KEY,
        unit,
        () =>
          this.alepha.context.overlay(
            "alepha.request.metrics",
            entryMetrics,
            fn,
          ),
      );
      fulfilled = true;
    } finally {
      const durationMs = performance.now() - start;
      if (unit.overrides === undefined && link.rules !== undefined) {
        unit.overrides = link.rules;
      }
      if (unit.silent === undefined && link.silent !== undefined) {
        unit.silent = link.silent;
      }
      if (outerMetrics) {
        this.mergeRequestMetrics(outerMetrics, entryMetrics);
      }

      this.runtimeRules.judge({
        rule: "request.slow-action",
        options: this.serverRules["request.slow-action"],
        measured: durationMs,
        unit: "ms",
        runtimeUnit: unit,
        context: entryMetrics.db
          ? {
              dbQueries: entryMetrics.db.count,
              dbMs: Math.round(entryMetrics.db.durationMs),
            }
          : { dbQueries: 0, dbMs: 0 },
      });

      if (fulfilled && responseSizeOptions?.enabled) {
        const bytes = this.serializedBytes(value);
        const violation = this.runtimeRules.judge({
          rule: "response.too-large",
          options: responseSizeOptions,
          measured: bytes,
          unit: "bytes",
          runtimeUnit: unit,
        });
        sizeRecord = {
          action,
          bytes,
          local: true,
          excludedFromAggregate:
            Boolean(violation) || this.isExcludedFromAggregateSize(unit),
        };
      }

      this.runtimeRules.endRun(unit);
      this.runtimeRules.endUnit(unit);
    }

    return { value, sizeRecord };
  }

  /**
   * Merge a child entry's `alepha.request.metrics` back into the outer
   * batch request's carrier so `Server-Timing` still reports the batch's
   * total database queries and time.
   */
  protected mergeRequestMetrics(
    target: RequestMetrics,
    source: RequestMetrics,
  ): void {
    for (const [name, metric] of Object.entries(source)) {
      if (!metric) {
        continue;
      }
      const existing = target[name];
      if (existing) {
        existing.count += metric.count;
        existing.durationMs += metric.durationMs;
      } else {
        target[name] = {
          count: metric.count,
          durationMs: metric.durationMs,
        };
      }
    }
  }

  /**
   * Whether a local entry's bytes should be excluded from the outer
   * `POST /api/_batch` aggregate `response.too-large` sum because the action
   * opted out, raised its limit, or is excluded from the rule.
   */
  protected isExcludedFromAggregateSize(unit: RuntimeUnit): boolean {
    const options = this.serverRules["response.too-large"];
    const entryLimit = this.runtimeRules.limitOf(
      "response.too-large",
      options,
      unit,
    );
    if (entryLimit === undefined) {
      return true;
    }
    const override = unit.overrides?.["response.too-large"];
    if (!override) {
      return false;
    }
    if (override.enabled === false) {
      return true;
    }
    const outerLimit = this.runtimeRules.limitOf(
      "response.too-large",
      options,
      this.runtimeRules.currentUnit(),
    );
    return (
      override.limit !== undefined &&
      (outerLimit === undefined || override.limit > outerLimit)
    );
  }

  /**
   * Judge the combined size of a batch when multiple non-opted-out entries
   * (or a remote entry) cross `response.too-large` together without any single
   * local entry crossing it on its own.
   *
   * Entries that already violated `response.too-large` individually, or that
   * opted out / raised their limit via `rules`, are excluded so an opted-out
   * action never triggers a violation on `POST /api/_batch`.
   */
  protected judgeBatchAggregateResponseSize(
    outerUnit: RuntimeUnit | undefined,
    entryCount: number,
    records: Array<BatchEntrySizeRecord | undefined>,
  ): void {
    const options = this.serverRules["response.too-large"];
    if (!options?.enabled) {
      return;
    }
    const candidates = records.filter(
      (it): it is BatchEntrySizeRecord =>
        it !== undefined && !it.excludedFromAggregate,
    );
    if (
      candidates.length === 0 ||
      (candidates.length === 1 && candidates[0].local)
    ) {
      return;
    }
    let totalBytes = 0;
    const byAction = new Map<string, number>();
    for (const item of candidates) {
      totalBytes += item.bytes;
      byAction.set(item.action, (byAction.get(item.action) ?? 0) + item.bytes);
    }
    const topActions = [...byAction.entries()]
      .filter(([, bytes]) => bytes > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([action, bytes]) => `${action}:${bytes}`)
      .join(", ");
    this.runtimeRules.judge({
      rule: "response.too-large",
      options,
      measured: totalBytes,
      unit: "bytes",
      runtimeUnit: outerUnit,
      context: {
        entries: entryCount,
        ...(topActions ? { topActions } : {}),
      },
    });
  }

  /**
   * UTF-8 byte length of an entry's JSON-serialized payload, or 0 when absent
   * or unserializable (judging never breaks the response).
   */
  protected serializedBytes(value: unknown): number {
    if (value === undefined) {
      return 0;
    }
    try {
      const json = JSON.stringify(value);
      if (!json) {
        return 0;
      }
      return typeof Buffer !== "undefined"
        ? Buffer.byteLength(json, "utf8")
        : new TextEncoder().encode(json).byteLength;
    } catch {
      return 0;
    }
  }

  /**
   * Run one batch entry. It reaches what a direct HTTP call to this server
   * reaches and nothing more: this server's own actions, and a remote's
   * actions only when the remote is published, with the credentials its
   * proxy route forwards (see
   * {@link RemotePrimitiveProvider.getPublishedRemotes}).
   *
   * The link map is what this server's own code may call, which is not the
   * same set. It holds the actions of every `$remote` declared without
   * `proxy`: such a name is answered as one that does not exist. And it lacks
   * those of a published remote declared `noInternal`, which are looked up
   * on the remote ({@link RemotePrimitiveProvider.publishedLink}).
   */
  protected async followEntry(
    request: ServerRequest,
    entry: {
      action: string;
      params?: Record<string, any>;
      query?: Record<string, any>;
      body?: Record<string, any>;
    },
  ): Promise<unknown> {
    const config = {
      params: entry.params as any,
      query: entry.query as any,
      body: entry.body as any,
    };
    const link = this.linkProvider
      .getServerLinks()
      .find((it) => it.name === entry.action);

    if (link && !link.host) {
      return this.linkProvider.follow(entry.action, config);
    }

    const target = await this.remoteProvider.publishedLink(
      entry.action,
      request.headers,
    );
    if (!target) {
      if (link) {
        throw new ActionNotFoundError({ action: entry.action });
      }
      // Nobody's: refused as any unknown name is.
      return this.linkProvider.follow(entry.action, config);
    }

    return this.remoteProvider.followPublished(target, config, request);
  }

  /**
   * Whether an entry failed because the batch's own client left: the request's
   * signal fired, and the error is that abort. An abort from elsewhere while
   * the client is still there is a failure like any other.
   */
  protected isCutShort(request: ServerRequest, error: unknown): boolean {
    return (
      request.signal.aborted &&
      this.alepha.context.isAbortError(error, request.signal)
    );
  }

  /**
   * The name `ServerRouterProvider.errorHandler` would put on the wire for
   * this error: a declared error's own, a bare `HttpError` named by its
   * status, anything else by its status when it is a known one.
   */
  protected errorName(error: unknown, status: number): string | undefined {
    if (error instanceof HttpError || error instanceof TimeoutError) {
      const name = HttpError.toJSON(error).name;
      return name === HttpError.name
        ? (errorNameByStatus[status] ?? name)
        : name;
    }
    return errorNameByStatus[status];
  }

  /**
   * A declared HTTP error's data minus what the entry already carries
   * (`status`, `requestId`), so a batched 400 keeps its `part` and `issues`.
   *
   * A 5xx loses its `details` in production, and only that, the rule of
   * `ServerRouterProvider.errorHandler`: without the rest, the client could
   * not rebuild a class whose schema has a required field (#Q6797).
   */
  protected errorData(
    error: unknown,
    status: number,
  ): Record<string, any> | undefined {
    if (!(error instanceof HttpError || error instanceof TimeoutError)) {
      return undefined;
    }
    const {
      status: _status,
      requestId: _requestId,
      ...rest
    } = HttpError.toJSON(error).data ?? {};
    if (status >= 500 && this.alepha.isProduction()) {
      delete rest.details;
    }
    return Object.keys(rest).length ? rest : undefined;
  }

  /**
   * Announces a sub-request failure on `server:request:error`, the way the
   * single-request path does from `ServerRouterProvider.errorHandler`.
   *
   * ⚠️ **Not optional bookkeeping.** This endpoint answers 200 with a
   * per-entry error, so `errorHandler` (the only other emitter of that event)
   * never runs for anything that fails in here. Every consumer of the event
   * (the error logger, the log buffer, crash reporting) was therefore blind
   * to the batch, and the batch is the path the React client uses by default:
   * on a client-rendered app it is not some corner of the API surface, it is
   * the whole of it. An app can lose an entire outage this way and see an
   * empty crash inbox throughout.
   *
   * The route reported is the failing action's own, not `/api/_batch`:
   * reports that all blame the batch endpoint name the one route that is
   * always innocent, and group into one useless pile.
   *
   * **The batch's own reply is restored afterwards.** A hook may answer the
   * event by setting a status (that is how a custom error page works, and
   * `errorHandler` explicitly honours it). Here the response is already
   * decided: the failure belongs to one entry, and letting a hook promote it
   * would fail the whole batch, including the entries that succeeded.
   */
  protected async reportSubRequestError(
    request: any,
    action: string,
    error: unknown,
  ): Promise<void> {
    const reply = request.reply;
    const status = reply?.status;
    try {
      await this.alepha.events.emit("server:request:error", {
        request,
        route: this.actionRoute(action) as any,
        error: error as Error,
      });
    } catch (hookError) {
      // A broken observer must never turn a reported failure into a second
      // one, nor take down the entries that succeeded.
      this.log.warn(
        "server:request:error hook failed for a batch entry",
        hookError,
      );
    } finally {
      if (reply) reply.status = status;
    }
  }

  /**
   * The route descriptor (`path` and HTTP `method`) a direct HTTP call to
   * `action` would have hit, prefix included, the same composition
   * {@link LinkProvider.followRemote} performs.
   *
   * Reported rather than the bare link path (and carrying the action's own
   * method instead of inheriting the outer batch's `POST`) so one failing
   * action reads identically whether it failed inside a batch or as its own
   * request (#Q5497). Falls back to the action name when the link is unknown,
   * which is a poorer label but a truthful one.
   */
  protected actionRoute(action: string): { path: string; method?: string } {
    const link =
      this.linkProvider.links.find((it) => it.name === action) ??
      this.remoteProvider.knownPublishedLink(action)?.link;
    if (!link) return { path: action };
    return {
      path: `${link.prefix ?? "/api"}${link.path}`,
      method: link.method ?? "GET",
    };
  }

  /**
   * Cache key for the registry response.
   *
   * Every input {@link isLinkAccessible} reads must appear here, or one
   * identity's registry is served to another:
   *
   * - authentication itself: `$secure()` is auth-only, so an authenticated
   *   user carrying no roles sees strictly more than an anonymous visitor.
   *   Keying on roles alone made both `""`.
   * - the realm: `$secure({ issuers })` filters on it, so realm A and realm B
   *   with identical role names resolve to different link sets.
   * - the permission scope: a scoped credential and an unscoped one with the
   *   same roles see different permissions and different actions, and sharing
   *   an entry hands whichever called second the first one's registry: the
   *   harmful direction is a scoped key receiving the full action list. An
   *   absent scope and an empty one are different identities (`[]` reaches
   *   nothing), so they must not share a key either; an absent scope keeps
   *   the key it always had.
   */
  protected registryCacheKey(user?: UserAccountToken): string {
    if (!user) return "anonymous";
    const roles = user.roles?.slice().sort().join(",") ?? "";
    const key = `user:${user.realm ?? ""}:${roles}`;
    if (user.permissionScope === undefined) {
      return key;
    }
    return `${key}:scope=${user.permissionScope.slice().sort().join(",")}`;
  }

  /**
   * The registry for an identity, built at most once per identity.
   *
   * This is what every caller should reach for. {@link getUserApiLinks} is the
   * uncached computation underneath: roughly 300 accessibility checks, the
   * permission walk, and a round trip to every proxy remote, for a result that
   * is byte-identical for every request with the same identity key.
   *
   * The SSR path used to call the uncached one directly, once per rendered
   * page, while the HTTP route beside it had been caching all along.
   */
  public async getCachedUserApiLinks(
    options: GetApiLinksOptions,
  ): Promise<ApiRegistryResponse> {
    return (await this.registryEntry(options)).response;
  }

  /**
   * The cached response, its serialization and its ETag, as one entry.
   *
   * Serializing here rather than in the route is what lets the two consumers
   * share a cache: SSR inlines the object, the route answers with the string,
   * and neither pays for the other's form.
   */
  protected async registryEntry(
    options: GetApiLinksOptions,
  ): Promise<RegistryCacheEntry> {
    const audiences =
      options.audiences ??
      (await this.admittedAudiences(options.authorization));
    const key =
      audiences.length > 0
        ? `${this.registryCacheKey(options.user)}|audiences=${audiences.join(",")}`
        : this.registryCacheKey(options.user);

    const cached = this.registryCache.get(key);
    if (cached) {
      // Re-insert to mark it as most recently used: a Map iterates in
      // insertion order, which is what makes eviction below an LRU.
      this.registryCache.delete(key);
      this.registryCache.set(key, cached);
      return cached;
    }

    const response = await this.getUserApiLinks({ ...options, audiences });
    const json = JSON.stringify(response);
    const etag = `"${await this.crypto.hash(json)}"`;
    const entry: RegistryCacheEntry = { response, json, etag };

    while (this.registryCache.size >= ServerLinksProvider.MAX_REGISTRY_CACHE) {
      const oldest = this.registryCache.keys().next();
      if (oldest.done) break;
      this.registryCache.delete(oldest.value);
    }
    this.registryCache.set(key, entry);

    return entry;
  }

  /**
   * Retrieves API registry for the user based on their permissions.
   * Will check on local links and remote links.
   */
  public async getUserApiLinks(
    options: GetApiLinksOptions,
  ): Promise<ApiRegistryResponse> {
    const { securityProvider } = this;
    // With its realm's default roles, as every token gets them
    // (`SecurityProvider.createUser`). A sign-in answers with the stored
    // account, which never carries them: an account storing no role, in a
    // realm whose `defaultRoles` is `[]` and whose default role grants the
    // rest, was answered a registry refusing everything, and its first page
    // failed until a reload fetched the registry again with the token.
    const user =
      options.user && securityProvider
        ? {
            ...options.user,
            roles: securityProvider.createUser(options.user, {
              realm: options.user.realm,
            }).roles,
          }
        : options.user;
    // The identity itself, so `getPermissions` applies its permission scope.
    //
    // Nothing on the browser side needs its own copy of that rule:
    // `PermissionRegistryProvider` and `$secure.browser` read the flat
    // `permissions` list and the `actions` this method sends down, so a
    // registry computed for the scoped identity is already narrowed there.
    const securityPermissions =
      securityProvider && user
        ? securityProvider.getPermissions(user)
        : undefined;

    const actions: Record<string, any> = {};
    const permissions: string[] = [];
    // Actions that exist but this caller may not invoke. Collected only for
    // authenticated callers: see `restricted` in apiRegistryResponseSchema.
    const restricted: string[] = [];

    // Collect permissions not related to $action (virtual permissions)
    for (const permission of securityPermissions ?? []) {
      if (
        !permission.path &&
        !permission.method &&
        permission.name &&
        permission.group
      ) {
        permissions.push(`${permission.group}:${permission.name}`);
      }
    }

    const admitted =
      options.audiences ??
      (await this.admittedAudiences(options.authorization));

    // Add local links
    for (const link of this.linkProvider.getServerLinks()) {
      // SKIP REMOTE LINKS, remote links are handled separately for security
      if (link.host) continue;
      // Not even "restricted": to a caller its audience does not admit, an
      // owned action does not exist.
      if (this.hiddenByAudience(link, admitted)) continue;
      if (!this.isLinkAccessible(link, user)) {
        if (user) restricted.push(link.name);
        continue;
      }

      actions[link.name] = {
        path: link.path,
        method: link.method || undefined,
        kind: link.kind,
        contentType: link.contentType,
        service: link.service,
        // The last link of a four-step chain, and the only one that is
        // visible from the client: `$owns({ requires })` folds the permission
        // into `secure.permissions`, `createMiddleware` puts it in the
        // middleware's `[OPTIONS]`, `collectLinks` above copies it onto
        // `link.secured`, and this publishes it. Break any of them and
        // nothing throws - the action simply arrives with no permissions,
        // `can()` falls through to "the action exists", and every write
        // control stays visible for a viewer who may not use it.
        permissions: this.linkProvider.permissionsOfLink(link),
      };
    }

    this.serverTimingProvider.beginTiming("fetchRemoteLinks");
    const remoteResults = await Promise.all(
      this.remoteProvider.getPublishedRemotes().map(async (remote) => {
        const registry = await remote.links(options);
        return { remote, registry };
      }),
    );

    for (const { remote, registry } of remoteResults) {
      const remotePrefix = registry.prefix ?? "/api";

      // Merge remote actions
      for (const [name, action] of Object.entries(registry.actions)) {
        let path = action.path.replace(remotePrefix, "");
        if (action.service) {
          path = `/${action.service}${path}`;
        }

        actions[name] = {
          path,
          method: action.method,
          contentType: action.contentType,
          service: remote.name,
          // Carried across, not recomputed: a remote's gates are the remote's
          // to state, and dropping them here would make a proxied action the
          // one thing in the registry a scope cannot narrow.
          permissions: action.permissions,
        };
      }

      // Merge remote permissions
      if (registry.permissions) {
        permissions.push(...registry.permissions);
      }
    }

    this.serverTimingProvider.endTiming("fetchRemoteLinks");

    return {
      prefix: this.serverApi.prefix,
      actions,
      permissions: permissions.length > 0 ? permissions : undefined,
      restricted: restricted.length > 0 ? restricted : undefined,
    };
  }

  /**
   * Check if a link is accessible by the given user based on security rules.
   */
  protected isLinkAccessible(
    link: HttpClientLink,
    user?: UserAccountToken,
  ): boolean {
    const { securityProvider } = this;

    if (securityProvider && link.secured) {
      if (!user) return false;

      if (typeof link.secured === "object") {
        // issuer check
        if (
          link.secured.issuers?.length &&
          (!user.realm || !link.secured.issuers.includes(user.realm))
        ) {
          return false;
        }

        // role check
        if (link.secured.roles?.length) {
          const hasRole = link.secured.roles.some((role: string) =>
            user.roles?.includes(role),
          );
          if (!hasRole) return false;
        }

        // explicit permission check, in the CALLER'S realm.
        //
        // `checkPermission` takes the realm only from a permission OBJECT;
        // given none it falls back to `realms[0]`, so a second-realm user's
        // roles were looked up among the first realm's and `checkRoles` threw
        // on the first name it could not find - a 500 from an endpoint that
        // runs on every page load, so such a session rendered nothing at all.
        //
        // `$secure`, the gate this registry only mirrors, already calls the
        // realm-aware variant; the two disagreed about the same question.
        // `registryCacheKey` in this same file already keys the response on
        // the realm, and its comment says why: realm A and realm B with
        // identical role names resolve to different link sets. The realm was
        // known to matter here; only this branch was left behind.
        //
        // User-aware, like `$secure` since the permission scope: roles, then
        // the credential's scope, so a scoped key is not told it may invoke
        // an action that will refuse it.
        if (link.secured.permissions?.length) {
          for (const perm of link.secured.permissions) {
            const result = securityProvider.checkUserPermission(user, perm);
            if (!result.isAuthorized) return false;
          }
        }
      }
      // link.secured === true → auth only, user is already checked above
    }

    return true;
  }

  /**
   * What a link publishes about the guard of its action: `true`, or the
   * `$secure` options when it has some, for an action behind a middleware
   * that declares {@link MIDDLEWARE_PROTECTED}. Read from the flag, the same
   * way the router does, rather than from a middleware's name.
   *
   * Only the fields `$secure` defines are copied: the registry is public to
   * any caller who may see the action, and another middleware declaring the
   * flag must not publish whatever else its options hold.
   */
  public securedOptions(
    middlewares: MiddlewareMetadata[],
  ): boolean | SecureOptions | undefined {
    const guard = middlewares.find(
      (it) => it?.meta?.[MIDDLEWARE_PROTECTED] === "true",
    );
    if (!guard) {
      return undefined;
    }
    const options = guard.options as SecureOptions | undefined;
    if (!options) {
      return true;
    }
    const { issuers, roles, permissions, sessionOnly } = options;
    return { issuers, roles, permissions, sessionOnly };
  }
}

export interface GetApiLinksOptions {
  user?: UserAccountToken;
  authorization?: string;
  /**
   * The audiences that admitted the caller, when already known; read from
   * `authorization` otherwise.
   */
  audiences?: string[];
}

/**
 * A kind of caller that sees actions nobody else does: see
 * {@link ServerLinksProvider.registerAudience}.
 */
export interface LinkAudience {
  /** Stable name, part of the registry's cache key. */
  name: string;
  /** Whether this audience owns `link` (hides it from everyone else). */
  owns: (link: HttpClientLink) => boolean;
  /** Whether the caller holding this `authorization` header is admitted. */
  admits: (authorization: string) => boolean | Promise<boolean>;
}

interface RegistryCacheEntry {
  response: ApiRegistryResponse;
  json: string;
  etag: string;
}

interface BatchEntrySizeRecord {
  action: string;
  bytes: number;
  local: boolean;
  excludedFromAggregate: boolean;
}
