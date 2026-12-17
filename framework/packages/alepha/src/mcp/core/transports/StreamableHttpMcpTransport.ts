import { $atom, $inject, $store, Alepha, z } from "alepha";
import { $logger } from "alepha/logger";
import { $route } from "alepha/server";

import {
  McpHeaderMismatchError,
  McpMethodNotFoundError,
} from "../errors/McpError.ts";
import {
  createErrorResponse,
  createInternalError,
  createNotification,
  createParseError,
  JsonRpcErrorCodes,
  JsonRpcParseError,
  McpProtocolErrorCodes,
  parseMessage,
} from "../helpers/jsonrpc.ts";
import type {
  JsonRpcRequest,
  JsonRpcResponse,
  McpContext,
} from "../interfaces/McpTypes.ts";
import { McpServerProvider } from "../providers/McpServerProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

export const mcpStreamableHttpOptions = $atom({
  name: "alepha.mcp.streamableHttp.options",
  description: "Configuration options for the MCP Streamable HTTP transport.",
  schema: z.object({
    /**
     * Path for the MCP endpoint. Single endpoint for both requests and
     * (optional) server-streamed responses, per spec 2025-03-26+.
     */
    path: z.text({ default: "/mcp" }),
    /**
     * Allow-list of `Origin` header values accepted on incoming requests. A
     * request carrying any other `Origin` is rejected with 403 Forbidden,
     * which blocks DNS-rebinding attacks (Streamable HTTP: a server MUST
     * validate `Origin`).
     *
     * - Empty (the default): same-origin only. An `Origin` equal to the
     *   request's own origin (scheme, host and port of the request URL) is
     *   accepted, and so is a loopback `Origin` (`localhost`, `*.localhost`,
     *   `127.0.0.0/8`, `[::1]`, any port) when the request's own host is
     *   loopback too.
     * - A list: exactly those origins, compared after normalisation.
     * - `["*"]`: any origin, the explicit opt-out.
     *
     * Server-to-server callers (no `Origin` header) are always allowed. An
     * opaque `Origin: null` is foreign, never "no Origin".
     */
    allowedOrigins: z.array(z.text()).default([]),
    /**
     * When true, an unauthenticated POST to the MCP endpoint is rejected
     * with `401 Unauthorized` and an RFC 9728 `WWW-Authenticate` challenge
     * instead of being dispatched. MCP clients (Claude, etc.) rely on that
     * challenge to discover the OAuth authorization server.
     *
     * The transport stays OAuth-agnostic: it only knows "auth is required".
     * `$realm({ features: { oauth: true } })` flips this on automatically.
     *
     * @default false
     */
    requireAuth: z.boolean().default(false),
    /**
     * Path of the RFC 9728 protected-resource metadata document, advertised
     * (as an absolute URL, resolved against the request origin) in the
     * `WWW-Authenticate` challenge emitted when {@link requireAuth} rejects
     * a request.
     */
    resourceMetadataPath: z.text({
      default: "/.well-known/oauth-protected-resource",
    }),
    /**
     * Milliseconds between SSE comment keep-alives (`: keep-alive`) on a
     * progress stream while the handler runs. A slow tool with sparse
     * progress would otherwise be cut by a proxy's idle timeout. `0` disables
     * them.
     *
     * @default 15000
     */
    keepAliveInterval: z.integer().default(15_000),
  }),
  default: {
    path: "/mcp",
    allowedOrigins: [],
    requireAuth: false,
    resourceMetadataPath: "/.well-known/oauth-protected-resource",
    keepAliveInterval: 15_000,
  },
  serverOnly: true,
});

/**
 * Alias kept for the atom's former name. Prefer `mcpStreamableHttpOptions`;
 * this export keeps existing imports compiling and goes once they migrate.
 */
