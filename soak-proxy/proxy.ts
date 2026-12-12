/**
 * Throwaway Bun.serve reverse proxy prototype for #Q4985.
 *
 * Features:
 * - Host-based routing to blue/green, slow, and killable backends
 * - Streaming HTTP forwarding via fetch() (never buffers req/res bodies, decompress: false)
 * - Explicit bidirectional WebSocket bridge (server.upgrade + outbound WebSocket)
 *   with ws.pause() / ws.resume() backpressure in both directions
 * - Atomic blue/green swap on SIGUSR1
 * - Graceful SO_REUSEPORT handoff on SIGTERM (drain HTTP, send 1001 to WebSockets)
 */

import type { ServerWebSocket } from "bun";

interface ProxyConfig {
  bind: string;
  port: number;
  blueUrl: string;
  greenUrl: string;
  slowUrl: string;
  killUrl: string;
  initialSlot: "blue" | "green";
  drainTimeoutMs: number;
  wsHighWaterBytes: number;
  wsLowWaterBytes: number;
}

interface WsBridgeData {
  upstreamUrl: string;
  headers: Record<string, string>;
  upstream: WebSocket | null;
  pendingToUpstream: Array<string | Uint8Array>;
  pendingBytes: number;
  clientPaused: boolean;
  upstreamPaused: boolean;
  closed: boolean;
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const WS_STRIP_HEADERS = new Set([
  ...HOP_BY_HOP,
  "host",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
]);

function parseArgs(argv: string[]): ProxyConfig {
  const env = process.env;
  const cfg: ProxyConfig = {
    bind: env.BIND ?? "127.0.0.1",
    port: Number(env.PORT ?? "8080"),
    blueUrl: env.BLUE_URL ?? "http://127.0.0.1:9001",
    greenUrl: env.GREEN_URL ?? "http://127.0.0.1:9002",
    slowUrl: env.SLOW_URL ?? "http://127.0.0.1:9003",
    killUrl: env.KILL_URL ?? "http://127.0.0.1:9004",
    initialSlot: env.INITIAL_SLOT === "green" ? "green" : "blue",
    drainTimeoutMs: Number(env.DRAIN_TIMEOUT_MS ?? "15000"),
    wsHighWaterBytes: Number(env.WS_HIGH_WATER ?? String(256 * 1024)),
    wsLowWaterBytes: Number(env.WS_LOW_WATER ?? String(64 * 1024)),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--bind" && next) {
      cfg.bind = next;
      i++;
    } else if (arg === "--port" && next) {
      cfg.port = Number(next);
      i++;
    } else if (arg === "--blue" && next) {
      cfg.blueUrl = next;
      i++;
    } else if (arg === "--green" && next) {
      cfg.greenUrl = next;
      i++;
    } else if (arg === "--slow" && next) {
      cfg.slowUrl = next;
      i++;
    } else if (arg === "--kill" && next) {
      cfg.killUrl = next;
      i++;
    } else if (arg === "--slot" && next) {
      cfg.initialSlot = next === "green" ? "green" : "blue";
      i++;
    } else if (arg === "--drain-ms" && next) {
      cfg.drainTimeoutMs = Number(next);
      i++;
    }
  }
  return cfg;
}

const config = parseArgs(Bun.argv.slice(2));
let activeSlot: "blue" | "green" = config.initialSlot;
let swapCount = 0;
let shuttingDown = false;
const startedAt = Date.now();

const activeSockets = new Set<ServerWebSocket<WsBridgeData>>();
const pausedClients = new Set<ServerWebSocket<WsBridgeData>>();

function stripPort(hostHeader: string | null): string {
  if (!hostHeader) return "";
  const lower = hostHeader.trim().toLowerCase();
  if (lower.startsWith("[")) {
    const end = lower.indexOf("]");
    return end >= 0 ? lower.slice(0, end + 1) : lower;
  }
  const colon = lower.indexOf(":");
  return colon >= 0 ? lower.slice(0, colon) : lower;
}

function resolveUpstream(host: string): string | null {
  switch (host) {
    case "app.example.test":
      return activeSlot === "blue" ? config.blueUrl : config.greenUrl;
    case "slow.example.test":
      return config.slowUrl;
    case "kill.example.test":
      return config.killUrl;
    default:
      return null;
  }
}

function mintRequestId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function sanitizeCloseCode(code: number | undefined): number {
  if (
    typeof code !== "number" ||
    code < 1000 ||
    code > 4999 ||
    code === 1004 ||
    code === 1005 ||
    code === 1006 ||
    code === 1015
  ) {
    return 1000;
  }
  return code;
}

function buildForwardHeaders(req: Request, clientIp: string): Headers {
  const out = new Headers();
  const connectionTokens = new Set(
    (req.headers.get("connection") ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || connectionTokens.has(lower)) return;
    if (lower.startsWith("cf-") || lower === "true-client-ip") return;
    out.append(key, value);
  });
  out.set("x-forwarded-host", req.headers.get("host") ?? "");
  out.set("x-forwarded-proto", "http");
  out.set("x-forwarded-for", clientIp);
  out.set("x-request-id", mintRequestId());
  return out;
}

