import type { Server } from "node:http";

import {
  $module,
  type Alepha,
  type RequestMetrics,
  type RuntimeUnit,
} from "alepha";

import { versionOptions } from "./atoms/versionOptions.ts";
import type { HttpError } from "./errors/HttpError.ts";
import type {
  NodeRequestEvent,
  RequestConfigSchema,
  ServerRequest,
  ServerRequestConfigEntry,
  ServerResponse,
  ServerRoute,
  WebRequestEvent,
} from "./interfaces/ServerRequest.ts";
import {
  $action,
  type ActionPrimitive,
  type ClientRequestOptions,
} from "./primitives/$action.ts";
import { $middleware } from "./primitives/$middleware.ts";
import { $route } from "./primitives/$route.ts";
import { $sse } from "./primitives/$sse.ts";
import {
  BunHttpServerProvider,
  type BunWebSocketHandler,
} from "./providers/BunHttpServerProvider.ts";
import { NodeHttpServerProvider } from "./providers/NodeHttpServerProvider.ts";
import { ServerBodyParserProvider } from "./providers/ServerBodyParserProvider.ts";
import { ServerCompressProvider } from "./providers/ServerCompressProvider.ts";
import { ServerEventLoopProbe } from "./providers/ServerEventLoopProbe.ts";
import { ServerHealthProvider } from "./providers/ServerHealthProvider.ts";
import { ServerHelmetProvider } from "./providers/ServerHelmetProvider.ts";
import { ServerLoggerProvider } from "./providers/ServerLoggerProvider.ts";
import { ServerMemoryProbe } from "./providers/ServerMemoryProbe.ts";
import { ServerMultipartProvider } from "./providers/ServerMultipartProvider.ts";
import { ServerNotReadyProvider } from "./providers/ServerNotReadyProvider.ts";
import { ServerProvider } from "./providers/ServerProvider.ts";
import { ServerRequestMetricsProvider } from "./providers/ServerRequestMetricsProvider.ts";
import {
  type ResponseOutcome,
  ServerRouterProvider,
} from "./providers/ServerRouterProvider.ts";
import { ServerRuntimeRules } from "./providers/ServerRuntimeRules.ts";
import { ServerSiteGateProvider } from "./providers/ServerSiteGateProvider.ts";
import { ServerSurfaceProvider } from "./providers/ServerSurfaceProvider.ts";
import { ServerTimingProvider } from "./providers/ServerTimingProvider.ts";
import { ServerVersionProvider } from "./providers/ServerVersionProvider.ts";
import type {
  HttpAction,
  ResolvedFetchOptions,
} from "./services/HttpClient.ts";
import { HttpClient } from "./services/HttpClient.ts";
import { LogRedaction } from "./services/LogRedaction.ts";
import { ServerRequestParser } from "./services/ServerRequestParser.ts";
import { UserAgentParser } from "./services/UserAgentParser.ts";

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  interface State {
    "alepha.node.server"?: Server;
    "alepha.bun.server"?: { port?: number };
    "alepha.bun.websocket"?: BunWebSocketHandler;
    "alepha.http.request"?: ServerRequest;
    "alepha.action.request"?: ServerRequest;
  }
  interface Hooks {
    // -----------------------------------------------------------------------------------------------------------------
    // Local Actions hooks
    "action:request:before": {
      action: ActionPrimitive<RequestConfigSchema>;
      request: ServerRequest;
      options: ClientRequestOptions;
      context?: Record<string, any>;
    };
    "action:response:after": {
      action: ActionPrimitive<RequestConfigSchema>;
      request: ServerRequest;
      options: ClientRequestOptions;
      response: any;
    };
    // -----------------------------------------------------------------------------------------------------------------
    // Server hooks
    "server:request:before": {
      route: ServerRoute;
      request: ServerRequest;
    };
    "server:request:error": {
      route: ServerRoute;
      request: ServerRequest;
      error: Error;
    };
    // last chance to modify the response
    "server:response:before": {
      route: ServerRoute;
      request: ServerRequest;
    };
    // response is ready
    "server:response:after": {
      route: ServerRoute;
      request: ServerRequest;
      response: ServerResponse;
    };
    // The response is over: a buffered body handed back, a stream read to
    // its end, or the request cut short by its client or failed. Once per
    // request, always on. For a stream it fires outside the request's async
    // context, so it carries what a listener reads.
    "server:response:end": {
      route: ServerRoute;
      request: ServerRequest;
      status: number;
      outcome: ResponseOutcome;
      /**
       * The body's size in bytes, before compression. Absent for a Node
       * stream, which is not counted.
       */
      bytes?: number;
      streamed: boolean;
      /**
       * Whether it was a file reply (`z.file()`).
       */
      file: boolean;
      /**
       * Since the router took the request, on `performance.now()`.
       */
      durationMs: number;
      metrics: RequestMetrics;
      unit: RuntimeUnit;
    };
    // -----------------------------------------------------------------------------------------------------------------
    // Http client hooks
    "client:request:before": {
      route: HttpAction;
      config: ServerRequestConfigEntry;
      options: ClientRequestOptions;
      headers: Record<string, string>;
      request: RequestInit;
    };
    // A `fetchAction` call settled, answered or not: the end of what
    // `client:request:before` began. `status` is absent when no response
    // came back (a network failure, an abort).
    "client:request:after": {
      route: HttpAction;
      status?: number;
      ok: boolean;
      durationMs: number;
    };
    "client:fetch:before": {
      url: string;
      options: ResolvedFetchOptions;
      request: RequestInit;
    };
    // A response arrived, before its body is read (the raw `Response`).
    "client:fetch:after": {
      url: string;
      request: RequestInit;
      response: Response;
    };
    // One outbound `HttpClient.transport()` attempt settled (server-only,
    // covers `fetch`, `fetchAction`, `fetchStream`, and retries).
    "client:transport:after": {
      method: string;
      url: string;
      routeTemplate?: string;
      durationMs: number;
      stack?: string;
    };
    "client:request:error": {
      route?: HttpAction;
      error: HttpError;
    };
    // -----------------------------------------------------------------------------------------------------------------
    // Internal hooks
    "node:request:before": NodeRequestEvent;
    "web:request:before": WebRequestEvent;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export * from "./index.shared.ts";
export * from "./primitives/$action.ts";
export * from "./primitives/$middleware.ts";
export * from "./primitives/$route.ts";
export * from "./primitives/$sse.ts";
export * from "./providers/BunHttpServerProvider.ts";
export * from "./providers/NodeHttpServerProvider.ts";
export * from "./providers/ServerBodyParserProvider.ts";
export * from "./providers/ServerCompressProvider.ts";
export * from "./atoms/serverApiOptions.ts";
export * from "./atoms/serverRulesOptions.ts";
export * from "./atoms/versionOptions.ts";
export * from "./providers/ServerHealthProvider.ts";
export * from "./providers/ServerVersionProvider.ts";
export * from "./providers/ServerHelmetProvider.ts";
export * from "./providers/ServerLoggerProvider.ts";
export * from "./providers/ServerMultipartProvider.ts";
export * from "./providers/ServerNotReadyProvider.ts";
export * from "./providers/ServerProvider.ts";
export * from "./providers/ServerRouterProvider.ts";
export * from "./providers/ServerRuntimeRules.ts";
export * from "./providers/ServerEventLoopProbe.ts";
export * from "./providers/ServerMemoryProbe.ts";
export * from "./providers/ServerSurfaceProvider.ts";
export * from "./helpers/staticPage.ts";
export { readRawBody, toWebRequest } from "./helpers/webRequest.ts";
export * from "./providers/ServerRequestMetricsProvider.ts";
export * from "./providers/ServerTimingProvider.ts";
export * from "./services/UserAgentParser.ts";
export * from "./services/ServerBasicAuth.ts";
export * from "./providers/ServerSiteGateProvider.ts";
export * from "./schemas/httpServerEnvSchema.ts";
export * from "./schemas/siteGateEnvSchema.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Convention-driven HTTP server with automatic validation and type inference.
 *
 * **Features:**
 * - Type-safe API endpoints with schema validation
 * - Lower-level HTTP route definitions
 * - Automatic request/response validation via Zod
 * - API actions under one configurable prefix (`/api` by default)
 * - Direct invocation (`run()`) or HTTP (`fetch()`)
 * - Built-in authentication integration
 * - Multipart file upload handling
 * - Response compression (gzip, brotli, zstd)
 * - Security headers (HSTS, CSP, X-Frame-Options, etc.)
 * - Content-type auto-negotiation (JSON, form-data, text)
 * - HTTP methods: GET, POST, PUT, DELETE, PATCH, HEAD, OPTIONS
 * - Error handling: BadRequestError, ValidationError, ForbiddenError, UnauthorizedError, ConflictError, NotFoundError
 *
 * @module alepha.server
 */
/**
 * The outbound HTTP client, owned by nothing that serves.
 *
 * `HttpClient` used to live in {@link AlephaServer}'s `services`, and
 * `Alepha.inject` auto-registers a service's owning module - so injecting an
 * OUTBOUND client registered an inbound HTTP listener, and every consumer
 * (a CLI, a script, a worker) silently bound a port on `start()`.
 *
 * @module alepha.http
 */
export const AlephaHttpClient = $module({
  name: "alepha.http",
  // `LogRedaction` is registered beside `HttpClient` rather than in
  // `AlephaServer`, because both of its consumers need it and only one of
  // them serves: `HttpClient` traces outbound requests in the browser too,
  // and `AlephaServer` imports this module, so `ServerLoggerProvider`
  // reaches it from here.
  services: [HttpClient, LogRedaction],
});

export const AlephaServer = $module({
  name: "alepha.server",
  primitives: [$route, $action, $middleware, $sse],
  atoms: [versionOptions],
  imports: [AlephaHttpClient],
  services: [
    ServerBodyParserProvider,
    ServerCompressProvider,
    ServerHealthProvider,
    ServerVersionProvider,
    ServerHelmetProvider,
    ServerMultipartProvider,
    UserAgentParser,
    ServerRequestParser,
    ServerRouterProvider,
    ServerRequestMetricsProvider,
    ServerRuntimeRules,
    ServerEventLoopProbe,
    ServerMemoryProbe,
    ServerSurfaceProvider,
    ServerSiteGateProvider,
  ],
  variants: [
    ServerProvider,
    BunHttpServerProvider,
    NodeHttpServerProvider,
    ServerLoggerProvider,
    ServerNotReadyProvider,
    ServerTimingProvider,
  ],
  register: (alepha: Alepha) => {
    // In Vite dev mode, Vite owns the HTTP server - just use base ServerProvider
    // In serverless mode, no HTTP server needed - just use base ServerProvider
    if (!alepha.isServerless() && !alepha.isViteDev()) {
      if (alepha.isBun()) {
        alepha.with({
          optional: true,
          provide: ServerProvider,
          use: BunHttpServerProvider,
        });
      } else {
        alepha.with({
          optional: true,
          provide: ServerProvider,
          use: NodeHttpServerProvider,
        });
      }
    } else {
      alepha.with(ServerProvider);
    }

    if (!alepha.isTest()) {
      alepha.with(ServerLoggerProvider);
      alepha.with(ServerNotReadyProvider);
    }

    if (!alepha.isProduction()) {
      alepha.with(ServerTimingProvider);
    }
  },
});
