import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { type HeadersRule, HeadersFileReader } from "alepha/server/static";
import type { Server, ServerWebSocket } from "bun";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { appsRestartOn } from "../helpers/appsRestartOn.ts";
import { PUBLIC_DIR } from "../helpers/manifest.ts";
import { TrustedPeers } from "../ingress/TrustedPeers.ts";
import { type AppRecord, AppStore } from "./AppStore.ts";
import { AppSupervisor } from "./AppSupervisor.ts";
import { ContainerSpecBuilder } from "./ContainerSpecBuilder.ts";
import { ListenerDivert } from "./ListenerDivert.ts";
import { ReplicaHealth } from "./ReplicaHealth.ts";
import { type PoolMember, ReplicaPool } from "./ReplicaPool.ts";

interface SocketData {
  upstream: string;
  /** The replica's loopback port: what a drain waits on. */
  port: number;
  headers: Record<string, string>;
  protocols: string[];
  key: string;
  peer?: WebSocket;
  queue: Array<string | Uint8Array<ArrayBuffer>>;
}

/**
 * Bay's HTTP and WebSocket proxy, on `apps.proxy` (127.0.0.1:8080): routes
 * by Host to the instance's upstream port, serves a release's public files
 * first (from the current release, then the retained ones, so a hashed
 * asset an open page still asks for answers across a deploy), applies its
 * `_headers`, and holds requests while Bay switches an app on purpose.
 * The ingress in front (Caddy or a Cloudflare tunnel) is what the world
 * reaches; this listener is loopback by default.
 */