function buildWsHeaders(req: Request, clientIp: string): Record<string, string> {
  const out: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (WS_STRIP_HEADERS.has(lower)) return;
    if (lower.startsWith("cf-") || lower === "true-client-ip") return;
    out[key] = value;
  });
  out["x-forwarded-host"] = req.headers.get("host") ?? "";
  out["x-forwarded-proto"] = "http";
  out["x-forwarded-for"] = clientIp;
  out["x-request-id"] = mintRequestId();
  return out;
}

function filterResponseHeaders(src: Headers): Headers {
  const out = new Headers();
  const connectionTokens = new Set(
    (src.get("connection") ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  src.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || connectionTokens.has(lower)) return;
    out.append(key, value);
  });
  return out;
}

function cleanupBridge(ws: ServerWebSocket<WsBridgeData>, code?: number, reason?: string) {
  const data = ws.data;
  if (data.closed) return;
  data.closed = true;
  activeSockets.delete(ws);
  pausedClients.delete(ws);
  data.pendingToUpstream.length = 0;
  data.pendingBytes = 0;

  const up = data.upstream;
  data.upstream = null;
  if (up) {
    up.onopen = null;
    up.onmessage = null;
    up.onerror = null;
    up.onclose = null;
    if (up.readyState === WebSocket.CONNECTING || up.readyState === WebSocket.OPEN) {
      try {
        up.close(sanitizeCloseCode(code), reason?.slice(0, 120) ?? "");
      } catch {
        try {
          (up as unknown as { terminate?: () => void }).terminate?.();
        } catch {}
      }
    }
  }
}

// Single shared interval to resume paused client sockets once upstream drains.
const backpressureTimer = setInterval(() => {
  for (const ws of pausedClients) {
    const data = ws.data;
    const up = data.upstream;
    if (data.closed || !up || up.readyState !== WebSocket.OPEN) {
      pausedClients.delete(ws);
      continue;
    }
    if (up.bufferedAmount <= config.wsLowWaterBytes) {
      data.clientPaused = false;
      pausedClients.delete(ws);
      try {
        ws.resume();
      } catch {}
    }
  }
}, 20);
backpressureTimer.unref();

