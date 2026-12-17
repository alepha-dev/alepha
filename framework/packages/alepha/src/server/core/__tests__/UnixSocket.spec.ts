import { spawnSync } from "node:child_process";
import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha, TimeoutError, z } from "alepha";
import {
  $action,
  $route,
  $sse,
  AlephaServer,
  HttpClient,
  HttpError,
  MemoryHttpClient,
  ServerProvider,
} from "alepha/server";
import { ServerMetricsProvider } from "alepha/server/metrics";
import { afterEach, describe, expect, it } from "vitest";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  // Keep path short for the OS sun_path byte limit (103B macOS / 107B Linux).
  const dir = await mkdtemp(join(tmpdir(), "alepha-unix-"));
  tempDirs.push(dir);
  return dir;
}

async function createStaleUnixSocket(socketPath: string): Promise<void> {
  // Bind in a child process and terminate with SIGKILL so the kernel leaves an
  // authentic dead socket inode behind (dialing it fails with ECONNREFUSED).
  spawnSync(
    process.execPath,
    [
      "-e",
      `const net = require("node:net"); net.createServer().listen(process.argv[1], () => process.kill(process.pid, "SIGKILL"));`,
      socketPath,
    ],
    { stdio: "ignore" },
  );
  expect((await lstat(socketPath)).isSocket()).toBe(true);
}

