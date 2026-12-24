import { Readable as NodeStream } from "node:stream";
import { ReadableStream as NodeWebStream } from "node:stream/web";

import {
  $hook,
  $inject,
  $store,
  Alepha,
  AlephaError,
  coerceScalar,
  type FileLike,
  isFileLike,
  isTypeFile,
  isTypeStream,
  type Middleware,
  PipelineHandler,
  type RequestMetrics,
  RuntimeRulesProvider,
  type RuntimeUnit,
  SchemaValidationError,
  TimeoutError,
  type ZObject,
  type ZType,
  z,
} from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $logger, LogBufferProvider } from "alepha/logger";
import { RouterProvider } from "alepha/router";
import { type Span, Tracer } from "alepha/tracing";

import {
  type ServerResponseOptions,
  serverResponseOptions,
} from "../atoms/serverResponseOptions.ts";
import type { RouteMethod } from "../constants/routeMethods.ts";
import { errorNameByStatus, HttpError } from "../errors/HttpError.ts";
import { ValidationError } from "../errors/ValidationError.ts";
import type { ServerReply } from "../helpers/ServerReply.ts";
import { rawBodyReadMs } from "../helpers/webRequest.ts";
import type {
  RequestConfigSchema,
  ResponseKind,
  ServerRequest,
  ServerRequestConfig,
  ServerRequestData,
  ServerResponse,
  ServerRoute,
  ServerRouteInput,
  ServerRouteMatcher,
  ServerRouteRequestHandler,
} from "../interfaces/ServerRequest.ts";
import { ServerRequestParser } from "../services/ServerRequestParser.ts";
import { ServerRuntimeRules } from "./ServerRuntimeRules.ts";
import { ServerTimingProvider } from "./ServerTimingProvider.ts";

export { type ServerResponseOptions, serverResponseOptions };

/**
 * Main router for all routes server side.
 *
 * Reminder:
 * - $route => generic route
 * - $action => action route (for API calls)
 * - $page => React route (for React SSR)
 */
export class ServerRouterProvider extends RouterProvider<ServerRouteMatcher> {
  /**
   * Stable id, so a container loaded in another module graph (the build's)
   * can reach this provider by name.
   */
  public static readonly id: string = "alepha.server.ServerRouterProvider";

  /**
   * Context key holding the route pattern (`/users/:id`, never the concrete
   * URL) of the request being served, for code that reports what happened
   * during it: an error logged deep inside a handler can say which route it
   * was on. A string key, so a reader on another version of this module
   * reads nothing rather than failing.
   */
  public static readonly ROUTE_KEY = "alepha.server.route";