const server = Bun.serve<WsBridgeData>({
  hostname: config.bind,
  port: config.port,
  reusePort: true,
  idleTimeout: 120,
  maxRequestBodySize: 128 * 1024 * 1024,

  async fetch(req, srv) {
    const url = new URL(req.url);
    const host = stripPort(req.headers.get("host"));

    if (
      url.pathname === "/__soak/status" &&
      (host === "127.0.0.1" || host === "localhost" || host === "status.internal")
    ) {
      return Response.json({
        pid: process.pid,
        slot: activeSlot,
        swaps: swapCount,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        pendingRequests: srv.pendingRequests,
        pendingWebSockets: srv.pendingWebSockets,
        activeBridgeSockets: activeSockets.size,
        shuttingDown,
      });
    }

    const upstreamBase = resolveUpstream(host);
    if (!upstreamBase) {
      return new Response(`no app registered for host ${host}\n`, { status: 404 });
    }

    const clientIp = srv.requestIP(req)?.address ?? "127.0.0.1";

    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const wsBase = upstreamBase.replace(/^http/, "ws");
      const upstreamUrl = `${wsBase}${url.pathname}${url.search}`;
      const ok = srv.upgrade(req, {
        data: {
          upstreamUrl,
          headers: buildWsHeaders(req, clientIp),
          upstream: null,
          pendingToUpstream: [],
          pendingBytes: 0,
          clientPaused: false,
          upstreamPaused: false,
          closed: false,
        },
      });
      if (ok) return;
      return new Response("websocket upgrade failed\n", { status: 400 });
    }

    const targetUrl = `${upstreamBase}${url.pathname}${url.search}`;
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const forwardHeaders = buildForwardHeaders(req, clientIp);

    try {
      const upstreamRes = await fetch(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        body: hasBody ? req.body : undefined,
        redirect: "manual",
        signal: req.signal,
        // @ts-expect-error Bun-specific fetch option: do not auto-decompress proxied streams
        decompress: false,
      });

      if (req.signal.aborted) {
        try {
          await upstreamRes.body?.cancel();
        } catch {}
        return new Response(null, { status: 499 });
      }

      const headers = filterResponseHeaders(upstreamRes.headers);
      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers,
      });
    } catch {
      if (req.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      return new Response("app unavailable\n", { status: 502 });
    }
  },

  websocket: {
    idleTimeout: 120,
    maxPayloadLength: 16 * 1024 * 1024,
    backpressureLimit: config.wsHighWaterBytes * 2,

    open(clientWs) {
      const data = clientWs.data;
      activeSockets.add(clientWs);

      // Pause reading client frames until upstream connects.
      data.clientPaused = true;
      try {
        clientWs.pause();
      } catch {}

      let upstream: WebSocket;
      try {
        upstream = new WebSocket(data.upstreamUrl, {
          headers: data.headers,
        } as unknown as string[]);
      } catch {
        cleanupBridge(clientWs, 1011, "upstream dial error");
        try {
          clientWs.close(1011, "upstream dial error");
        } catch {}
        return;
      }

      upstream.binaryType = "arraybuffer";
      data.upstream = upstream;

      upstream.onopen = () => {
        if (data.closed) {
          try {
            upstream.close(1000);
          } catch {}
          return;
        }
        while (data.pendingToUpstream.length > 0 && upstream.readyState === WebSocket.OPEN) {
          const item = data.pendingToUpstream.shift()!;
          upstream.send(item);
        }
        data.pendingBytes = 0;
        if (data.clientPaused) {
          data.clientPaused = false;
          try {
            clientWs.resume();
          } catch {}
        }
      };

      upstream.onmessage = (ev) => {
        if (data.closed) return;
        const payload = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : String(ev.data);
        const sent = clientWs.send(payload);
        if (sent === -1 || clientWs.getBufferedAmount() > config.wsHighWaterBytes) {
          if (!data.upstreamPaused) {
            data.upstreamPaused = true;
            try {
              (upstream as unknown as { pause?: () => void }).pause?.();
            } catch {}
          }
        }
      };

      upstream.onerror = () => {
        if (data.closed) return;
        cleanupBridge(clientWs, 1011, "upstream error");
        try {
          clientWs.close(1011, "upstream error");
        } catch {}
      };

      upstream.onclose = (ev) => {
        if (data.closed) return;
        const code = sanitizeCloseCode(ev.code);
        cleanupBridge(clientWs, code, ev.reason);
        try {
          clientWs.close(code, ev.reason?.slice(0, 120) ?? "");
        } catch {}
      };
    },

    message(clientWs, message) {
      const data = clientWs.data;
      if (data.closed) return;
      const up = data.upstream;
      if (!up) return;

      if (up.readyState === WebSocket.CONNECTING) {
        const chunk = typeof message === "string" ? message : new Uint8Array(message);
        data.pendingBytes += typeof chunk === "string" ? chunk.length : chunk.byteLength;
        data.pendingToUpstream.push(chunk);
        if (data.pendingBytes > config.wsHighWaterBytes && !data.clientPaused) {
          data.clientPaused = true;
          try {
            clientWs.pause();
          } catch {}
        }
        return;
      }

      if (up.readyState !== WebSocket.OPEN) return;
      up.send(message);

      if (up.bufferedAmount > config.wsHighWaterBytes && !data.clientPaused) {
        data.clientPaused = true;
        pausedClients.add(clientWs);
        try {
          clientWs.pause();
        } catch {}
      }
    },

    drain(clientWs) {
      const data = clientWs.data;
      if (data.closed || !data.upstreamPaused) return;
      if (clientWs.getBufferedAmount() <= config.wsLowWaterBytes) {
        data.upstreamPaused = false;
        try {
          (data.upstream as unknown as { resume?: () => void } | null)?.resume?.();
        } catch {}
      }
    },

    close(clientWs, code, reason) {
      cleanupBridge(clientWs, code, reason);
    },
  },
});

process.on("SIGUSR1", () => {
  activeSlot = activeSlot === "blue" ? "green" : "blue";
  swapCount++;
  console.log(
    JSON.stringify({
      event: "swap",
      pid: process.pid,
      slot: activeSlot,
      swaps: swapCount,
      ts: new Date().toISOString(),
    }),
  );
});

async function gracefulDrain(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(
    JSON.stringify({
      event: "drain_start",
      signal,
      pid: process.pid,
      pendingRequests: server.pendingRequests,
      pendingWebSockets: server.pendingWebSockets,
      ts: new Date().toISOString(),
    }),
  );

  // Stop accepting new connections while in-flight HTTP requests complete.
  const stopPromise = server.stop(false);

  // Wait for in-flight HTTP requests to drain before closing long-lived WebSockets.
  const deadline = Date.now() + config.drainTimeoutMs;
  while (server.pendingRequests > 0 && Date.now() < deadline) {
    await Bun.sleep(25);
  }

  // Ask long-lived WebSockets to reconnect to the successor process (1001 Going Away).
  for (const ws of Array.from(activeSockets)) {
    cleanupBridge(ws, 1001, "proxy handoff");
    try {
      ws.close(1001, "proxy handoff");
    } catch {}
  }

  // Give server.stop(false) a short window to finish cleanly; force-close if needed.
  await Promise.race([stopPromise, Bun.sleep(3000)]);
  if (server.pendingRequests > 0 || server.pendingWebSockets > 0) {
    await server.stop(true);
  }

  clearInterval(backpressureTimer);
  console.log(
    JSON.stringify({
      event: "drain_done",
      pid: process.pid,
      ts: new Date().toISOString(),
    }),
  );
  process.exit(0);
}

process.on("SIGTERM", () => void gracefulDrain("SIGTERM"));
process.on("SIGINT", () => void gracefulDrain("SIGINT"));

console.log(
  JSON.stringify({
    event: "ready",
    pid: process.pid,
    bind: config.bind,
    port: server.port,
    slot: activeSlot,
    ts: new Date().toISOString(),
  }),
);