describe("Unix domain sockets (Node)", () => {
  const apps: Alepha[] = [];

  afterEach(async () => {
    while (apps.length > 0) {
      const app = apps.pop()!;
      await app.stop().catch(() => {});
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("listens on SERVER_UNIX with default and custom SERVER_UNIX_MODE, wires $action/$sse/metrics, and unlinks on stop", async () => {
    const dir = await makeTempDir();
    const socketPath = join(dir, "app.sock");

    class App {
      ping = $action({
        method: "GET",
        path: "/ping",
        schema: {
          response: z.object({ ok: z.boolean(), host: z.text() }),
        },
        handler: ({ headers }) => ({
          ok: true,
          host: headers.host ?? "",
        }),
      });

      echo = $action({
        method: "POST",
        path: "/echo",
        schema: {
          body: z.object({ text: z.text() }),
          response: z.object({ echoed: z.text() }),
        },
        handler: ({ body }) => ({ echoed: body.text }),
      });

      events = $sse({
        path: "/events",
        schema: {
          data: z.object({ step: z.integer() }),
        },
        handler: async ({ emit, close }) => {
          emit({ step: 1 });
          emit({ step: 2 });
          close();
        },
      });
    }

    const alepha = Alepha.create({
      env: {
        NODE_ENV: "test",
        SERVER_UNIX: socketPath,
        SERVER_UNIX_MODE: "0660",
      },
    })
      .with(AlephaServer)
      .with(App);
    apps.push(alepha);

    const app = alepha.inject(App);
    const server = alepha.inject(ServerProvider);
    const metrics = alepha.inject(ServerMetricsProvider);

    await alepha.start();

    expect(server.unix).toBe(socketPath);
    expect(server.hostname).toBe(`unix://${socketPath}`);
    expect(() => new URL(server.hostname)).not.toThrow();

    // Verify Unix mode applied
    const stat = await lstat(socketPath);
    expect(stat.isSocket()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o660);

    // Metrics treats unix:// as loopback-only
    expect(
      (metrics as unknown as { isLoopbackOnly(): boolean }).isLoopbackOnly(),
    ).toBe(true);

    // $action.fetch() routes over the bound Unix socket automatically
    const ping = await app.ping.fetch();
    expect(ping.status).toBe(200);
    expect(ping.data).toEqual({ ok: true, host: "localhost" });

    const echoed = await app.echo.fetch({ body: { text: "hello unix" } });
    expect(echoed.data).toEqual({ echoed: "hello unix" });

    // $sse.fetch() streams over the bound Unix socket automatically
    const stream = await app.events.fetch();
    const received: Array<{ step: number }> = [];
    for await (const event of stream) {
      received.push(event);
    }
    expect(received).toEqual([{ step: 1 }, { step: 2 }]);

    // Unlinked cleanly on stop()
    await alepha.stop();
    apps.pop();
    await expect(lstat(socketPath)).rejects.toThrow();
  });

  it("supports raw/unparsed responses (NDJSON as application/json and raw bytes as text/plain) and fetchRaw", async () => {
    const dir = await makeTempDir();
    const socketPath = join(dir, "raw.sock");

    class RawApp {
      ndjson = $route({
        method: "POST",
        path: "/pull",
        handler: ({ reply }) => {
          reply.setHeader("content-type", "application/json");
          return '{"status":"downloading"}\n{"status":"done"}\n';
        },
      });

      logs = $route({
        method: "GET",
        path: "/logs",
        handler: ({ reply }) => {
          reply.setHeader("content-type", "text/plain");
          return Buffer.from([1, 0, 0, 0, 0, 0, 0, 5, 104, 101, 108, 108, 111]);
        },
      });

      fail = $route({
        method: "GET",
        path: "/fail",
        handler: ({ reply }) => {
          reply.status = 404;
          reply.setHeader("content-type", "application/json");
          return JSON.stringify({ message: "no such container" });
        },
      });
    }

    const alepha = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: socketPath },
    })
      .with(AlephaServer)
      .with(RawApp);
    apps.push(alepha);
    await alepha.start();

    const http = alepha.inject(HttpClient);

    // raw: true returns untouched Response even when content-type is application/json (NDJSON)
    const pullRes = await http.fetch("http://docker/pull", {
      method: "POST",
      unix: socketPath,
      raw: true,
    });
    expect(pullRes.data).toBeInstanceOf(Response);
    const lines = (await pullRes.data.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([{ status: "downloading" }, { status: "done" }]);

    // raw: true preserves binary bytes even when content-type is text/plain
    const logsRes = await http.fetch("http://docker/logs", {
      unix: socketPath,
      raw: true,
    });
    const bytes = new Uint8Array(await logsRes.data.arrayBuffer());
    expect(Array.from(bytes.slice(0, 8))).toEqual([1, 0, 0, 0, 0, 0, 0, 5]);
    expect(Buffer.from(bytes.slice(8)).toString("utf8")).toBe("hello");

    // raw: true still throws HttpError on 4xx/5xx
    await expect(
      http.fetch("http://docker/fail", { unix: socketPath, raw: true }),
    ).rejects.toBeInstanceOf(HttpError);

    // fetchRaw returns the raw 404 Response without throwing or consuming body
    const rawFail = await http.fetchRaw("http://docker/fail", {
      unix: socketPath,
    });
    expect(rawFail.status).toBe(404);
    expect(await rawFail.json()).toEqual({ message: "no such container" });
  });

  it("isolates cache and GET deduplication across distinct Unix sockets sharing the same URL", async () => {
    const dir = await makeTempDir();
    const sockA = join(dir, "a.sock");
    const sockB = join(dir, "b.sock");

    class AppA {
      id = $action({
        method: "GET",
        path: "/id",
        schema: { response: z.object({ server: z.text() }) },
        handler: async () => {
          await new Promise((r) => setTimeout(r, 30));
          return { server: "A" };
        },
      });
    }

    class AppB {
      id = $action({
        method: "GET",
        path: "/id",
        schema: { response: z.object({ server: z.text() }) },
        handler: async () => {
          await new Promise((r) => setTimeout(r, 30));
          return { server: "B" };
        },
      });
    }

    const appA = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: sockA },
    })
      .with(AlephaServer)
      .with(AppA);
    const appB = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: sockB },
    })
      .with(AlephaServer)
      .with(AppB);
    apps.push(appA, appB);
    await Promise.all([appA.start(), appB.start()]);

    const http = Alepha.create().inject(HttpClient);

    // Concurrent GETs with the same dummy URL hit different sockets (no dedup collision)
    const [resA, resB] = await Promise.all([
      http.fetch("http://localhost/api/id", { unix: sockA, localCache: true }),
      http.fetch("http://localhost/api/id", { unix: sockB, localCache: true }),
    ]);
    expect(resA.data).toEqual({ server: "A" });
    expect(resB.data).toEqual({ server: "B" });

    // Cached reads remain isolated by socket path
    const cachedA = await http.fetch("http://localhost/api/id", {
      unix: sockA,
      localCache: true,
    });
    const cachedB = await http.fetch("http://localhost/api/id", {
      unix: sockB,
      localCache: true,
    });
    expect(cachedA.data).toEqual({ server: "A" });
    expect(cachedB.data).toEqual({ server: "B" });
  });

  it("preserves raw errno codes (ENOENT, ECONNREFUSED) on Node Unix transport errors", async () => {
    const dir = await makeTempDir();
    const missing = join(dir, "missing.sock");
    const stale = join(dir, "stale.sock");
    await createStaleUnixSocket(stale);

    const http = Alepha.create().inject(HttpClient);
    let missingErr: unknown;
    try {
      await http.fetchRaw("http://localhost/health", { unix: missing });
    } catch (error) {
      missingErr = error;
    }
    expect((missingErr as NodeJS.ErrnoException)?.code).toBe("ENOENT");

    let refusedErr: unknown;
    try {
      await http.fetchRaw("http://localhost/health", { unix: stale });
    } catch (error) {
      refusedErr = error;
    }
    expect((refusedErr as NodeJS.ErrnoException)?.code).toBe("ECONNREFUSED");
  });

  it("cleans up a stale socket on ECONNREFUSED, refuses a live socket without unlinking it, and rejects overlong paths", async () => {
    const dir = await makeTempDir();

    // 0. Stale socket (ECONNREFUSED) is unlinked and replaced cleanly
    const stalePath = join(dir, "stale-bind.sock");
    await createStaleUnixSocket(stalePath);
    class StaleApp {
      ok = $action({
        method: "GET",
        path: "/ok",
        schema: { response: z.text() },
        handler: () => "recovered",
      });
    }
    const app0 = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: stalePath },
    })
      .with(AlephaServer)
      .with(StaleApp);
    apps.push(app0);
    const staleApp = app0.inject(StaleApp);
    await app0.start();
    expect((await staleApp.ok.fetch()).data).toBe("recovered");

    // 1. Live socket is refused with EADDRINUSE and NOT unlinked
    const livePath = join(dir, "live.sock");
    const app1 = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: livePath },
    }).with(AlephaServer);
    apps.push(app1);
    await app1.start();

    const app2 = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: livePath },
    }).with(AlephaServer);
    apps.push(app2);
    let liveErr: unknown;
    try {
      await app2.start();
    } catch (error) {
      liveErr = error;
    }
    expect((liveErr as { code?: string })?.code).toBe("EADDRINUSE");
    expect(String(liveErr)).toContain("already in use");
    // Original live socket still exists and answers
    expect((await lstat(livePath)).isSocket()).toBe(true);

    // 2. Non-socket regular file is refused without unlinking
    const regularFile = join(dir, "not-a-socket");
    await writeFile(regularFile, "keep me");
    const app3 = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: regularFile },
    }).with(AlephaServer);
    apps.push(app3);
    await expect(app3.start()).rejects.toThrow("not a socket");

    // 3. Overlong sun_path is rejected before binding
    const tooLong = join(dir, `${"a".repeat(120)}.sock`);
    const app4 = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: tooLong },
    }).with(AlephaServer);
    apps.push(app4);
    await expect(app4.start()).rejects.toThrow("sun_path");
  });

  it("supports unix matching, recording, and passThroughUnix in MemoryHttpClient", async () => {
    const dir = await makeTempDir();
    const sockPath = join(dir, "mem.sock");

    class RealApp {
      ping = $action({
        method: "GET",
        path: "/ping",
        schema: { response: z.text() },
        handler: () => "real-unix",
      });
    }

    const real = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: sockPath },
    })
      .with(AlephaServer)
      .with(RealApp);
    apps.push(real);
    await real.start();

    const alepha = Alepha.create().with({
      provide: HttpClient,
      use: MemoryHttpClient,
    });
    const mem = alepha.inject(MemoryHttpClient);

    mem.on("GET", "http://docker/version", () => ({ Version: "27.0" }), {
      unix: "/var/run/docker.sock",
    });
    mem.on("GET", "http://docker/version", () => ({ Version: "tcp" }));

    // Unix route matches only the matching unix socket
    const dockerRes = await mem.fetch("http://docker/version", {
      unix: "/var/run/docker.sock",
    });
    expect(dockerRes.data).toEqual({ Version: "27.0" });

    // TCP route matches TCP call without leaking into Unix
    const tcpRes = await mem.fetch("http://docker/version");
    expect(tcpRes.data).toEqual({ Version: "tcp" });

    expect(
      mem.calls("GET", "http://docker/version", {
        unix: "/var/run/docker.sock",
      }),
    ).toHaveLength(1);
    expect(mem.calls("GET", "http://docker/version")[0]?.unix).toBe(
      "/var/run/docker.sock",
    );

    // Unmatched Unix socket rejects with socket path in message
    await expect(
      mem.fetch("http://docker/version", { unix: "/tmp/other.sock" }),
    ).rejects.toThrow("unix: /tmp/other.sock");

    // passThroughUnix lets unmatched calls reach the real Unix socket server
    mem.passThroughUnix(sockPath);
    const passed = await mem.fetch("http://localhost/api/ping", {
      unix: sockPath,
    });
    expect(passed.data).toBe("real-unix");
  });

  it("keeps timeout armed after response headers arrive for fetchRaw and raw: true body reads", async () => {
    const dir = await makeTempDir();
    const socketPath = join(dir, "stall.sock");

    // Raw TCP/Unix server that writes HTTP 200 headers immediately, then stalls mid-body.
    const sockets = new Set<import("node:net").Socket>();
    const server = createNetServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.once("data", () => {
        socket.write(
          'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n10\r\n{"step":"start"}\r\n',
        );
        // Never sends the terminating 0\r\n\r\n chunk.
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));

    try {
      const http = Alepha.create().inject(HttpClient);

      const rawRes = await http.fetchRaw("http://docker/pull", {
        method: "POST",
        unix: socketPath,
        timeout: 120,
      });
      expect(rawRes.status).toBe(200);
      await expect(rawRes.text()).rejects.toBeInstanceOf(TimeoutError);

      const fetchRes = await http.fetch("http://docker/pull", {
        method: "POST",
        unix: socketPath,
        raw: true,
        timeout: 120,
      });
      expect(fetchRes.status).toBe(200);
      await expect(fetchRes.data.text()).rejects.toBeInstanceOf(TimeoutError);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects cleanly on out-of-range HTTP status codes like 101 instead of throwing uncaught", async () => {
    const dir = await makeTempDir();
    const socketPath = join(dir, "status-101.sock");

    const server = createNetServer((socket) => {
      socket.once("data", () => {
        socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n");
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));

    try {
      const http = Alepha.create().inject(HttpClient);
      await expect(
        http.fetchRaw("http://localhost/upgrade", { unix: socketPath }),
      ).rejects.toBeInstanceOf(RangeError);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