  /**
   * Statuses the Fetch spec forbids a body on.
   *
   * `new Response(body, { status })` throws a TypeError for any of these on
   * workerd and undici, and Node's http server emits a malformed message.
   */
  protected static readonly NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);

  /**
   * The raw request is the visitor: a page render that reads it is personal
   * (#E78). Framework bookkeeping reads it with `getUntracked`.
   */
  protected readonly requestIsPersonal = $hook({
    on: "configure",
    handler: () => {
      this.alepha.store.markPersonal("alepha.http.request");
    },
  });
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly responseOptions = $store(serverResponseOptions);
  protected readonly routes: ServerRoute[] = [];
  protected readonly serverTimingProvider = $inject(ServerTimingProvider);
  protected readonly serverRequestParser = $inject(ServerRequestParser);
  protected readonly logBuffer = $inject(LogBufferProvider);
  protected readonly tracer = $inject(Tracer);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly serverRuntimeRules = $inject(ServerRuntimeRules);
  protected readonly queryKeysCache = new WeakMap<object, string[]>();
  protected readonly globalMiddlewareRegistry: GlobalMiddlewareEntry[] = [];

  /**
   * The requests being served: added when the router takes one, removed at
   * `server:response:end`. What a rule that cannot see the request it
   * judges (a blocked event loop) attributes to.
   */
  protected readonly inFlight = new Set<RuntimeUnit>();

  /**
   * The requests being served right now, as runtime units.
   */
  public inFlightRequests(): ReadonlySet<RuntimeUnit> {
    return this.inFlight;
  }

  /**
   * Get cached keys for a query schema, computing them lazily on first access.
   */
  protected getQuerySchemaKeys(schema: ZObject): string[] {
    let keys = this.queryKeysCache.get(z.schema.shape(schema));
    if (!keys) {
      keys = Object.keys(z.schema.shape(schema));
      this.queryKeysCache.set(z.schema.shape(schema), keys);
    }
    return keys;
  }

  public pushMiddleware(
    pattern: string,
    middleware: Middleware[],
    options?: PushMiddlewareOptions,
  ): void {
    this.globalMiddlewareRegistry.push({ pattern, middleware, ...options });
    for (const route of this.routes) {
      if (
        this.matchesMiddlewarePattern(route.path, pattern) &&
        this.matchesMiddlewareFilter(route, options)
      ) {
        route.handler.use(...middleware);
      }
    }
  }

  /**
   * Check if a route passes the middleware filter options (method, exclude).
   */
  protected matchesMiddlewareFilter(
    route: ServerRoute,
    options?: PushMiddlewareOptions,
  ): boolean {
    if (options?.method) {
      const methods = Array.isArray(options.method)
        ? options.method
        : [options.method];
      if (
        route.method &&
        !methods.includes(route.method.toUpperCase() as RouteMethod)
      ) {
        return false;
      }
    }
    if (options?.exclude) {
      for (const exclude of options.exclude) {
        if (
          this.matchesMiddlewarePattern(
            route.path,
            `${exclude.replace(/\/+$/, "")}/*`,
          )
        ) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Check if a route path matches a pattern.
   * Wildcard `*` at end = prefix match, otherwise exact match.
   */
  protected matchesPattern(routePath: string, pattern: string): boolean {
    if (pattern.endsWith("*")) {
      return routePath.startsWith(pattern.slice(0, -1));
    }
    return routePath === pattern;
  }

  /**
   * Whether a middleware registered for `pattern` covers a route path. A
   * prefix pattern (`/admin/*`) covers the prefix itself (`/admin`) as well as
   * what is under it: a guard on a path family that left its root open would
   * be a hole. `/administrator` is another path. A pattern with no wildcard
   * covers that one path.
   *
   * Both sides are compared as the router's own segments
   * ({@link middlewareSegments}), so the answer is the one the router gives a
   * request: case, a doubled or missing slash and the name of a param make no
   * difference. A param in the pattern covers whatever the route has at that
   * position; a static segment covers only itself, so a prefix does not
   * reach a route that gets there through a param or a catch-all of its own
   * (`/:section/users`, `/*`).
   */
  protected matchesMiddlewarePattern(
    routePath: string,
    pattern: string,
  ): boolean {
    const prefix = pattern.endsWith("/*");
    const wanted = this.middlewareSegments(
      prefix ? pattern.slice(0, -2) : pattern,
    );
    const declared = this.middlewareSegments(routePath);
    if (
      prefix
        ? declared.length < wanted.length
        : declared.length !== wanted.length
    ) {
      return false;
    }
    return wanted.every((segment, index) => {
      const other = declared[index];
      if (segment.kind === "param") {
        return true;
      }
      return (
        segment.kind === other.kind &&
        (segment.kind !== "static" ||
          (other.kind === "static" && segment.part === other.part))
      );
    });
  }

  /**
   * A declared path as the segments the router matches on: {@link parse},
   * given the path the way {@link createRoute} hands it over. The root is no
   * segment at all.
   */
  protected middlewareSegments(path: string) {
    return this.parse({
      path: `/${path}`.replace(/\/+/g, "/"),
    } as ServerRouteMatcher).filter(
      (segment) => segment.kind !== "static" || segment.part !== "",
    );
  }

  /**
   * Get all registered routes, optionally filtered by a pattern.
   *
   * Pattern accept simple wildcard '*' at the end.
   * Example: '/api/*' will match all routes starting with '/api/' but '/api/' will match only that exact route.
   */
  public getRoutes(pattern?: string): ServerRoute[] {
    if (pattern) {
      return this.routes.filter((route) =>
        this.matchesPattern(route.path, pattern),
      );
    }
    return this.routes;
  }

  /**
   * A stand-in for a route of a class not created yet (#Q3403): listed among
   * the routes (CORS reads them), and matched by the trie with `onHit` as
   * its raw handler. The class's real route, created with the same method
   * and path, replaces both.
   */
  public createPlaceholder(
    method: string,
    path: string,
    onHit: ServerRouteRequestHandler,
  ): void {
    const route = {
      method: method.toUpperCase() as RouteMethod,
      path,
      placeholder: true,
      silent: true,
      handler: new PipelineHandler(() => undefined),
    } as ServerRoute;
    this.routes.push(route);
    this.push({
      path: `/${route.method}/${path}`.replace(/\/+/g, "/"),
      placeholder: true,
      handler: onHit,
    });
  }

  /**
   * The route that replaced a placeholder, for the request the placeholder
   * matched, with the request's params rewritten to that route's own.
   *
   * ⚠️ The placeholder matched on its OWN path: the pages' `GET /*` captures
   * the whole path as `*` and names nothing else, so a page at
   * `/:projectSlug/request` answered through it with no `projectSlug` and
   * failed its schema, on the first page request of every process (#Q3855).
   * The params are rewritten in place because the request object is the
   * placeholder caller's, and per request: `match` hands out copies.
   *
   * Undefined when the path still reaches a placeholder, or nothing.
   */
  public matchReplacement(
    method: string,
    request: ServerRequestData,
  ): ServerRouteMatcher | undefined {
    const { route, params } = this.match(
      `/${method.toUpperCase()}${request.url.pathname}`,
    );
    if (!route || route.placeholder) {
      return undefined;
    }
    const own = request.params as Record<string, string>;
    for (const key of Object.keys(own)) {
      delete own[key];
    }
    Object.assign(own, params);
    return route;
  }

  /**
   * Create a new server route.
   *
   * Accepts both `PipelineHandler` and plain handler functions.
   * Plain functions are auto-wrapped in `PipelineHandler`.
   */
  public createRoute<TConfig extends RequestConfigSchema = RequestConfigSchema>(
    input: ServerRouteInput<TConfig>,
  ): void {
    // Auto-wrap plain function handlers in PipelineHandler
    if (!(input.handler instanceof PipelineHandler)) {
      (input as any).handler = new PipelineHandler(input.handler);
    }

    const route = input as unknown as ServerRoute<TConfig>;
    route.method ??= "GET";
    route.method = route.method.toUpperCase() as RouteMethod;
    this.runtimeRules.assertOverrides(
      `${route.method} ${route.path}`,
      route.rules,
    );

    // A real route takes its placeholder's place (#Q3402): in the list here,
    // and in the trie below, where pushing the same path replaces the node's
    // route.
    if (!route.placeholder) {
      const index = this.routes.findIndex(
        (it) =>
          it.placeholder &&
          it.method === route.method &&
          it.path === route.path,
      );
      if (index !== -1) {
        this.routes.splice(index, 1);
      }
    }

    this.routes.push(route);

    for (const entry of route.placeholder
      ? []
      : this.globalMiddlewareRegistry) {
      if (this.matchesMiddlewarePattern(route.path, entry.pattern)) {
        if (this.matchesMiddlewareFilter(route, entry)) {
          route.handler.use(...entry.middleware);
        }
      }
    }

    const path = `/${route.method}/${route.path}`.replace(/\/+/g, "/");
    const responseKind = this.getResponseType(route.schema);

    this.log.trace(`Create route ${path}`);

    this.push({
      path,
      handler: (rawRequest) => {
        const request =
          this.serverRequestParser.createServerRequest(rawRequest);
        const end: ResponseEnd = {
          unit: this.runtimeRules.createUnit({
            kind: "request",
            route: route.path,
            method: route.method,
            overrides: route.rules,
            silent: route.silent,
          }),
          metrics: {},
          ended: false,
        };
        this.inFlight.add(end.unit);

        return this.alepha.context.run(
          () => this.traceRequest(request, route, responseKind, end),
          {
            context: this.getContextId(rawRequest.headers),
            // The request's own signal, aborted on client disconnect, so
            // everything the handler calls inherits it (#E85).
            signal: request.signal,
            [ServerRouterProvider.ROUTE_KEY]: route.path,
            // What the request spends on the database and other resources,
            // filled by the layers that do the work and written out by
            // `ServerRequestMetricsProvider` (#Q5164).
            "alepha.request.metrics": end.metrics,
            // The unit the runtime rules judge (`RuntimeRulesProvider`).
            [RuntimeRulesProvider.UNIT_KEY]: end.unit,
            // Retains this request's log entries so that a `server:request:error`
            // consumer can ship them as breadcrumbs. Contributes nothing to
            // the context when buffering is disabled.
            ...this.logBuffer.seed(),
          },
        );
      },
    });
  }

  /**
   * {@link processRequest} under the request's root span: named
   * `<METHOD> <route pattern>`, never the raw URL, which holds ids. An
   * incoming `traceparent` continues the caller's trace.
   *
   * The span ends with the response ({@link endResponse}), not when the
   * handler returns: a streamed body (SSR) ends it at its end, its error or
   * its cancel. A 5xx marks it failed; a 4xx does not.
   */
  protected traceRequest(
    request: ServerRequest,
    route: ServerRoute,
    responseKind: ResponseKind,
    end: ResponseEnd,
  ): ReturnType<ServerRouterProvider["processRequest"]> {
    if (!this.tracer.recording && !request.headers.traceparent) {
      return this.processRequest(request, route, responseKind, end);
    }
    const method = route.method ?? "GET";
    return this.tracer.startRoot(
      `${method} ${route.path}`,
      {
        kind: "server",
        manualEnd: true,
        traceparent: request.headers.traceparent,
        attributes: {
          "http.request.method": method,
          "http.route": route.path,
          "url.scheme": request.url.protocol.replace(":", ""),
        },
      },
      (span) => {
        if (span.recording) {
          end.span = span;
        }
        return this.processRequest(request, route, responseKind, end);
      },
    );
  }

  /**
   * Watch `body` until it has been sent, then {@link endResponse}. A
   * buffered body is measured here, before the `server:response:after`
   * hooks compress it; a web stream is wrapped once, counting its bytes as
   * they are read, and ends the response at its end, its error or its
   * cancel, or when the client leaves. A Node stream ends it on its own
   * events, and is not counted: reading it here would switch it to flowing
   * mode. A stream with a declared `content-length` is measured by it and
   * not wrapped, so the response is over once it is handed back.
   */
  protected watchBody(
    body: unknown,
    request: ServerRequest,
    route: ServerRoute,
    end: ResponseEnd,
  ): unknown {
    if (body == null) {
      end.bytes = 0;
      return body;
    }
    if (typeof body === "string") {
      end.bytes = Buffer.byteLength(body);
      return body;
    }
    if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
      end.bytes = body.byteLength;
      return body;
    }
    // A stream whose length is declared (a proxied answer, a file) is
    // measured by its header and left as it is: wrapping it would make it a
    // stream of unknown length, and workerd then drops the `content-length`
    // the upstream sent.
    // A HEAD answers with no body: the stream is dropped, never sent.
    if (request.method?.toUpperCase() === "HEAD") {
      return body;
    }
    const length = request.reply.headers["content-length"];
    if (length !== undefined && length !== "") {
      const declared = Number(length);
      end.bytes = Number.isFinite(declared) ? declared : undefined;
      return body;
    }
    const finish = (outcome: ResponseOutcome, error?: unknown) =>
      this.endResponse(request, route, end, outcome, error);
    const aborted = () => finish("aborted");
    // The client already left: nobody will read the stream, and an abort
    // listener added now would never fire.
    if (request.signal?.aborted) {
      finish("aborted");
      return body;
    }
    if (body instanceof NodeWebStream) {
      end.streaming = true;
      end.bytes = 0;
      request.signal?.addEventListener("abort", aborted, { once: true });
      const reader = body.getReader();
      return new NodeWebStream({
        pull: async (controller) => {
          try {
            const { done, value } = await reader.read();
            if (done) {
              finish("sent");
              controller.close();
              return;
            }
            end.bytes =
              (end.bytes ?? 0) +
              (typeof value === "string"
                ? Buffer.byteLength(value)
                : ((value as { byteLength?: number })?.byteLength ?? 0));
            controller.enqueue(value);
          } catch (error) {
            finish("error", error);
            controller.error(error);
          }
        },
        cancel: async (reason) => {
          finish("aborted");
          await reader.cancel(reason);
        },
      });
    }
    if (body instanceof NodeStream) {
      end.streaming = true;
      request.signal?.addEventListener("abort", aborted, { once: true });
      body.once("end", () => finish("sent"));
      body.once("error", (error) => finish("error", error));
      body.once("close", () => finish("sent"));
      return body;
    }
    return body;
  }

  /**
   * The response is over: sent, cut short by its client, or failed. Runs
   * once per request, whichever comes first: ends the root span, leaves the
   * in-flight set, fires `server:response:end` and ends the runtime unit.
   *
   * For a streamed body this runs where the stream ends, outside the
   * request's async context: `server:response:end` carries what a listener
   * needs (the unit, the metrics carrier) rather than leave it to be read
   * from the context.
   */
  protected endResponse(
    request: ServerRequest,
    route: ServerRoute,
    end: ResponseEnd,
    outcome: ResponseOutcome,
    error?: unknown,
  ): void {
    if (end.ended) {
      return;
    }
    end.ended = true;
    this.inFlight.delete(end.unit);
    const status =
      outcome === "aborted"
        ? (request.reply.status ?? 499)
        : (end.status ?? (outcome === "error" ? 500 : 200));
    if (end.span) {
      end.span.setAttribute("http.response.status_code", status);
      if (error !== undefined) {
        this.tracer.fail(end.span, error);
      } else if (status >= 500) {
        end.span.setStatus("error");
      }
      end.span.end();
    }
    const done = this.alepha.events.dispatch(
      "server:response:end",
      {
        route,
        request,
        status,
        outcome,
        bytes: end.bytes,
        streamed: end.streaming === true,
        file: end.file === true,
        durationMs: this.runtimeRules.now() - end.unit.startedAt,
        metrics: end.metrics,
        unit: end.unit,
      },
      true,
    );
    if (done) {
      done.catch(() => undefined);
    }
    this.runtimeRules.endUnit(end.unit);
  }

  /**
   * Get or generate a context ID from request headers.
   *
   * It first checks for common headers like 'x-request-id' or 'x-correlation-id' that may be set by proxies or clients.
   * If none of these headers are present, it generates a new UUID to ensure uniqueness.
   *
   * Note: In production environments, it's recommended to have a proxy (e.g. Nginx, Cloudflare) that sets a consistent request ID header for better traceability across services.
   */
  protected getContextId(headers: Record<string, string>): string {
    // note: we trust these headers as all our environments are behind a proxy
    return (
      headers["x-request-id"] ||
      headers["x-correlation-id"] ||
      this.crypto.randomUUID()
    );
  }

  /**
   * Process an incoming request through the full lifecycle:
   * `server:request:before`, the handler (or the error handler),
   * `server:response:before`, the response, `server:response:after`.
   */
  protected async processRequest(
    request: ServerRequest,
    route: ServerRoute,
    responseKind: ResponseKind,
    end: ResponseEnd,
  ) {
    try {
      return await this.respond(request, route, responseKind, end);
    } catch (error) {
      // A hook of the response phase threw: the request is over, and fails.
      end.status = 500;
      this.endResponse(request, route, end, "error", error);
      throw error;
    }
  }

  /**
   * {@link processRequest}'s body: the handler or the error handler, the
   * response hooks, then the response, watched until it has been sent.
   */
  protected async respond(
    request: ServerRequest,
    route: ServerRoute,
    responseKind: ResponseKind,
    end: ResponseEnd,
  ) {
    try {
      await this.runRouteHandler(route, request, responseKind);
    } catch (error) {
      if (this.isRequestAborted(request, error)) {
        const aborted = this.abortedResponse(route, request);
        end.status = aborted.status;
        this.endResponse(request, route, end, "aborted");
        return aborted;
      }
      await this.errorHandler(route, request, error as Error);
    }

    const payload = { request, route, response: undefined as any };
    // `dispatch`, not `emit`: three events per request, and when every hook
    // is synchronous (the common case) awaiting nothing still cost an async
    // frame and a microtask each.
    const sent = this.alepha.events.dispatch(
      "server:response:before",
      payload,
      true,
    );
    if (sent) await sent;

    const reply = request.reply;
    // Default status: 200 when there is a body, 204 otherwise. `!= null`, not
    // truthiness: an empty string is a body.
    const status = reply.status ?? (reply.body != null ? 200 : 204);
    const response = {
      status,
      headers: reply.headers,
      // A null-body status must not carry one. A handler that sets 204 and
      // still returns a value (`reply.status = 204; return {}`) is easy to
      // write and reads as harmless, but `new Response(body, { status: 204 })`
      // is a TypeError on workerd and malformed on Node. Drop the body here,
      // once, rather than asking every handler and every adapter to remember.
      body: ServerRouterProvider.NULL_BODY_STATUSES.has(status)
        ? undefined
        : (reply.body as any),
    };
    if (reply.native) {
      (response as ServerResponse).native = reply.native;
    }

    payload.response = response;
    end.status = status;
    end.file = responseKind === "file" || this.fileReplies.has(reply);
    // Watched before the `server:response:after` hooks: the size is the
    // body's before compression, and a stream is wrapped once, under the
    // compressor, which reads it to its end.
    const watched = this.watchBody(response.body, request, route, end);
    response.body = watched as typeof response.body;
    const done = this.alepha.events.dispatch(
      "server:response:after",
      payload,
      true,
    );
    if (done) await done;

    // A buffered body is sent once handed back. A stream a hook dropped (a
    // `304`) is never read, so its end never comes.
    if (!end.streaming || response.body == null) {
      this.endResponse(request, route, end, "sent");
    }

    return response;
  }

  /**
   * Run the route handler with request validation and response serialization.
   */
  protected async runRouteHandler(
    route: ServerRoute,
    request: ServerRequest,
    responseKind: ResponseKind,
  ) {
    // Built-in hooks: body parsing, security, logging
    const before = this.alepha.events.dispatch("server:request:before", {
      request,
      route,
    });
    if (before) await before;

    // A hook (e.g. CORS preflight) may have already written the response
    const reply = request.reply;
    if (reply.body || (reply.status && reply.status >= 200)) {
      return;
    }

    // The route's own path and method, for what keys on the route rather
    // than on the URL (the ETag and page caches).
    request.metadata.routePath = route.path;
    request.metadata.routeMethod = route.method;

    // Make the request available to handlers via alepha.context
    this.alepha.set("alepha.http.request", request);

    const timing = this.serverTimingProvider;

    timing.beginTiming("validateRequest");
    try {
      this.validateRequest(route, request);
    } finally {
      timing.endTiming("validateRequest");
    }

    timing.beginTiming("runHandler");
    // Timed for `request.slow-action` from here: after the body was parsed
    // and the request validated, so a slow upload is not a slow handler.
    // Raw-body routes that omit `schema.body` and drain the stream via
    // `readRawBody(request.raw)` inside the handler have that upload time
    // excluded as well (#Q5593).
    const unit = this.runtimeRules.currentUnit();
    const rawBodyBefore = rawBodyReadMs(request.raw);
    const handlerStarted = this.runtimeRules.now();
    try {
      const result = await route.handler.run(request);
      if (result !== undefined) {
        reply.body = result;
      }
    } finally {
      timing.endTiming("runHandler");
      if (unit) {
        const rawBodyMs = rawBodyReadMs(request.raw) - rawBodyBefore;
        unit.state.handlerMs = Math.max(
          0,
          this.runtimeRules.now() - handlerStarted - rawBodyMs,
        );
      }
    }

    timing.beginTiming("serializeResponse");
    try {
      this.serializeResponse(route, reply, responseKind, request);
    } finally {
      timing.endTiming("serializeResponse");
    }
  }

  /**
   * The body of a file reply: the whole file, or the part a `Range` header
   * asks for.
   *
   * A file that knows its size gets a `content-length`. One that can also be
   * sliced (`FileLike.slice`: a file on disk, bytes in memory), on a route
   * that has not opted out (`ranges: false`), advertises
   * `accept-ranges: bytes` and answers a single `bytes=` range of a GET or
   * HEAD with `206 Partial Content`, reading only that part. An unsatisfiable
   * range is a `416` with `content-range: bytes *\/<size>`. Several ranges, a
   * malformed header, or an `If-Range` that does not match the reply's
   * `etag` / `last-modified` get the whole file with `200`, as RFC 9110
   * allows.
   */
  protected serializeFile(
    route: ServerRoute,
    reply: ServerReply,
    file: FileLike,
    request?: ServerRequest,
  ): void {
    const headers = reply.headers;
    const size = file.size;
    const rangeable =
      size > 0 && typeof file.slice === "function" && route.ranges !== false;

    if (size > 0) {
      headers["content-length"] = String(size);
    }
    if (rangeable) {
      headers["accept-ranges"] = "bytes";
    }

    const method = request?.method?.toUpperCase();
    const rangeHeader = request?.headers.range;
    if (
      !rangeable ||
      !rangeHeader ||
      (method !== "GET" && method !== "HEAD") ||
      (reply.status !== undefined && reply.status !== 200) ||
      !this.ifRangeMatches(request?.headers["if-range"], headers)
    ) {
      reply.body = file.stream();
      return;
    }

    const range = this.parseRange(rangeHeader, size);
    if (range === undefined) {
      reply.body = file.stream();
      return;
    }

    if (range === "unsatisfiable") {
      reply.status = 416;
      headers["content-range"] = `bytes */${size}`;
      headers["content-length"] = "0";
      delete (headers as Record<string, unknown>)["content-type"];
      delete (headers as Record<string, unknown>)["content-disposition"];
      reply.body = undefined;
      return;
    }

    const [start, end] = range;
    reply.status = 206;
    headers["content-range"] = `bytes ${start}-${end}/${size}`;
    headers["content-length"] = String(end - start + 1);
    reply.body = file.slice!(start, end + 1).stream();
  }

  /**
   * One `bytes=` range of a `Range` header, as inclusive `[start, end]`
   * clamped to the file; `"unsatisfiable"` when it starts past the end (or
   * asks for the last 0 bytes); `undefined` for a header to ignore: another
   * unit, several ranges, or anything malformed.
   */
  protected parseRange(
    header: string,
    size: number,
  ): [number, number] | "unsatisfiable" | undefined {
    const match = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
    if (!match) return undefined;
    const [, from, to] = match;
    if (from === "" && to === "") return undefined;

    if (from === "") {
      // `bytes=-n`: the last n bytes.
      const length = Number(to);
      if (length === 0) return "unsatisfiable";
      return [Math.max(0, size - length), size - 1];
    }

    const start = Number(from);
    const end = to === "" ? size - 1 : Number(to);
    if (end < start) return undefined;
    if (start >= size) return "unsatisfiable";
    return [start, Math.min(end, size - 1)];
  }

  /**
   * Whether an `If-Range` precondition lets a range through (RFC 9110
   * section 13.1.5): absent, it does. An entity tag must equal the reply's
   * `etag` by strong comparison, so a weak tag on either side never matches;
   * a date must equal the reply's `last-modified` exactly. A reply with no
   * such validator, or a mismatch, means the whole file.
   *
   * The ETag middleware only hashes string bodies, so a file reply has a
   * validator only when its handler sets one
   * (`reply.setHeader("etag", ...)` or `"last-modified"`).
   */
  protected ifRangeMatches(
    ifRange: string | undefined,
    headers: Record<string, string | undefined>,
  ): boolean {
    if (!ifRange) return true;
    const value = ifRange.trim();
    if (value.startsWith('"') || value.startsWith("W/")) {
      const etag = headers.etag;
      if (!etag || etag.startsWith("W/") || value.startsWith("W/")) {
        return false;
      }
      return etag === value;
    }
    const lastModified = headers["last-modified"];
    return !!lastModified && lastModified === value;
  }

  /**
   * Transform reply body based on response kind and route schema.
   */
  public serializeResponse(
    route: ServerRoute,
    reply: ServerReply,
    responseKind: ResponseKind,
    request?: ServerRequest,
  ): void {
    const headers = reply.headers;

    if (responseKind === "json" && route.schema?.response) {
      headers["content-type"] = "application/json";
      reply.body = this.encodeResponse(route.schema.response, reply.body);
      return;
    }

    // An optional or nullable file that is absent is no content, like any
    // other absent response. A required one missing is refused below.
    const absentFile =
      responseKind === "file" &&
      reply.body == null &&
      z.schema.unwrap(route.schema?.response) !== route.schema?.response;

    if (responseKind === "file" && !absentFile) {
      if (!isFileLike(reply.body)) {
        throw new HttpError(
          { status: 500 },
          { message: "Invalid response body - not a file" },
        );
      }
      this.replyWithFile(route, reply, reply.body, request);
      return;
    }

    if (responseKind === "text") {
      reply.body = reply.body == null ? "" : String(reply.body);
      // Detect HTML responses (starts with <!DOCTYPE html>)
      if (reply.body.startsWith("<!DOCTYPE html>")) {
        headers["content-type"] ??= "text/html; charset=UTF-8";
      } else {
        headers["content-type"] ??= "text/plain";
      }
      return;
    }

    if (reply.body == null || responseKind === "void") {
      delete (headers as Record<string, unknown>)["content-type"];
      reply.body = undefined;
      return;
    }

    // A file returned for a union that allows one (#Q6308).
    if (
      isFileLike(reply.body) &&
      route.schema?.response &&
      this.withoutBinary(route.schema.response) !== route.schema.response
    ) {
      this.replyWithFile(route, reply, reply.body, request);
      return;
    }

    if (Buffer.isBuffer(reply.body)) {
      headers["content-type"] ??= "application/octet-stream";
      return;
    }

    // Any other binary: an `ArrayBuffer`, or a view onto one (a `Uint8Array`
    // that is not a `Buffer`, another typed array, a `DataView`). These used
    // to reach the JSON branch below like any object, so an `ArrayBuffer`
    // went out as `{}` and a `Uint8Array` as an object of its indices. The
    // body becomes a `Buffer` over the same bytes because a `Buffer` is what
    // every later stage already handles: HEAD measures it, the compressor and
    // the ETag hash read it, and both server providers write it.
    if (reply.body instanceof ArrayBuffer || ArrayBuffer.isView(reply.body)) {
      headers["content-type"] ??= "application/octet-stream";
      reply.body = this.toBuffer(reply.body);
      return;
    }

    if (
      reply.body instanceof NodeWebStream ||
      reply.body instanceof NodeStream
    ) {
      headers["content-type"] ??= "application/octet-stream";
      return;
    }

    // Plain objects/arrays → auto-serialize as JSON. A declared response is
    // encoded by its schema whatever its kind (optional, nullable, union,
    // tuple...): this is where undeclared fields are dropped (#Q6305).
    if (typeof reply.body === "object") {
      headers["content-type"] ??= "application/json";
      reply.body = route.schema?.response
        ? this.encodeResponse(route.schema.response, reply.body)
        : JSON.stringify(reply.body);
      return;
    }

    headers["content-type"] ??= "text/plain";
    reply.body = String(reply.body);
  }

  /**
   * The replies that answered a file, for `server:response:end`: a union
   * tells it from an object only once the handler returned.
   */
  protected readonly fileReplies = new WeakSet<ServerReply>();

  /**
   * Answer a file: its type, its name, then its bytes.
   */
  protected replyWithFile(
    route: ServerRoute,
    reply: ServerReply,
    file: FileLike,
    request?: ServerRequest,
  ): void {
    this.fileReplies.add(reply);
    reply.headers["content-type"] = file.type;
    reply.headers["content-disposition"] = this.formatContentDisposition(
      file.name,
    );
    this.serializeFile(route, reply, file, request);
  }

  /**
   * What a handler returned, shaped by the action's response schema, for a
   * caller in the same process: undeclared fields are dropped. A file, a
   * stream or bytes pass as they are where the schema allows a file or a
   * stream, since neither can be checked by a schema.
   */
  public validateResponse(schema: ZType, body: unknown): unknown {
    if (isTypeFile(schema)) {
      return body;
    }
    if (body == null || this.withoutBinary(schema) === schema) {
      return this.alepha.codec.validate(schema, body);
    }
    return this.isBinary(body)
      ? body
      : this.alepha.codec.validate(this.objectShape(schema), body);
  }

  /**
   * Whether a body is a file, a stream or bytes, which no JSON schema shapes.
   */
  protected isBinary(body: unknown): boolean {
    return (
      isFileLike(body) ||
      body instanceof ArrayBuffer ||
      ArrayBuffer.isView(body) ||
      body instanceof NodeWebStream ||
      body instanceof NodeStream
    );
  }

  /**
   * {@link withoutBinary}'s answers, by schema: a codec compiles a schema
   * once, so the same one must come back for every request.
   */
  protected readonly shapes = new WeakMap<ZType, ZType | undefined>();

  /**
   * A union's schema without its file and stream members, at any depth: those
   * accept any value, so the union would match one first and drop nothing from
   * an object (#Q6308). The very same schema when it holds none, `undefined`
   * when it holds nothing else.
   */
  protected withoutBinary(schema: ZType): ZType | undefined {
    if (this.shapes.has(schema)) {
      return this.shapes.get(schema);
    }
    let shape: ZType | undefined = schema;
    const union = z.schema.unwrap(schema);
    if (z.schema.isUnion(union)) {
      const options = z.schema.options(union) as ZType[];
      const kept = options
        .filter((it) => !isTypeFile(it) && !isTypeStream(it))
        .map((it) => this.withoutBinary(it))
        .filter((it) => it !== undefined);
      if (
        kept.length !== options.length ||
        kept.some((it, i) => it !== options[i])
      ) {
        shape = kept.length > 1 ? z.union(kept as [ZType, ZType]) : kept.at(0);
      }
    }
    this.shapes.set(schema, shape);
    return shape;
  }

  /**
   * The schema that shapes an object answered under `schema`. An object where
   * only a file or a stream may be is refused, as it is for `z.file()` alone.
   */
  protected objectShape(schema: ZType): ZType {
    const shape = this.withoutBinary(schema);
    if (!shape) {
      throw new HttpError(
        { status: 500 },
        { message: "Invalid response body - not a file" },
      );
    }
    return shape;
  }

  /**
   * The JSON text of a response body, shaped by its schema.
   *
   * In production the schema shapes and type-checks the response but skips
   * its constraint checks, unless `serverResponseOptions` says `always`: a
   * handler's own output is not untrusted input, and the checks were most of
   * the cost of encoding it.
   */
  protected encodeResponse(schema: ZType, body: unknown): string {
    const checks =
      this.responseOptions.checks === "always" || !this.alepha.isProduction();
    return this.alepha.codec.encode(this.objectShape(schema), body, {
      as: "string" as const,
      ...(checks ? {} : { checks: false as const }),
    });
  }

  /**
   * Build a `Content-Disposition: attachment` header value safe for both Fetch
   * `Headers` (ByteString) and Node's HTTP header validator (printable ASCII).
   *
   * ASCII control characters (`0x00–0x1F`, `0x7F`) are stripped. Pure printable
   * ASCII names emit `filename="<escaped>"` alone. Names carrying non-ASCII
   * characters also emit an RFC 5987 / RFC 6266 `filename*=UTF-8''<encoded>`
   * parameter alongside an ASCII fallback in `filename="..."`.
   */
  protected formatContentDisposition(filename: string): string {
    // Strip ASCII control characters (0x00–0x1F, 0x7F) to prevent header injection
    // and Node/Web Headers validation errors.
    let cleaned = "";
    for (let i = 0; i < filename.length; i++) {
      const code = filename.charCodeAt(i);
      if (code >= 0x20 && code !== 0x7f) {
        cleaned += filename[i];
      }
    }

    if (!/[^\x20-\x7E]/.test(cleaned)) {
      const escaped = cleaned.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
      return `attachment; filename="${escaped}"`;
    }

    const fallback = cleaned
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/[^\x20-\x7E]/gu, "_")
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"');

    const wellFormed = cleaned.replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      "\uFFFD",
    );
    const encoded = encodeURIComponent(wellFormed).replace(
      /['()*]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );

    return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
  }

  /**
   * A `Buffer` over the bytes of an `ArrayBuffer` or of a view onto one,
   * without copying them. A view's window is honoured: `view.buffer` alone is
   * the whole backing store, which for a `subarray` is more than the body.
   */
  protected toBuffer(body: ArrayBuffer | ArrayBufferView): Buffer {
    return body instanceof ArrayBuffer
      ? Buffer.from(body)
      : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }

  /**
   * Determine response type based on route schema.
   */
  protected getResponseType(schema?: RequestConfigSchema): ResponseKind {
    if (schema?.response) {
      if (
        z.schema.isObject(schema.response) ||
        z.schema.isRecord(schema.response) ||
        z.schema.isArray(schema.response)
      ) {
        return "json";
      }

      if (
        z.schema.isString(schema.response) ||
        z.schema.isInteger(schema.response) ||
        z.schema.isNumber(schema.response) ||
        z.schema.isBoolean(schema.response)
      ) {
        return "text";
      }

      if (isTypeFile(schema.response)) {
        return "file";
      }

      if (z.schema.isVoid(schema.response)) {
        return "void";
      }
    }

    return "any";
  }

  /**
   * Whether `error` is this request's own abort: its signal fired (the
   * client disconnected) and the error is that abort, not a failure that
   * happened to follow it.
   *
   * An abort elsewhere (a fetch with its own signal, another request) is
   * not this request's, and reports like any other error.
   */
  protected isRequestAborted(request: ServerRequest, error: unknown): boolean {
    return (
      request.signal.aborted &&
      this.alepha.context.isAbortError(error, request.signal)
    );
  }

  /**
   * The outcome of a request cut short by its client: one debug line, with
   * 499 as the status it would have had. Never `server:request:error`, never
   * the response hooks, nothing logged as an error: nobody is listening, and
   * a disconnect is not a failure to report (#E85).
   */
  protected abortedResponse(route: ServerRoute, request: ServerRequest) {
    const reason = request.signal.reason;
    this.log.debug(
      `${request.method} ${request.url.pathname} 499 (aborted: ${
        reason instanceof Error ? reason.message : String(reason)
      })`,
      { route: route.path },
    );
    const reply = request.reply;
    reply.body = null;
    reply.status = 499;
    return { status: 499, headers: reply.headers, body: undefined };
  }

  /**
   * Handle errors during request processing.
   */
  protected async errorHandler(
    route: ServerRoute,
    request: ServerRequest,
    error: Error,
  ) {
    // `throw "text"`, `throw null`, a promise rejected with a string: what
    // follows reads the thrown value as an object, so anything else becomes
    // an error carrying it and takes the 500 path like any unknown error.
    if (typeof error !== "object" || error === null) {
      error = new AlephaError(String(error), { cause: error });
    }

    // Reset body AND status: both are what the handler produced before it
    // threw. Keeping the status let a `setStatus(201)` that preceded the
    // throw answer a blank 201, which the check below then mistook for a
    // response written by a hook.
    const reply = request.reply;
    reply.body = null;
    reply.status = undefined;

    // Let error hooks handle it first (e.g. custom error pages, Sentry)
    await this.alepha.events.emit("server:request:error", {
      request,
      route,
      error,
    });
    // |
    // |
    // --> If a hook already set the response, we're done!
    if (reply.status) return;

    const requestId = request.requestId;

    // A `TimeoutError` (an action's deadline, an outbound call's) answers
    // like an HTTP error under its own name, `TIMEOUT`, rather than as an
    // anonymous 503: it lives in `alepha`, which cannot extend `HttpError`.
    if (error instanceof HttpError || error instanceof TimeoutError) {
      reply.status = error.status;
      reply.headers["content-type"] = "application/json";
      const errorJson = HttpError.toJSON(error);
      // A one-off `new HttpError({ status })` is named by its status on the
      // wire (`PAYLOAD_TOO_LARGE`), which tells a client more than the root's
      // own name does.
      if (errorJson.name === HttpError.name) {
        errorJson.name = errorNameByStatus[error.status] ?? errorJson.name;
      }
      const data: Record<string, unknown> = { ...errorJson.data };
      if (requestId) data.requestId = requestId;
      errorJson.data = data;

      // A 5xx cause is internal (DB URLs, upstream errors, stack-y hints) and
      // must not reach the client in production, the same rule the
      // non-HttpError branches below already apply to `message`. 4xx causes
      // are deliberate, client-facing context and are kept.
      if (error.status >= 500 && this.alepha.isProduction()) {
        errorJson.cause = undefined;
        data.details = undefined;
        errorJson.message = "Internal Server Error";
      }

      reply.body = JSON.stringify(errorJson);
      return;
    }

    // Errors with a known HTTP status (e.g. from upstream libraries)
    if (
      "status" in error &&
      typeof error.status === "number" &&
      errorNameByStatus[error.status]
    ) {
      const status = error.status;
      reply.status = status;
      reply.headers["content-type"] = "application/json";
      reply.body = JSON.stringify({
        name: errorNameByStatus[status],
        // 4xx messages are intentional and client-facing; 5xx messages can
        // leak internals (DB errors, stack-y hints): sanitize them in
        // production, exactly like the unknown-error fallback below.
        message:
          status >= 500 && this.alepha.isProduction()
            ? "Internal Server Error"
            : error.message,
        data: { status, requestId },
      });
      return;
    }

    // Fallback: unknown error → 500.
    //
    // Outside production, say so loudly. A handler that throws a bare
    // `Error` for a business rule ("Current password is incorrect") reads
    // as working in development (the message is passed through) and
    // then silently becomes a generic "Internal Server Error" the moment
    // it ships, because 5xx messages are sanitised above. The author
    // never sees the difference locally, so the mistake survives to
    // production and the user is told nothing.
    if (!this.alepha.isProduction()) {
      this.log.warn(
        "Handler threw a non-HttpError, so it became a 500 and its message " +
          "will be replaced by 'Internal Server Error' in production. " +
          "Throw a BadRequestError / ConflictError / NotFoundError (etc.) " +
          "to keep the message and send an accurate status.",
        { error: (error as Error).message },
      );
    }

    reply.status = 500;
    reply.headers["content-type"] = "application/json";
    // Same shape and key order as `HttpError.toJSON`: a strict `$action`'s
    // 500 (an `InternalServerError`) must answer byte for byte like this one.
    reply.body = JSON.stringify({
      name: "INTERNAL_SERVER_ERROR",
      message: this.alepha.isProduction()
        ? "Internal Server Error"
        : error.message,
      data: { status: 500, requestId },
    });
  }

  /**
   * A `ValidationError` naming what failed: the refused `part`, and when the
   * cause is a schema failure its message and first path (also in
   * `details`) and every failing field in `issues`, as `{ path, message }`
   * only: the schema library's raw issue stays on the server.
   */
  protected validationError(
    part: "params" | "query" | "headers" | "body",
    message: string,
    cause?: unknown,
  ): ValidationError {
    if (cause instanceof SchemaValidationError) {
      const path = cause.data.path;
      const issues = (
        cause.data.issues ?? [{ path, message: cause.data.message }]
      ).map((issue) => ({ path: issue.path, message: issue.message }));
      return new ValidationError(
        path ? { part, issues, details: path } : { part, issues },
        {
          message: `${message}: ${cause.data.message}${path ? ` (${path})` : ""}`,
          cause,
        },
      );
    }
    return new ValidationError({ part }, { message, cause });
  }

  /**
   * Run a per-key decode, and give its failure the key's path: a query or
   * header value is decoded against its own schema, whose paths start at the
   * value, so `?limit=many` failed at `""` instead of `/limit`.
   */
  protected underKey<T>(key: string, decode: () => T): T {
    try {
      return decode();
    } catch (error) {
      if (!(error instanceof SchemaValidationError)) {
        throw error;
      }
      const prefix = (path: string) => `/${key}${path}`;
      throw new SchemaValidationError(
        {
          message: error.data.message,
          path: prefix(error.data.path),
          issues: error.data.issues?.map((issue) => ({
            path: prefix(issue.path),
            message: issue.message,
          })),
          params: error.data.params,
        },
        { cause: error },
      );
    }
  }

  /**
   * Validate incoming request against route schema.
   */
  public validateRequest(
    route: { schema?: RequestConfigSchema },
    request: ServerRequestConfig,
  ) {
    if (route.schema?.params) {
      try {
        // Path params are always strings on the wire: coerce each declared
        // param to its schema type (int/bool/date) before strict validation,
        // mirroring the `query` / `headers` handling below. Without this a
        // numeric route param like `/users/:id` (id: z.integer()) fails strict
        // zod validation with "expected number, received string".
        const schemaParams = route.schema.params;
        const coerced: Record<string, unknown> = { ...request.params };
        for (const key of Object.keys(z.schema.shape(schemaParams))) {
          if (coerced[key] != null) {
            coerced[key] = this.coerceParam(
              z.schema.shape(schemaParams)[key],
              coerced[key],
            );
          }
        }
        request.params = this.alepha.codec.validate(
          schemaParams,
          coerced,
        ) as any;
      } catch (error) {
        throw this.validationError("params", "Invalid request params", error);
      }
    }

    if (route.schema?.query) {
      try {
        const schemaQuery = route.schema.query;
        const keys = this.getQuerySchemaKeys(schemaQuery);
        const query: Record<string, any> = {};

        for (const key of keys) {
          if (request.query[key] != null) {
            const propSchema = z.schema.shape(schemaQuery)[key];
            query[key] = this.underKey(key, () =>
              this.alepha.codec.decode(
                propSchema,
                this.coerceParam(propSchema, request.query[key]),
              ),
            );
          }
        }

        // Validate the decoded subset against the full schema: decoding only
        // present keys would silently accept a missing required parameter.
        request.query = this.alepha.codec.validate(schemaQuery, query) as any;
      } catch (error) {
        throw this.validationError("query", "Invalid request query", error);
      }
    }

    if (route.schema?.headers) {
      try {
        const schemaHeaders = route.schema.headers;

        // Per-key decode (mirrors `query` handling): coerces declared header
        // values from strings to their schema types (int/bool/date). Then
        // validate the decoded subset against the full schema so Zod
        // produces consistent error messages (missing-required, type
        // mismatch). Finally merge the decoded values back into
        // `request.headers` so undeclared headers (auth, cookie, user-agent,
        // ...) survive the validation step intact.
        const decoded: Record<string, unknown> = {};
        for (const key of Object.keys(z.schema.shape(schemaHeaders))) {
          const lcKey = key.toLowerCase();
          const value = request.headers[lcKey];
          if (value == null) continue;
          decoded[key] = this.underKey(key, () =>
            this.alepha.codec.decode(
              z.schema.shape(schemaHeaders)[key],
              this.coerceParam(z.schema.shape(schemaHeaders)[key], value),
            ),
          );
        }

        // The validated object, not `decoded`: that is where a `.default()`
        // or a transform lands, and merging the pre-validation values lost
        // them (`query` already merges its validated value).
        const validated = this.alepha.codec.validate(
          schemaHeaders,
          decoded,
        ) as Record<string, unknown>;

        for (const [key, value] of Object.entries(validated)) {
          (request.headers as Record<string, unknown>)[key.toLowerCase()] =
            value;
        }
      } catch (error) {
        throw this.validationError("headers", "Invalid request header", error);
      }
    }

    if (route.schema?.body) {
      if (z.schema.isString(route.schema.body)) {
        if (typeof request.body !== "string") {
          throw this.validationError("body", "Request body is not a string");
        }
      } else {
        try {
          request.body = this.alepha.codec.decode(
            route.schema.body,
            request.body,
          );
        } catch (error) {
          throw this.validationError("body", "Invalid request body", error);
        }
      }
    }
  }

  /**
   * Coerce a raw query/header value (always a string on the wire) to the JS
   * type its schema declares, mirroring `z.coerce` at the HTTP boundary.
   *
   * Only the boundary coerces: request bodies and the ORM stay strict. Values
   * that can't be coerced are passed through unchanged so the subsequent
   * validation produces a proper rejection. Arrays coerce element-wise.
   */
  protected coerceParam(schema: unknown, value: unknown): unknown {
    return coerceScalar(schema, value);
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export interface PushMiddlewareOptions {
  method?: RouteMethod | RouteMethod[];
  exclude?: string[];
}

interface GlobalMiddlewareEntry extends PushMiddlewareOptions {
  pattern: string;
  middleware: Middleware[];
}

/**
 * How a response ended: sent in full, cut short by its client, or failed.
 */
export type ResponseOutcome = "sent" | "aborted" | "error";

/**
 * What the router follows of one request until its response is over.
 */
interface ResponseEnd {
  unit: RuntimeUnit;
  metrics: RequestMetrics;
  ended: boolean;
  span?: Span;
  status?: number;
  bytes?: number;
  streaming?: boolean;
  file?: boolean;
}