export class AppProxy {
  /** Every answer of Bay's proxy carries it: how an ingress probe knows it reached this Bay. */
  public static readonly INGRESS_HEADER = "bay-ingress";
  public static readonly DEFAULT_CACHE_CONTROL =
    "public, max-age=0, must-revalidate";
  public static readonly HASHED_ASSET =
    /\.[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+(\.(br|gz))?$/;
  /** Paths Bay consumes, never a visitor: exact matches only, so `/healthcare` stays the app's. */
  public static readonly OPERATIONAL_PATHS = new Set([
    "/health",
    "/healthz",
    "/livez",
    "/readyz",
    "/metrics",
  ]);
  /** Files of a release that configure the host, never served. */
  public static readonly CONFIG_FILES = new Set([
    "/_headers",
    "/_redirects",
    "/.assetsignore",
  ]);
  /** How long a request waits for an app Bay is restarting on purpose. */
  public static readonly HOLD_MILLIS = 60_000;
  /** How often an ejected replica is probed for re-admission. */
  public static readonly PROBE_INTERVAL_MILLIS = 1000;
  /** How often the per-app last-request times are written to state.json. */
  public static readonly LAST_SEEN_FLUSH_MILLIS = 60_000;

  protected static readonly HOP_BY_HOP = [
    "connection",
    "keep-alive",
    "proxy-connection",
    "transfer-encoding",
    "te",
    "trailer",
    "upgrade",
    "proxy-authorization",
    "proxy-authenticate",
  ];

  /**
   * The client and geo headers an edge network sets. On a listener the world
   * reaches they are whatever the client sent: a forged `cf-connecting-ip`
   * defeats rate limits and audits, a forged `cf-ipcountry` fakes a location.
   * Alepha trusts them, so Bay, the only proxy in front, drops them.
   */
  public static isEdgeHeader(name: string): boolean {
    const lower = name.toLowerCase();
    if (
      lower === "cf-connecting-ip" ||
      lower === "cf-connecting-ipv6" ||
      lower === "true-client-ip"
    )
      return true;
    return ["cf-ip", "cf-region", "x-vercel-ip-", "cloudfront-viewer-"].some(
      (p) => lower.startsWith(p),
    );
  }

  /** What Cloudflare overwrites on every request it forwards: kept from a trusted tunnel peer. */
  public static isCloudflareHeader(name: string): boolean {
    const lower = name.toLowerCase();
    return (
      lower === "cf-connecting-ip" ||
      lower.startsWith("cf-ip") ||
      lower.startsWith("cf-region")
    );
  }

  /** `/a/../b` to `/b`; always absolute, never above the root. */
  public static cleanPath(urlPath: string): string {
    let decoded = urlPath;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {}
    const clean = normalize(`/${decoded.replace(/^\/+/, "")}`).replaceAll(
      "\\",
      "/",
    );
    return clean.length > 1 && clean.endsWith("/") ? clean.slice(0, -1) : clean;
  }

  /** A 5xx is a crash loop answering, a 4xx a scanner walking a wordlist: neither is use. */
  public static countsAsTraffic(status: number): boolean {
    return status < 400;
  }

  public static hashedCacheControl(path: string): string {
    return AppProxy.HASHED_ASSET.test(path.split("/").pop() ?? "")
      ? "public, max-age=31536000, immutable"
      : "no-cache";
  }

  /**
   * The URL of a request on one of the app's replicas. The path is appended,
   * never resolved against the replica's address: `new URL("//host/", base)`
   * is a link to `host`, so a path starting with `//` (or `/\`, which parses
   * to it) would send the visitor's request, cookies included, elsewhere.
   */
  protected static target(
    protocol: "http" | "ws",
    port: number,
    url: URL,
  ): URL {
    return new URL(
      `${protocol}://127.0.0.1:${port}${url.pathname}${url.search}`,
    );
  }

  /**
   * Sanitize a WebSocket close code and reason before forwarding to
   * `WebSocket.close()` or `ServerWebSocket.close()`. Only RFC 6455 sendable
   * codes (`1000`–`1014` excluding `1004`–`1006`, or `3000`–`4999`) are kept;
   * anything else falls back to `fallback`. `reason` is truncated at a UTF-8
   * code-point boundary to at most 123 bytes.
   */
  public static sanitizeClose(
    code: number,
    reason: string | undefined,
    fallback: number,
  ): { code: number; reason: string } {
    const valid =
      Number.isInteger(code) &&
      ((code >= 1000 &&
        code <= 1014 &&
        code !== 1004 &&
        code !== 1005 &&
        code !== 1006) ||
        (code >= 3000 && code <= 4999));
    const safeCode = valid ? code : fallback;
    const rawReason = reason ?? "";
    if (Buffer.byteLength(rawReason, "utf8") <= 123) {
      return { code: safeCode, reason: rawReason };
    }
    let out = "";
    let bytes = 0;
    for (const ch of rawReason) {
      const size = Buffer.byteLength(ch, "utf8");
      if (bytes + size > 123) break;
      out += ch;
      bytes += size;
    }
    return { code: safeCode, reason: out };
  }

  protected static requestId(): string {
    return randomBytes(16).toString("hex");
  }

  /**
   * The upstream body, passed through as it comes, with `release` called
   * once it ends, fails, or the client goes: what keeps a replica's
   * in-flight count true while a response streams.
   */
  protected static counted(
    body: ReadableStream<Uint8Array> | null,
    release: () => void,
    signal: AbortSignal,
  ): ReadableStream<Uint8Array> | null {
    if (!body) {
      release();
      return null;
    }
    signal.addEventListener("abort", release, { once: true });
    const reader = body.getReader();
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            release();
            controller.close();
          } else controller.enqueue(value);
        } catch (error) {
          release();
          controller.error(error);
        }
      },
      cancel(reason) {
        release();
        return reader.cancel(reason);
      },
    });
  }
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly store = $inject(AppStore);
  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly replicaHealth = $inject(ReplicaHealth);
  protected readonly trustedPeers = $inject(TrustedPeers);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly divert = $inject(ListenerDivert);
  protected readonly reader = new HeadersFileReader();
  protected readonly rulesCache = new Map<string, HeadersRule[] | null>();
  protected readonly lastSeen = new Map<string, string>();
  protected readonly sockets = new Set<ServerWebSocket<SocketData>>();
  public readonly pool = new ReplicaPool();
  protected readonly probes = new Map<number, AbortController>();
  protected server?: Server<SocketData>;
  protected readonly extra = new Map<string, Server<SocketData>>();
  protected flusher?: ReturnType<typeof setInterval>;
  protected unwatchStore?: () => void;
  protected root = "";
  /** Set until the Bay this one replaces has left. */
  protected takingOver = false;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.replicaHealth.registerDrainer((ports, graceMillis) =>
        this.drain(ports, graceMillis),
      );
      this.daemon.register({
        name: "proxy",
        restartOn: appsRestartOn,
        overlap: true,
        start: ({ paths, takingOver }) => {
          this.takingOver = Boolean(takingOver);
          const apps = this.config.current.apps;
          if (!apps.enabled) return;
          this.start(
            apps.dataDir ?? paths.dataDir,
            apps.proxy.bind,
            apps.proxy.port,
          );
        },
        stop: () => this.stop(),
      });
      // Not `overlap`: it starts once the Bay this one replaces has left.
      this.daemon.register({
        name: "proxy-settle",
        start: () => {
          this.takingOver = false;
          for (const port of this.ports()) this.divert.settle(port);
        },
        stop: () => {},
      });
    },
  });

  public get port(): number | undefined {
    return this.server?.port;
  }

  public start(root: string, hostname: string, port: number): void {
    this.root = root;
    this.unwatchStore?.();
    this.unwatchStore = this.store.onChange(() => this.rulesCache.clear());
    this.server = this.serve(hostname, port);
    this.flusher = setInterval(
      () => void this.flushLastSeen(),
      AppProxy.LAST_SEEN_FLUSH_MILLIS,
    );
    this.log.info("Proxy listening", {
      address: `${hostname}:${this.server.port}`,
    });
  }

  /**
   * A listener on `hostname:port` answering like the main one: the
   * front-door listener on the tunnel network's gateway (cloudflare
   * ingress). Closed with {@link unlisten} or with the proxy.
   */
  public listen(hostname: string, port: number): void {
    const key = `${hostname}:${port}`;
    if (this.extra.has(key)) return;
    this.extra.set(key, this.serve(hostname, port));
    this.log.info("Proxy listening", { address: key });
  }

  public async unlisten(hostname: string, port: number): Promise<void> {
    const key = `${hostname}:${port}`;
    const server = this.extra.get(key);
    if (!server) return;
    this.extra.delete(key);
    await Promise.race([server.stop(false), Bun.sleep(5000)]);
  }

  public listening(hostname: string, port: number): boolean {
    return this.extra.has(`${hostname}:${port}`);
  }

  protected serve(hostname: string, port: number): Server<SocketData> {
    return Bun.serve<SocketData>({
      hostname,
      port,
      reusePort: true,
      idleTimeout: 120,
      maxRequestBodySize: 1024 * 1024 * 1024,
      fetch: (request, server) => this.handle(request, server),
      websocket: {
        open: (ws) => this.openSocket(ws),
        message: (ws, message) => {
          const peer = ws.data.peer;
          const data =
            typeof message === "string" ? message : new Uint8Array(message);
          if (peer?.readyState === WebSocket.OPEN) peer.send(data);
          else ws.data.queue.push(data);
        },
        close: (ws, code, reason) => {
          this.sockets.delete(ws);
          const peer = ws.data.peer;
          if (peer && peer.readyState <= WebSocket.OPEN) {
            const safe = AppProxy.sanitizeClose(code, reason, 1000);
            try {
              peer.close(safe.code, safe.reason);
            } catch {}
          }
        },
      },
    });
  }

  /** Every port this proxy listens on. */
  protected ports(): number[] {
    const servers = [this.server, ...this.extra.values()];
    return [
      ...new Set(
        servers.flatMap((server) => (server?.port ? [server.port] : [])),
      ),
    ];
  }

  /**
   * Hand the new connections to the Bay that took over, if there is one
   * ({@link ListenerDivert}), stop accepting, let the requests in flight
   * finish, then close the open
   * WebSockets with 1001 (Bun's graceful stop waits on them forever): their
   * clients reconnect to the Bay that took over.
   */
  public async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    const ports = this.ports();
    this.server = undefined;
    this.unwatchStore?.();
    this.unwatchStore = undefined;
    if (this.flusher) clearInterval(this.flusher);
    this.flusher = undefined;
    // A Bay that gives up before it took over is the newcomer itself: the
    // connections would be sent to it, not to the one that stays.
    if (!this.takingOver) await this.divert.leave(ports);
    const extras = [...this.extra.values()];
    this.extra.clear();
    const extraStopping = extras.map((extra) => extra.stop(false));
    for (const probe of this.probes.values()) probe.abort();
    this.probes.clear();
    const stopping = server.stop(false);
    const deadline = this.dateTime.nowMillis() + 30_000;
    while (
      (server.pendingRequests > 0 ||
        extras.some((extra) => extra.pendingRequests > 0)) &&
      this.dateTime.nowMillis() < deadline
    )
      await Bun.sleep(50);
    for (const ws of this.sockets) {
      try {
        ws.close(1001, "Bay is restarting");
      } catch {}
    }
    this.sockets.clear();
    await Promise.race([
      Promise.all([stopping, ...extraStopping]),
      Bun.sleep(5000),
    ]);
    await this.flushLastSeen();
  }

  /** The apps that answered a request since the last flush, written to their records. */
  public async flushLastSeen(): Promise<void> {
    if (!this.lastSeen.size) return;
    const seen = [...this.lastSeen];
    this.lastSeen.clear();
    for (const [key, at] of seen) {
      if (!this.store.get(key)) continue;
      await this.store
        .patch(key, (app) => {
          if (!app.lastRequestAt || app.lastRequestAt < at)
            app.lastRequestAt = at;
        })
        .catch(() => {});
    }
  }

  protected touch(key: string, status: number): void {
    if (AppProxy.countsAsTraffic(status))
      this.lastSeen.set(key, this.dateTime.nowISOString());
  }

  protected byHost(host: string): AppRecord | undefined {
    const name = host.replace(/:\d+$/, "").toLowerCase();
    return this.store
      .list()
      .find((app) => app.domains.some((d) => d.toLowerCase() === name));
  }

  protected answer(
    status: number,
    text: string,
    extra: Record<string, string> = {},
  ): Response {
    return new Response(text, {
      status,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        [AppProxy.INGRESS_HEADER]: "1",
        ...extra,
      },
    });
  }

  public async handle(
    request: Request,
    server: Server<SocketData>,
  ): Promise<Response | undefined> {
    const url = new URL(request.url);
    const host = request.headers.get("host") ?? url.host;
    const app = this.byHost(host);
    if (!app)
      return this.answer(
        404,
        `no app registered for host ${host.replace(/:\d+$/, "")}`,
      );
    if (AppProxy.OPERATIONAL_PATHS.has(url.pathname))
      return this.answer(404, "404 page not found");
    const key = AppStore.appKey(app.name, app.env);
    const peer = server.requestIP(request)?.address;
    const trusted = Boolean(peer && this.trustedPeers.has(peer));

    if (app.runtime !== "image") {
      const file = await this.findStaticEntry(app, url.pathname);
      if (file) {
        const response = await this.serveFile(
          request,
          app,
          url.pathname,
          file.path,
          200,
          file.stat,
        );
        this.touch(key, response.status);
        return response;
      }
      if (app.static) {
        if (app.stopped) return this.answer(503, "app stopped");
        const response = await this.serveFallback(request, app, url.pathname);
        this.touch(key, response.status);
        return response;
      }
    }
    if (app.stopped) return this.answer(503, "app stopped");

    const headers = this.forwardHeaders(request, host, peer, trusted);
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      await this.supervisor.whenServing(key);
      const current = this.store.get(key) ?? app;
      const members = this.members(current);
      const healthy = members.filter(
        (m) => !this.replicaHealth.isEjected(m.port),
      );
      const replica = this.pool.next(key, healthy.length ? healthy : members);
      if (!replica) return this.answer(502, "app unavailable");
      const target = AppProxy.target("ws", replica.port, url);
      const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      for (const name of [
        "sec-websocket-key",
        "sec-websocket-version",
        "sec-websocket-extensions",
        "sec-websocket-protocol",
      ]) {
        delete headers[name];
      }
      const upgraded = server.upgrade(request, {
        data: {
          upstream: target.href,
          port: replica.port,
          headers,
          protocols,
          key,
          queue: [],
        },
        headers: {
          [AppProxy.INGRESS_HEADER]: "1",
          ...(protocols[0] ? { "sec-websocket-protocol": protocols[0] } : {}),
        },
      });
      if (upgraded) {
        this.touch(key, 101);
        return undefined;
      }
      return this.answer(400, "bad websocket upgrade");
    }
    return this.forward(request, url, key, headers);
  }

  /**
   * The request headers the app sees: hop-by-hop dropped, the edge's
   * client and geo headers stripped unless a trusted peer set them,
   * `X-Forwarded-*` and a fresh `X-Request-Id` always overwritten (a client
   * must not choose the id an operator greps by).
   */
  protected forwardHeaders(
    request: Request,
    host: string,
    peer: string | undefined,
    trusted: boolean,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (AppProxy.HOP_BY_HOP.includes(lower)) return;
      if (
        lower.startsWith("x-forwarded-") ||
        lower === "forwarded" ||
        lower === "x-request-id"
      )
        return;
      if (
        AppProxy.isEdgeHeader(lower) &&
        !(trusted && AppProxy.isCloudflareHeader(lower))
      )
        return;
      headers[lower] = value;
    });
    headers.host = host;
    headers["x-forwarded-host"] = host;
    headers["x-forwarded-proto"] = trusted
      ? "https"
      : new URL(request.url).protocol.replace(":", "");
    headers["x-request-id"] = AppProxy.requestId();
    const client = trusted ? (headers["cf-connecting-ip"] ?? peer) : peer;
    if (client) headers["x-forwarded-for"] = client;
    return headers;
  }

  /** The replicas the app is served by; one at its upstream port for a record with none. */
  protected members(app: AppRecord): PoolMember[] {
    return app.replicas?.length
      ? app.replicas.map((r) => ({ index: r.index, port: r.port }))
      : [{ index: 1, port: AppStore.upstreamPort(app) }];
  }

  /**
   * Out of the pool until a probe on its health path passes: once a
   * second, for as long as the replica is still in the app's pool.
   */
  public eject(key: string, port: number): void {
    if (!this.replicaHealth.eject(port)) return;
    this.log.warn("Replica out of the pool", { app: key, port });
    const controller = new AbortController();
    this.probes.get(port)?.abort();
    this.probes.set(port, controller);
    void (async () => {
      while (!controller.signal.aborted) {
        await Bun.sleep(AppProxy.PROBE_INTERVAL_MILLIS);
        if (controller.signal.aborted) break;
        const app = this.store.get(key);
        if (!app || !this.members(app).some((m) => m.port === port)) break;
        if (!this.replicaHealth.isEjected(port)) break;
        if (
          !(await ContainerSpecBuilder.checkHealth(port, app.healthPath, 1000))
        ) {
          this.log.info("Replica back in the pool", { app: key, port });
          break;
        }
      }
      // Only the newest probe readmits: one aborted by a readmit wakes up
      // late, after a new failure ejected the port again, and must leave it
      // out for the probe that ejection started.
      if (this.probes.get(port) !== controller) return;
      this.replicaHealth.rejoin(port);
      this.probes.delete(port);
    })();
  }

  /** Back in the pool at once: it just answered. */
  protected readmit(port: number): void {
    if (!this.replicaHealth.rejoin(port)) return;
    this.probes.get(port)?.abort();
    this.probes.delete(port);
  }

  /**
   * Until nothing the proxy serves goes to `ports`, or the grace is over:
   * requests in flight finish, then the WebSockets still open there are
   * closed with 1001, so their clients reconnect to the replicas serving now.
   */
  public async drain(ports: number[], graceMillis: number): Promise<void> {
    const set = new Set(ports);
    const deadline = this.dateTime.nowMillis() + graceMillis;
    while (
      ports.some((p) => this.pool.busy(p) > 0) &&
      this.dateTime.nowMillis() < deadline
    )
      await Bun.sleep(50);
    for (const ws of this.sockets) {
      if (set.has(ws.data.port)) {
        try {
          ws.close(1001, "the app moved");
        } catch {}
      }
    }
  }

  /**
   * Forward to one of the app's replicas, least busy first. A refused
   * connection while Bay holds the app (a switch it is making) is retried
   * on the same terms, as before. Otherwise a replica that fails is taken
   * out of the pool, and the request is sent once more elsewhere when that
   * is safe: always after a dial failure, since nothing reached the app;
   * after a reset only for a GET, HEAD or OPTIONS without a body, never a
   * write that may have happened. Anything else is a 502.
   */
  protected async forward(
    request: Request,
    url: URL,
    key: string,
    headers: Record<string, string>,
  ): Promise<Response> {
    const hasBody =
      request.body !== null &&
      request.method !== "GET" &&
      request.method !== "HEAD";
    const replayable =
      ReplicaPool.IDEMPOTENT_METHODS.has(request.method) && !hasBody;
    const canRetryBody = () =>
      !hasBody || (!request.bodyUsed && !request.body?.locked);
    const deadline = this.dateTime.nowMillis() + AppProxy.HOLD_MILLIS;
    const tried = new Set<number>();
    let retried = false;
    for (;;) {
      await this.supervisor.whenServing(key);
      const app = this.store.get(key);
      if (!app) return this.answer(404, "app removed");
      const members = this.members(app).filter((m) => !tried.has(m.port));
      const healthy = members.filter(
        (m) => !this.replicaHealth.isEjected(m.port),
      );
      // Every replica out of the pool: the next one is tried anyway, so an
      // app that came back before its probe is served, not refused.
      const replica = this.pool.pick(key, healthy.length ? healthy : members);
      if (!replica) {
        if (
          this.supervisor.held(key) &&
          this.dateTime.nowMillis() < deadline &&
          !request.signal.aborted
        ) {
          tried.clear();
          await Bun.sleep(200);
          continue;
        }
        return this.answer(502, "app unavailable");
      }
      const release = this.pool.acquire(replica.port);
      let upstream: Response;
      try {
        upstream = await this.send(AppProxy.target("http", replica.port, url), {
          method: request.method,
          headers,
          body: hasBody ? request.body : undefined,
          signal: request.signal,
        });
      } catch (error) {
        release();
        if (request.signal.aborted)
          return this.answer(499, "client closed the request");
        const code = (error as { code?: string }).code ?? "";
        const dial = ReplicaPool.isDialFailure(code);
        if (
          dial &&
          canRetryBody() &&
          this.supervisor.held(key) &&
          this.dateTime.nowMillis() < deadline
        ) {
          await Bun.sleep(200);
          continue;
        }
        this.eject(key, replica.port);
        tried.add(replica.port);
        if (!retried && canRetryBody() && (dial || replayable)) {
          retried = true;
          continue;
        }
        this.log.error("Upstream unreachable", {
          app: key,
          replica: replica.index,
          port: replica.port,
          code,
        });
        return this.answer(502, "app unavailable");
      }
      this.readmit(replica.port);
      this.touch(key, upstream.status);
      const out = new Headers(upstream.headers);
      for (const name of AppProxy.HOP_BY_HOP) out.delete(name);
      out.set(AppProxy.INGRESS_HEADER, "1");
      return new Response(
        AppProxy.counted(upstream.body, release, request.signal),
        {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: out,
        },
      );
    }
  }

  /**
   * One request to a replica, its answer neither followed nor decompressed.
   *
   * Bun's `fetch` drops the extra leading slashes of a path (`//metrics` goes
   * out as `/metrics`), which would hand the app a path Bay never checked: such
   * a request goes through `node:http`, which sends the path as it is.
   */
  protected async send(
    target: URL,
    init: {
      method: string;
      headers: Record<string, string>;
      body: ReadableStream<Uint8Array> | null | undefined;
      signal: AbortSignal;
    },
  ): Promise<Response> {
    if (!target.pathname.startsWith("//"))
      return fetch(target, {
        ...init,
        redirect: "manual",
        decompress: false,
      } as RequestInit);
    // `fetch` leaves the body unread when nothing listens, and `forward` then
    // sends it to another replica: dial first, for the same.
    if (init.body) await AppProxy.dial(target);
    const answer = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: init.method,
          headers: init.headers,
          signal: init.signal,
          agent: false,
        },
        resolve,
      );
      // Kept for the whole answer: an abort after the headers emits it too.
      outgoing.on("error", reject);
      if (init.body)
        pipeline(
          Readable.fromWeb(init.body as unknown as NodeReadableStream),
          outgoing,
        ).catch(reject);
      else outgoing.end();
    });
    const headers = new Headers();
    for (let i = 0; i < answer.rawHeaders.length; i += 2)
      headers.append(answer.rawHeaders[i]!, answer.rawHeaders[i + 1]!);
    // Past 599 a `Response` cannot be built: the app's fault, not a dead replica.
    const code = answer.statusCode ?? 502;
    const status = code > 599 ? 502 : code;
    const empty =
      init.method === "HEAD" ||
      status === 204 ||
      status === 205 ||
      status === 304;
    if (empty) answer.on("error", () => {}).resume();
    return new Response(
      empty ? null : (Readable.toWeb(answer) as unknown as ReadableStream),
      { status, statusText: answer.statusMessage, headers },
    );
  }

  /** Reject with the dial's own error when nothing listens at `target`. */
  protected static dial(target: URL): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = connect(Number(target.port), target.hostname);
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
    });
  }

  protected openSocket(ws: ServerWebSocket<SocketData>): void {
    this.sockets.add(ws);
    const { upstream, headers, protocols } = ws.data;
    let peer: WebSocket;
    try {
      peer = new WebSocket(upstream, {
        headers,
        protocols,
      } as unknown as string[]);
    } catch (error) {
      this.log.warn("WebSocket upstream refused", { app: ws.data.key, error });
      this.eject(ws.data.key, ws.data.port);
      try {
        ws.close(1011, "app unavailable");
      } catch {}
      return;
    }
    let opened = false;
    peer.binaryType = "arraybuffer";
    ws.data.peer = peer;
    peer.addEventListener("open", () => {
      opened = true;
      for (const message of ws.data.queue) peer.send(message);
      ws.data.queue = [];
    });
    peer.addEventListener("message", (event) => {
      const data = event.data;
      ws.send(
        typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer),
      );
    });
    peer.addEventListener("close", (event) => {
      if (ws.readyState === WebSocket.OPEN) {
        const safe = AppProxy.sanitizeClose(event.code, event.reason, 1011);
        try {
          ws.close(safe.code, safe.reason);
        } catch {}
      }
    });
    peer.addEventListener("error", () => {
      if (!opened) this.eject(ws.data.key, ws.data.port);
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.close(1011, "app unavailable");
        } catch {}
      }
    });
  }

  // ------------------------------------------------------------- statics

  /** Releases newest first, current first of all. */
  protected releases(app: AppRecord): string[] {
    const dir = join(this.root, "apps", `${app.name}-${app.env}`, "releases");
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((r) => r !== app.release);
    } catch {
      return [];
    }
    return [app.release, ...names.sort().toReversed()];
  }

  protected async findStaticEntry(
    app: AppRecord,
    urlPath: string,
  ): Promise<{ path: string; stat: Stats } | undefined> {
    let clean = AppProxy.cleanPath(urlPath);
    if (AppProxy.CONFIG_FILES.has(clean)) return undefined;
    if (clean === "/") clean = "/index.html";
    const names = [clean];
    if (app.static && !extname(clean))
      names.push(`${clean}.html`, `${clean}/index.html`);
    const instance = join(this.root, "apps", `${app.name}-${app.env}`);
    for (const release of this.releases(app)) {
      const base = join(instance, "releases", release, PUBLIC_DIR);
      for (const name of names) {
        const candidate = join(base, name);
        if (!candidate.startsWith(base + sep)) continue;
        try {
          const st = await stat(candidate);
          if (st.isFile()) return { path: candidate, stat: st };
        } catch {}
      }
    }
    return undefined;
  }

  protected async serveFallback(
    request: Request,
    app: AppRecord,
    urlPath: string,
  ): Promise<Response> {
    const clean = AppProxy.cleanPath(urlPath);
    if (!extname(clean) && !AppProxy.CONFIG_FILES.has(clean)) {
      const shell = await this.findStaticEntry(app, "/200.html");
      if (shell)
        return this.serveFile(
          request,
          app,
          urlPath,
          shell.path,
          200,
          shell.stat,
        );
    }
    const notFound = await this.findStaticEntry(app, "/404.html");
    if (notFound)
      return this.serveFile(
        request,
        app,
        urlPath,
        notFound.path,
        404,
        notFound.stat,
      );
    return this.answer(404, "404 page not found");
  }

  /** The `_headers` of the release being served, read once; one that does not parse is served as none. */
  protected rulesFor(app: AppRecord): HeadersRule[] | null {
    const path = join(
      this.root,
      "apps",
      `${app.name}-${app.env}`,
      "releases",
      app.release,
      PUBLIC_DIR,
      "_headers",
    );
    if (this.rulesCache.has(path)) return this.rulesCache.get(path)!;
    let rules: HeadersRule[] | null = null;
    if (existsSync(path)) {
      try {
        rules = this.reader.read(readFileSync(path, "utf8"), path);
      } catch (error) {
        this.log.warn(
          "_headers does not parse; serving the release as if it had none",
          { app: AppStore.appKey(app.name, app.env), error },
        );
      }
    }
    this.rulesCache.set(path, rules);
    return rules;
  }

  protected async serveFile(
    request: Request,
    app: AppRecord,
    urlPath: string,
    file: string,
    status: number,
    fileStat?: Stats,
  ): Promise<Response> {
    let baseStat = fileStat;
    if (!baseStat) {
      try {
        baseStat = await stat(file);
        if (!baseStat.isFile()) return this.answer(404, "404 page not found");
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "ENOENT" || code === "ENOTDIR")
          return this.answer(404, "404 page not found");
        throw error;
      }
    }
    const headers: Record<string, string | string[] | undefined> = {
      [AppProxy.INGRESS_HEADER]: "1",
      vary: "Accept-Encoding",
    };
    const rules = this.rulesFor(app);
    headers["cache-control"] = rules
      ? AppProxy.DEFAULT_CACHE_CONTROL
      : status === 200
        ? AppProxy.hashedCacheControl(file)
        : "no-cache";
    const type = Bun.file(file).type;
    headers["content-type"] = type;
    let body = Bun.file(file);
    let servedStat = baseStat;
    let encoding: string | undefined;
    const accept = request.headers.get("accept-encoding") ?? "";
    for (const [token, suffix] of [
      ["br", ".br"],
      ["gzip", ".gz"],
    ] as const) {
      if (!accept.includes(token)) continue;
      try {
        const st = await stat(file + suffix);
        if (st.isFile()) {
          body = Bun.file(file + suffix);
          headers["content-encoding"] = token;
          servedStat = st;
          encoding = token;
          break;
        }
      } catch {}
    }
    if (rules)
      this.reader.apply(rules, new URL(urlPath, "http://x").pathname, headers);
    const out = new Headers();
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined) continue;
      for (const v of Array.isArray(value) ? value : [value])
        out.append(name, v);
    }
    const etag = encoding
      ? `"${servedStat.mtimeMs.toString(36)}-${servedStat.size.toString(36)}-${encoding}"`
      : `"${servedStat.mtimeMs.toString(36)}-${servedStat.size.toString(36)}"`;
    out.set("etag", etag);
    if (status === 200 && request.headers.get("if-none-match") === etag)
      return new Response(null, { status: 304, headers: out });
    return new Response(request.method === "HEAD" ? null : body, {
      status,
      headers: out,
    });
  }
}