export const mcpSseOptions = mcpStreamableHttpOptions;

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Streamable HTTP transport for MCP communication.
 *
 * Implements the 2025-03-26+ Streamable HTTP transport: a single `/mcp`
 * endpoint that accepts JSON-RPC over POST and returns either
 * `application/json` (single response, the default) or `text/event-stream`
 * (when the client asked for progress via `_meta.progressToken`).
 *
 * Designed for serverless deployment (Cloudflare Workers, etc.): there is no
 * session and no long-lived GET stream. GET and DELETE on the endpoint return
 * 405 Method Not Allowed; a client that wants progress gets it on the POST
 * response stream of the call it concerns.
 *
 * Both protocol eras are served on this one endpoint, decided per request by
 * `McpServerProvider.resolveModernRequest` from the version the request
 * carries (there is no session to remember a handshake):
 *
 * - **Modern (2026-07-28)**, when the `_meta` protocol version or the
 *   `MCP-Protocol-Version` header names a non-legacy version. The mirrored
 *   headers are validated strictly against the body (`MCP-Protocol-Version`,
 *   `Mcp-Method`, `Mcp-Name`: 400 and `-32020`), an unsupported version is 400
 *   and `-32022`, an unknown method is 404 and `-32601`, all decided before a
 *   response stream could open.
 * - **Legacy (2025-11-25 and earlier)**, everything else and `initialize`
 *   always. The `MCP-Protocol-Version` header, when present, is checked against
 *   `McpServerProvider.protocolVersions` (never against a version negotiated
 *   earlier: the provider is a process-global singleton, so that value would
 *   be another client's). A version outside it gets a plain, non-JSON-RPC 400,
 *   which is what a dual-era client falls back to `initialize` on. Every
 *   JSON-RPC error keeps HTTP 200.
 *
 * Also: a request whose `Origin` header is neither its own origin nor
 * allow-listed is rejected with 403. See {@link mcpStreamableHttpOptions.allowedOrigins}.
 *
 * @example
 * ```ts
 * import { Alepha, run } from "alepha";
 * import { AlephaServer } from "alepha/server";
 * import { AlephaMcp, StreamableHttpMcpTransport } from "alepha/mcp";
 *
 * class MyTools {
 *   // ... tool definitions
 * }
 *
 * run(
 *   Alepha.create()
 *     .with(AlephaServer)
 *     .with(AlephaMcp)
 *     .with(StreamableHttpMcpTransport)
 *     .with(MyTools)
 * );
 * ```
 */
export class StreamableHttpMcpTransport {
  /**
   * Matches `SecurityRuntimeRules.AUTHORIZED_CONTEXT_KEY` without importing
   * `alepha/security` into `alepha/mcp`.
   */
  protected static readonly AUTHORIZED_CONTEXT_KEY =
    "alepha.security.authorized";

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly options = $store(mcpStreamableHttpOptions);
  protected readonly mcpServer = $inject(McpServerProvider);

  /**
   * The keep-alive timers of the streams currently open. Each is removed when
   * its stream ends, so a non-empty set after every stream closed is a leak.
   */
  protected readonly keepAlives = new Set<ReturnType<typeof setInterval>>();

  /**
   * GET on the MCP endpoint is not supported in this transport. Returning
   * 405 (rather than serving the legacy two-endpoint SSE pattern) is the
   * spec-allowed response for servers that don't offer server-initiated
   * push outside of an active POST.
   */
  notAllowed = $route({
    method: "GET",
    path: this.options.path,
    handler: (request) => this.replyNotAllowed(request),
  });

  /**
   * DELETE is how a 2025-03-26..2025-11-25 client ends a session. This server
   * never mints one, and 2026-07-28 says a GET or DELETE on the endpoint
   * SHOULD get 405, so it gets the same answer as GET instead of a 404 that
   * reads like a missing endpoint.
   */
  notAllowedDelete = $route({
    method: "DELETE",
    path: this.options.path,
    handler: (request) => this.replyNotAllowed(request),
  });

  /**
   * POST endpoint for client-to-server JSON-RPC messages.
   *
   * Returns `application/json` for single responses. When the client attaches
   * a `_meta.progressToken`, the response upgrades to `text/event-stream`:
   * `notifications/progress` as the handler reports them, then the final
   * JSON-RPC response, then close.
   */
  message = $route({
    method: "POST",
    path: this.options.path,
    schema: {
      body: z.json(),
    },
    handler: async (request) => {
      try {
        // Origin check (Streamable HTTP: a server MUST validate Origin).
        // Decided before the body is parsed, hence the plain JSON 403.
        const originRaw = request.headers.origin;
        const origin = Array.isArray(originRaw) ? originRaw[0] : originRaw;
        if (
          origin !== undefined &&
          !this.isOriginAllowed(origin, this.requestUrl(request))
        ) {
          this.log.warn("Rejected MCP request with non-allowed Origin", {
            origin,
            allowed: this.options.allowedOrigins,
          });
          request.reply.status = 403;
          request.reply.headers["content-type"] = "application/json";
          request.reply.body = JSON.stringify({
            error: "Forbidden: Origin not allowed",
          });
          return;
        }

        // RFC 9728 / MCP auth (spec 2025-06-18+): when the endpoint is
        // OAuth-protected, an unauthenticated request is rejected with 401
        // and a `WWW-Authenticate` challenge pointing at the protected-
        // resource metadata. MCP clients (Claude, etc.) follow that
        // `resource_metadata` URL to discover the authorization server —
        // without it, discovery never starts. The URL MUST be absolute.
        if (this.options.requireAuth && !request.user) {
          this.log.debug("Rejecting unauthenticated MCP request");
          await this.replyUnauthorized(request);
          return;
        }

        // RFC 8707 / MCP authorization: a server MUST refuse a token that was
        // not issued for it. A credential bound to a resource names it; one
        // bound to none (a first-party login, the CLI, an OAuth session
        // older than audience binding) passes. Same 401 and challenge as a
        // missing token, so the client re-authorizes for this resource.
        const boundTo = this.credentialResource(request.user);
        if (
          boundTo !== undefined &&
          this.normaliseResource(boundTo) !==
            this.normaliseResource(this.canonicalUrl(request))
        ) {
          this.log.info("Rejected an MCP token issued for another resource", {
            boundTo,
            expected: this.canonicalUrl(request),
          });
          await this.replyUnauthorized(request);
          return;
        }

        const body =
          typeof request.body === "string"
            ? request.body
            : JSON.stringify(request.body);

        this.log.debug("MCP request body", {
          body,
          bodyType: typeof request.body,
        });

        const rpcRequest = parseMessage(body);

        // Step-up (MCP authorization, 2025-11-25+): a valid token missing a
        // scope the target needs is answered 403 `insufficient_scope`, so the
        // client re-authorizes with the union of its scopes. Decided here,
        // before routing, because on a progress stream the 200 is committed
        // before the tool's own `$secure` runs.
        if (request.user && rpcRequest.id !== undefined) {
          const permissions = this.mcpServer.requiredPermissions(rpcRequest);
          if (permissions.length > 0) {
            const challenge = await this.authChallenge(
              request.user,
              permissions,
            );
            if (challenge.scope) {
              this.replyInsufficientScope(request, challenge);
              return;
            }
          }
        }

        const headers = { ...request.headers } as Record<
          string,
          string | string[] | undefined
        >;

        // The era is decided per request, by the provider, from the version
        // the request carries. `undefined` is a legacy request, and always is
        // while the modern path is off.
        const modern = this.mcpServer.resolveModernRequest(rpcRequest, headers);

        // Legacy, spec 2025-06-18+: every HTTP request after `initialize` MUST
        // carry an `MCP-Protocol-Version` header matching the negotiated
        // version. Reject one this server does not serve with 400 so the
        // client doesn't silently drift.
        if (!modern && rpcRequest.method !== "initialize") {
          const headerVersion = this.firstHeader(
            headers,
            "mcp-protocol-version",
          );
          const supported = this.mcpServer.protocolVersions;
          // Validated against the SUPPORTED set, not against a single
          // negotiated value held on the provider singleton. That value is
          // process-global: client B initializing with an older version
          // changed what client A was checked against, and on Workers a fresh
          // isolate reset it — so a client that negotiated correctly started
          // getting 400s on its next request.
          if (headerVersion && !supported.includes(headerVersion)) {
            // INFO, not WARN: nothing is wrong. A dual-era client (claude.ai)
            // probes with a modern version on every connection and falls back
            // on this answer, so at WARN it was the second most frequent line
            // on Lore and buried the real warnings. INFO still reaches
            // production, where the shape below is the only record of what a
            // modern client actually sends.
            this.log.info("MCP-Protocol-Version header not supported", {
              header: headerVersion,
              supported,
              ...this.describeRequestShape(rpcRequest, headers),
            });
            request.reply.status = 400;
            request.reply.headers["content-type"] = "application/json";
            // ⚠️ Load-bearing: this body must NOT be a JSON-RPC error. Per the
            // 2026-07-28 Streamable HTTP backward-compatibility rule, a client
            // falls back to `initialize` only when a 400's body is not a
            // recognized modern JSON-RPC error. A `-32022` here would tell
            // claude.ai this server is modern, and it would stop falling back.
            // Only a modern request gets the modern error, below, and a request
            // is only ever modern while the modern path is on.
            request.reply.body = JSON.stringify({
              error: `MCP-Protocol-Version not supported: got ${headerVersion}, expected one of ${supported.join(", ")}`,
            });
            return;
          }
        }

        // Modern: a request that cannot be served at all is answered before
        // anything is routed, and before a response stream could open and
        // commit the status to 200. In the spec's order: headers that
        // disagree with the body (-32020), then a version this server does
        // not serve (-32022), then a method it does not implement (-32601).
        if (modern && rpcRequest.id !== undefined) {
          const rejection =
            this.validateModernHeaders(rpcRequest, headers) ??
            this.mcpServer.checkModernRequest(modern, rpcRequest) ??
            (this.mcpServer.handlesMethod(rpcRequest.method, true)
              ? undefined
              : new McpMethodNotFoundError({ method: rpcRequest.method }));
          if (rejection) {
            this.log.info("MCP modern request rejected", {
              code: rejection.data.code,
              message: rejection.message,
              ...this.describeRequestShape(rpcRequest, headers),
            });
            const response = createErrorResponse(rpcRequest.id, {
              code: rejection.data.code,
              message: rejection.message,
              data: rejection.data.rpcData,
            });
            this.replyJson(request, response, true);
            // Every rejection decided here is a malformed or unservable
            // request (HTTP 400), except an unknown method (404): a -32602
            // for a missing clientCapabilities must not keep the 200 a tool
            // not found gets, since nothing was routed.
            if (request.reply.status === 200) {
              request.reply.status = 400;
            }
            return;
          }
        }

        const progressToken = this.progressToken(rpcRequest);
        if (progressToken !== undefined && this.acceptsEventStream(headers)) {
          return this.streamResponse(request, rpcRequest, progressToken);
        }

        const response = await this.runAuthorized(request, () =>
          this.mcpServer.handleMessage(rpcRequest, this.buildContext(request)),
        );

        if (response) {
          this.replyJson(request, response, !!modern);
        } else {
          // Spec: a notification "MUST return HTTP 202 Accepted".
          request.reply.status = 202;
        }
      } catch (error) {
        if (error instanceof JsonRpcParseError) {
          request.reply.status = 400;
          request.reply.headers["content-type"] = "application/json";
          request.reply.body = JSON.stringify(
            // `null`, per JSON-RPC: the id could not be determined. `0` both
            // violated the spec and could collide with a real id of 0.
            createErrorResponse(null, createParseError(error.message)),
          );
        } else {
          this.log.error("Failed to process MCP message", error);
          request.reply.status = 500;
          request.reply.body = JSON.stringify({
            error: (error as Error).message,
          });
        }
      }
    },
  });

  // -------------------------------------------------------------------------------------------------------------
  // Responses
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Send one JSON-RPC response as `application/json`, with the HTTP status its
   * era gives it.
   */
  protected replyJson(
    request: any,
    response: JsonRpcResponse,
    modern: boolean,
  ): void {
    request.reply.status = this.httpStatusFor(response, modern);
    request.reply.headers["content-type"] = "application/json";
    request.reply.body = JSON.stringify(response);
  }

  /**
   * The HTTP status of a JSON-RPC response.
   *
   * Legacy responses are always 200, errors included: that is what legacy
   * clients have always received. A modern (2026-07-28) request that fails for
   * a protocol reason gets the status the spec gives that reason, which is
   * how an intermediary that never parses the body still sees the failure.
   * Every other JSON-RPC error, a tool not found included, stays 200.
   */
  protected httpStatusFor(response: JsonRpcResponse, modern: boolean): number {
    if (!modern || !response.error) {
      return 200;
    }
    switch (response.error.code) {
      case McpProtocolErrorCodes.HEADER_MISMATCH:
      case McpProtocolErrorCodes.MISSING_REQUIRED_CLIENT_CAPABILITY:
      case McpProtocolErrorCodes.UNSUPPORTED_PROTOCOL_VERSION:
        return 400;
      case JsonRpcErrorCodes.METHOD_NOT_FOUND:
        // Distinguishes "this modern endpoint has no such method" from a 404
        // by a legacy HTTP+SSE server that does not host the endpoint at all:
        // the JSON-RPC body is what tells a client which one it hit.
        return 404;
      default:
        return 200;
    }
  }

  /**
   * Runs `fn` inside an authorized ALS context when this transport enforced
   * `requireAuth` and verified `request.user`, so post-tool hooks and tools
   * relying on transport-level auth do not trip `security.open-write`.
   */
  protected runAuthorized<T>(request: any, fn: () => Promise<T>): Promise<T> {
    if (this.options.requireAuth && request.user) {
      return this.alepha.context.overlay(
        StreamableHttpMcpTransport.AUTHORIZED_CONTEXT_KEY,
        true,
        fn,
      );
    }
    return fn();
  }

  /**
   * 405 for a method the endpoint does not accept.
   */
  protected replyNotAllowed(request: any): void {
    request.reply.status = 405;
    request.reply.headers.allow = "POST";
    request.reply.headers["content-type"] = "application/json";
    request.reply.body = JSON.stringify({
      error: "Method Not Allowed. Use POST for MCP messages.",
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Authorization
  // -------------------------------------------------------------------------------------------------------------

  /**
   * 401 with the RFC 9728 challenge: `resource_metadata` points at the
   * protected-resource metadata, which is how an MCP client discovers the
   * authorization server. The URL must be absolute.
   */
  protected async replyUnauthorized(request: any): Promise<void> {
    const { scope } = await this.authChallenge();
    request.reply.status = 401;
    request.reply.headers["www-authenticate"] =
      `Bearer resource_metadata="${this.resourceMetadataUrl(request)}"` +
      (scope ? `, scope="${this.quote(scope)}"` : "");
    request.reply.headers["content-type"] = "application/json";
    request.reply.body = JSON.stringify({
      error: "Unauthorized",
    });
  }

  /**
   * 403 `insufficient_scope` with the scopes the client should re-authorize
   * for: what the authorization side put in the challenge.
   */
  protected replyInsufficientScope(
    request: any,
    challenge: { scope?: string; description?: string },
  ): void {
    const description =
      challenge.description ?? "The access token lacks a required scope";
    this.log.info("MCP request needs a wider scope", {
      scope: challenge.scope,
    });
    request.reply.status = 403;
    request.reply.headers["www-authenticate"] =
      `Bearer error="insufficient_scope", scope="${this.quote(challenge.scope ?? "")}", resource_metadata="${this.resourceMetadataUrl(request)}", error_description="${this.quote(description)}"`;
    request.reply.headers["content-type"] = "application/json";
    request.reply.body = JSON.stringify({
      error: "insufficient_scope",
      error_description: description,
    });
  }

  /**
   * What the authorization side wants the challenge to say, through the
   * `mcp:auth:challenge:before` hook. Empty when nothing subscribes.
   */
  protected async authChallenge(
    user?: unknown,
    permissions?: string[],
  ): Promise<{ scope?: string; description?: string }> {
    const payload = {
      user,
      permissions,
      challenge: {} as { scope?: string; description?: string },
    };
    await this.alepha.events.emit("mcp:auth:challenge:before", payload);
    return payload.challenge;
  }

  /**
   * The absolute URL of the protected-resource metadata document.
   */
  protected resourceMetadataUrl(request: { url: string | URL }): string {
    const url = this.requestUrl(request);
    return `${url.protocol}//${url.host}${this.options.resourceMetadataPath}`;
  }

  /**
   * A value safe inside a quoted `WWW-Authenticate` parameter.
   */
  protected quote(value: string): string {
    return value.replace(/["\\]/g, "\\$&");
  }

  /**
   * This endpoint's canonical URL, the RFC 8707 audience a token issued for
   * it carries: the request's origin and the endpoint path.
   */
  protected canonicalUrl(request: { url: string | URL }): string {
    const url = this.requestUrl(request);
    return `${url.protocol}//${url.host}${this.options.path}`;
  }

  /**
   * The resource a request's credential is bound to, when it is bound to
   * one. Read structurally (`user.credential.resource`) so the transport
   * stays OAuth-agnostic: whatever authenticated the request decides it.
   */
  protected credentialResource(user: unknown): string | undefined {
    const resource = (
      user as { credential?: { resource?: unknown } } | undefined
    )?.credential?.resource;
    return typeof resource === "string" && resource ? resource : undefined;
  }

  /**
   * A resource URL in canonical form: lowercase scheme and host, default
   * port dropped, no trailing slash, no fragment. The raw string when it
   * does not parse, which then matches nothing but itself.
   */
  protected normaliseResource(value: string): string {
    try {
      const url = new URL(value);
      return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
    } catch {
      return value;
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Origin validation
  // -------------------------------------------------------------------------------------------------------------

  /**
   * The request URL as a `URL`, whichever shape the runtime handed over.
   */
  protected requestUrl(request: { url: string | URL }): URL {
    return typeof request.url === "string" ? new URL(request.url) : request.url;
  }

  /**
   * Whether a request carrying this `Origin` header may be served.
   *
   * With an empty {@link mcpStreamableHttpOptions.allowedOrigins}, only the
   * request's own origin, or a loopback origin when the request itself
   * targets a loopback host. The Host header is what DNS rebinding cannot
   * turn into a loopback name while the browser targets a public one, so it
   * stands in for the bound address, which workerd does not expose.
   */
  protected isOriginAllowed(origin: string, url: URL): boolean {
    const allowed = this.options.allowedOrigins;
    if (allowed.includes("*")) {
      return true;
    }
    const normalised = this.normaliseOrigin(origin);
    if (normalised === undefined) {
      // `null` (an opaque origin) and anything unparsable: foreign.
      return false;
    }
    if (allowed.length > 0) {
      return allowed.some((it) => this.normaliseOrigin(it) === normalised);
    }
    const own = this.normaliseOrigin(`${url.protocol}//${url.host}`);
    if (normalised === own) {
      return true;
    }
    return (
      this.isLoopbackHost(url.hostname) &&
      this.isLoopbackHost(new URL(normalised).hostname)
    );
  }

  /**
   * An origin as `scheme://host[:port]`, lowercased with the default port
   * dropped (the `URL` parser does both). `undefined` for `null` or a value
   * that is not an http(s) origin.
   */
  protected normaliseOrigin(origin: string): string | undefined {
    try {
      const url = new URL(origin);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return undefined;
      }
      return `${url.protocol}//${url.host}`;
    } catch {
      return undefined;
    }
  }

  /**
   * `localhost`, `*.localhost`, `127.0.0.0/8` or `[::1]`.
   */
  protected isLoopbackHost(hostname: string): boolean {
    const host = hostname.toLowerCase();
    return (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "[::1]" ||
      host === "::1" ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
    );
  }

  // -------------------------------------------------------------------------------------------------------------
  // Request metadata headers (2026-07-28)
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Check a modern request's mirrored headers against its body, strictly
   * (spec 2026-07-28, Streamable HTTP "Server Validation").
   *
   * - `MCP-Protocol-Version` is required and must equal `_meta`'s
   *   `io.modelcontextprotocol/protocolVersion`.
   * - `Mcp-Method` is required and must equal `method`.
   * - `Mcp-Name` is required on `tools/call` and `prompts/get` (equal to
   *   `params.name`) and on `resources/read` (equal to `params.uri`), after
   *   decoding a `=?base64?...?=` value.
   *
   * Header names are case-insensitive (the runtime lower-cases them), values
   * case-sensitive. Never applied to a legacy request, whatever `Mcp-*`
   * headers it carries.
   *
   * Strict rather than lenient on a missing header on purpose: leniency is
   * invisible once shipped, and a request that routes one way on its headers
   * and executes another way on its body is exactly what this check exists to
   * refuse.
   */
  protected validateModernHeaders(
    rpcRequest: JsonRpcRequest,
    headers: Record<string, string | string[] | undefined>,
  ): McpHeaderMismatchError | undefined {
    const version = this.firstHeader(headers, "mcp-protocol-version");
    if (version === undefined) {
      return new McpHeaderMismatchError({
        detail: "missing required MCP-Protocol-Version header",
      });
    }
    const meta = rpcRequest.params?._meta as
      | Record<string, unknown>
      | undefined;
    const bodyVersion = meta?.["io.modelcontextprotocol/protocolVersion"];
    if (version !== bodyVersion) {
      return new McpHeaderMismatchError({
        detail: `MCP-Protocol-Version header value '${version}' does not match body value '${String(bodyVersion)}'`,
      });
    }

    const method = this.firstHeader(headers, "mcp-method");
    if (method === undefined) {
      return new McpHeaderMismatchError({
        detail: "missing required Mcp-Method header",
      });
    }
    if (method !== rpcRequest.method) {
      return new McpHeaderMismatchError({
        detail: `Mcp-Method header value '${method}' does not match body value '${rpcRequest.method}'`,
      });
    }

    const nameField = this.mcpNameField(rpcRequest.method);
    if (nameField === undefined) {
      return undefined;
    }
    const raw = this.firstHeader(headers, "mcp-name");
    if (raw === undefined) {
      return new McpHeaderMismatchError({
        detail: `missing required Mcp-Name header for ${rpcRequest.method}`,
      });
    }
    const name = this.decodeHeaderValue(raw);
    if (name === undefined) {
      return new McpHeaderMismatchError({
        detail: "malformed Mcp-Name header value",
      });
    }
    const bodyName = rpcRequest.params?.[nameField];
    if (name !== bodyName) {
      return new McpHeaderMismatchError({
        detail: `Mcp-Name header value '${name}' does not match body value '${String(bodyName)}'`,
      });
    }
    return undefined;
  }

  /**
   * The body field `Mcp-Name` mirrors for a method, when it requires one.
   */
  protected mcpNameField(
    method: string,
  ): "name" | "uri" | "taskId" | undefined {
    switch (method) {
      case "tools/call":
      case "prompts/get":
        return "name";
      case "resources/read":
        return "uri";
      // The Tasks extension: `Mcp-Name` mirrors the task's id.
      case "tasks/get":
      case "tasks/update":
      case "tasks/cancel":
        return "taskId";
      default:
        return undefined;
    }
  }

  /**
   * A mirrored header value as the body holds it: a `=?base64?...?=` sentinel
   * is decoded (Base64 of UTF-8, case-sensitive markers), anything else is
   * taken as is. `undefined` when the value is not a valid header value or
   * the sentinel does not decode.
   */
  protected decodeHeaderValue(value: string): string | undefined {
    // Visible ASCII, space and tab only (RFC 9110). Anything else should
    // have been sent as a sentinel.
    if (!/^[\t\x20-\x7e]*$/.test(value)) {
      return undefined;
    }
    const prefix = "=?base64?";
    const suffix = "?=";
    if (
      value.length < prefix.length + suffix.length ||
      !value.startsWith(prefix) ||
      !value.endsWith(suffix)
    ) {
      return value;
    }
    const encoded = value.slice(prefix.length, -suffix.length);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
      return undefined;
    }
    try {
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return undefined;
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Diagnostics
  // -------------------------------------------------------------------------------------------------------------

  /**
   * The protocol-level shape of a request, safe to log in production.
   *
   * The routing headers and the `_meta` a client attaches: the JSON-RPC
   * method, `Mcp-Method` and `Mcp-Name`, which `_meta` keys are present, and
   * the values of the two that identify the client (`protocolVersion`,
   * `clientInfo`). Never `params.arguments`, and never any other `_meta`
   * value: this runs on whatever method arrives, and a `tools/call` carries
   * user data in both places.
   */
  protected describeRequestShape(
    rpcRequest: JsonRpcRequest,
    headers: Record<string, string | string[] | undefined>,
  ): Record<string, unknown> {
    const raw = rpcRequest.params?._meta;
    const meta =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : undefined;
    return {
      method: rpcRequest.method,
      mcpMethod: this.firstHeader(headers, "mcp-method"),
      mcpName: this.firstHeader(headers, "mcp-name"),
      metaKeys: meta ? Object.keys(meta) : undefined,
      metaProtocolVersion: meta?.["io.modelcontextprotocol/protocolVersion"],
      metaClientInfo: meta?.["io.modelcontextprotocol/clientInfo"],
    };
  }

  /**
   * One header's value, the first when it was sent several times.
   */
  protected firstHeader(
    headers: Record<string, string | string[] | undefined>,
    name: string,
  ): string | undefined {
    const raw = headers[name];
    return Array.isArray(raw) ? raw[0] : raw;
  }

  // -------------------------------------------------------------------------------------------------------------
  // SSE response streaming
  // -------------------------------------------------------------------------------------------------------------

  /**
   * The progress token the client attached to this request, if any.
   *
   * This is what decides whether the response streams. A progress notification
   * is *addressed* to a token, so a request without one has nothing to stream
   * — plain JSON stays the default, and every client that does not ask for
   * progress sees exactly the behaviour it saw before.
   */
  protected progressToken(rpcRequest: {
    params?: Record<string, unknown>;
  }): string | number | undefined {
    const meta = rpcRequest.params?._meta as
      | { progressToken?: unknown }
      | undefined;
    const token = meta?.progressToken;
    return typeof token === "string" || typeof token === "number"
      ? token
      : undefined;
  }

  /**
   * Whether the client is willing to read an event stream. Clients are
   * supposed to accept both, but one that explicitly listed only JSON gets
   * JSON — an unreadable response is worse than a missing progress report.
   */
  protected acceptsEventStream(
    headers: Record<string, string | string[] | undefined>,
  ): boolean {
    const raw = headers.accept;
    const accept = Array.isArray(raw) ? raw.join(",") : raw;
    if (!accept) {
      return true;
    }
    return (
      accept.includes("text/event-stream") ||
      accept.includes("*/*") ||
      accept.includes("application/*")
    );
  }

  /**
   * Answer with `text/event-stream`: progress notifications as they happen,
   * then the final JSON-RPC response, then close.
   */
  protected streamResponse(
    request: any,
    rpcRequest: JsonRpcRequest,
    progressToken: string | number,
  ): ReadableStream {
    request.reply.headers["content-type"] = "text/event-stream";
    request.reply.headers["cache-control"] = "no-cache";
    request.reply.headers.connection = "keep-alive";
    // Without this nginx buffers the whole response and delivers it at the
    // end, which defeats the entire point of streaming progress.
    request.reply.headers["x-accel-buffering"] = "no";

    const encoder = new TextEncoder();
    const context = this.buildContext(request);
    let stopKeepAlive = (): void => {};

    return new ReadableStream({
      start: (controller) => {
        let open = true;
        const send = (message: unknown): void => {
          if (!open) return;
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(message)}\n\n`),
            );
          } catch {
            // The stream is already gone; nothing useful left to do.
            open = false;
          }
        };

        // SSE comments are ignored by every client and keep an idle
        // connection alive through proxies. Cleared on the final response,
        // on a handler failure and on client disconnect (cancel, below).
        const interval = this.options.keepAliveInterval;
        const keepAlive =
          interval > 0
            ? setInterval(() => {
                if (!open) return;
                try {
                  controller.enqueue(encoder.encode(": keep-alive\n\n"));
                } catch {
                  open = false;
                }
              }, interval)
            : undefined;
        if (keepAlive !== undefined) this.keepAlives.add(keepAlive);
        stopKeepAlive = () => {
          if (keepAlive === undefined) return;
          clearInterval(keepAlive);
          this.keepAlives.delete(keepAlive);
        };

        const streamContext: McpContext = {
          ...context,
          reportProgress: (progress, total, message) =>
            send(
              createNotification("notifications/progress", {
                progressToken,
                progress,
                ...(total !== undefined ? { total } : {}),
                ...(message !== undefined ? { message } : {}),
              }),
            ),
        };

        this.runAuthorized(request, () =>
          this.mcpServer.handleMessage(rpcRequest, streamContext),
        )
          .then((response) => {
            // A cancelled request yields null: no final message, just the
            // close. The client asked us to forget it.
            if (response) {
              send(response);
            }
          })
          .catch((error: Error) => {
            this.log.error("Failed to process streamed MCP message", error);
            send(
              createErrorResponse(
                rpcRequest.id ?? null,
                createInternalError(error.message),
              ),
            );
          })
          .finally(() => {
            open = false;
            stopKeepAlive();
            try {
              controller.close();
            } catch {
              // Already closed.
            }
          });
      },
      // The runtime cancels the stream when the client disconnects. Under
      // 2026-07-28 that IS the cancellation signal, so route it to the same
      // place `notifications/cancelled` goes.
      cancel: () => {
        stopKeepAlive();
        if (rpcRequest.id !== undefined) {
          this.mcpServer.cancelRequest(rpcRequest.id, context.clientKey);
        }
      },
    });
  }

  /**
   * Build the {@link McpContext} handed to every tool, resource and prompt
   * handler for this request.
   *
   * `data` defaults to the authenticated user — the thing `requireAuth`
   * already gates on but, until this hook existed, never forwarded. Handlers
   * had a documented `context.data` that was `undefined` in production no
   * matter what; the only code exercising it was unit tests calling
   * `primitive.execute(args, { data })` directly, which proves nothing about
   * the real path.
   *
   * Override in a subclass to carry anything else the handlers need:
   *
   * ```ts
   * class MyMcpTransport extends StreamableHttpMcpTransport {
   *   protected buildContext(request: any) {
   *     return { ...super.buildContext(request), data: { tenant: request.headers.host } };
   *   }
   * }
   *
   * alepha.with({ provide: StreamableHttpMcpTransport, use: MyMcpTransport });
   * ```
   */
  protected buildContext(request: {
    headers: Record<string, any>;
    user?: unknown;
  }): McpContext {
    return {
      headers: { ...request.headers },
      data: request.user,
      clientKey: this.buildClientKey(request),
    };
  }

  /**
   * Identify the caller well enough to correlate a request with the
   * `notifications/cancelled` that cancels it — the two arrive as separate
   * POSTs and the only thing linking them is the JSON-RPC id, which is unique
   * per connection, not globally.
   *
   * The authenticated user comes first (#Q2513). Nothing here mints an
   * `Mcp-Session-Id`, so keying on that header alone left the key
   * `undefined` for every client, and JSON-RPC ids are small sequential
   * numbers: client A's cancellation of its request 3 aborted client B's
   * request 3. Keyed on the user, one account can reach only its own
   * requests. The session header, when a client sends one, narrows it
   * further to that connection; alone, it is a hint and not a credential.
   *
   * `undefined` when there is neither: such a request is never registered
   * for cancellation at all (see `McpServerProvider.inFlightKey`).
   */
  protected buildClientKey(request: {
    headers: Record<string, any>;
    user?: unknown;
  }): string | undefined {
    const raw = request.headers["mcp-session-id"];
    const header = Array.isArray(raw) ? raw[0] : raw;
    const session = typeof header === "string" && header ? header : undefined;
    const userId = (request.user as { id?: unknown } | undefined)?.id;
    // Structured rather than joined with ":": a user id (a token `sub`) and
    // the client-chosen session header may both carry one, and a joined
    // string made user `a:b` and user `a` with session `b` the same key.
    if (typeof userId === "string" && userId) {
      return JSON.stringify(
        session ? ["user", userId, session] : ["user", userId],
      );
    }
    return session ? JSON.stringify(["session", session]) : undefined;
  }
}
