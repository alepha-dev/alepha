/**
 * Echo backend server for #Q4985 soak testing.
 *
 * Endpoints:
 *   GET  /__health
 *   GET  /ping                   -> tiny JSON with backend name & pid
 *   GET  /stream?mb=10&delayMs=0 -> streamed binary payload in 64 KiB chunks (no buffering)
 *   POST /upload                 -> streamed upload sink, returns exact byte count
 *   GET  /slow-headers?ms=400    -> waits before responding (abort / kill target)
 *   WS   /ws                     -> echoes text & binary frames back to sender
 */

let name = "blue";
let port = 9001;
let bind = "127.0.0.1";
let defaultChunkDelayMs = 0;

const argv = Bun.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = argv[i + 1];
  if (a === "--name" && next) {
    name = next;
    i++;
  } else if (a === "--port" && next) {
    port = Number(next);
    i++;
  } else if (a === "--bind" && next) {
    bind = next;
    i++;
  } else if (a === "--chunk-delay-ms" && next) {
    defaultChunkDelayMs = Number(next);
    i++;
  }
}

const CHUNK_SIZE = 64 * 1024;
const reusableChunk = new Uint8Array(CHUNK_SIZE);
for (let i = 0; i < CHUNK_SIZE; i++) {
  reusableChunk[i] = (i * 31 + 17) & 0xff;
}

const server = Bun.serve({
  hostname: bind,
  port,
  idleTimeout: 120,
  maxRequestBodySize: 128 * 1024 * 1024,

  async fetch(req, srv) {
    const url = new URL(req.url);

    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      if (srv.upgrade(req, { data: { openedAt: Date.now() } })) return;
      return new Response("upgrade failed\n", { status: 400 });
    }

    if (url.pathname === "/__health") {
      return new Response("ok\n", { status: 200 });
    }

    if (url.pathname === "/ping") {
      return Response.json({
        backend: name,
        pid: process.pid,
        host: req.headers.get("host"),
        forwardedHost: req.headers.get("x-forwarded-host"),
        requestId: req.headers.get("x-request-id"),
      });
    }

    if (url.pathname === "/slow-headers") {
      const ms = Math.min(30_000, Math.max(0, Number(url.searchParams.get("ms") ?? "400")));
      await Bun.sleep(ms);
      if (req.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      return Response.json({ backend: name, waitedMs: ms });
    }

    if (url.pathname === "/stream") {
      const mb = Math.min(64, Math.max(0.0625, Number(url.searchParams.get("mb") ?? "10")));
      const delayMs = Math.min(
        500,
        Math.max(0, Number(url.searchParams.get("delayMs") ?? String(defaultChunkDelayMs))),
      );
      const totalBytes = Math.round(mb * 1024 * 1024);
      let sent = 0;
      let cancelled = false;

      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (cancelled || req.signal.aborted) {
            try {
              controller.close();
            } catch {}
            return;
          }
          if (sent >= totalBytes) {
            controller.close();
            return;
          }
          if (delayMs > 0) {
            await Bun.sleep(delayMs);
            if (cancelled || req.signal.aborted) {
              try {
                controller.close();
              } catch {}
              return;
            }
          }
          const remaining = totalBytes - sent;
          const slice =
            remaining >= CHUNK_SIZE ? reusableChunk : reusableChunk.subarray(0, remaining);
          sent += slice.byteLength;
          controller.enqueue(slice);
        },
        cancel() {
          cancelled = true;
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(totalBytes),
          "x-backend": name,
        },
      });
    }

    if (url.pathname === "/upload" && req.method === "POST") {
      let bytes = 0;
      if (req.body) {
        try {
          for await (const chunk of req.body) {
            bytes += chunk.byteLength;
          }
        } catch {
          return new Response("aborted upload\n", { status: 499 });
        }
      }
      return Response.json({ backend: name, bytes });
    }

    return new Response(`not found on ${name}: ${url.pathname}\n`, { status: 404 });
  },

  websocket: {
    idleTimeout: 120,
    maxPayloadLength: 16 * 1024 * 1024,
    message(ws, message) {
      ws.send(message);
    },
  },
});

const shutdown = async () => {
  await server.stop(true);
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

console.log(
  JSON.stringify({
    event: "backend_ready",
    name,
    pid: process.pid,
    port: server.port,
  }),
);
