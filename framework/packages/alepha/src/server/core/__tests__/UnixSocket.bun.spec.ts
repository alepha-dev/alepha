import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha, TimeoutError, z } from "alepha";
import {
  $action,
  $route,
  AlephaServer,
  HttpClient,
  ServerProvider,
} from "alepha/server";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "alepha-bun-unix-"));
  tempDirs.push(dir);
  return dir;
}

describe("Unix domain sockets (Bun)", () => {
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

  it("listens on SERVER_UNIX with BunHttpServerProvider, handles $action/raw/NDJSON, and awaits unlink on stop", async () => {
    const dir = await makeTempDir();
    const socketPath = join(dir, "bun.sock");

    class App {
      ping = $action({
        method: "GET",
        path: "/ping",
        schema: { response: z.object({ ok: z.boolean() }) },
        handler: () => ({ ok: true }),
      });

      pull = $route({
        method: "POST",
        path: "/pull",
        handler: ({ reply }) => {
          reply.setHeader("content-type", "application/json");
          return '{"status":"a"}\n{"status":"b"}\n';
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
    const http = alepha.inject(HttpClient);

    await alepha.start();

    expect(server.unix).toBe(socketPath);
    expect(server.hostname).toBe(`unix://${socketPath}`);

    const stat = await lstat(socketPath);
    expect(stat.isSocket()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o660);

    // $action.fetch() routes over the Unix socket
    const ping = await app.ping.fetch();
    expect(ping.data).toEqual({ ok: true });

    // raw: true handles NDJSON sent as application/json over Bun Unix fetch
    const pull = await http.fetch("http://docker/pull", {
      method: "POST",
      unix: socketPath,
      raw: true,
    });
    const parsed = (await pull.data.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(parsed).toEqual([{ status: "a" }, { status: "b" }]);

    // fetchRaw works directly over Bun Unix fetch
    const rawRes = await http.fetchRaw("http://localhost/api/ping", {
      unix: socketPath,
    });
    expect(rawRes.status).toBe(200);
    expect(await rawRes.json()).toEqual({ ok: true });

    // stop() awaits close() and unlinks the Unix socket before returning
    await alepha.stop();
    apps.pop();

    let missingErr: unknown;
    try {
      await lstat(socketPath);
    } catch (error) {
      missingErr = error;
    }
    expect((missingErr as NodeJS.ErrnoException)?.code).toBe("ENOENT");
  });

  it("recovers a stale socket (ECONNREFUSED) and refuses a live socket with EADDRINUSE without unlinking it", async () => {
    const dir = await makeTempDir();
    const stalePath = join(dir, "stale.sock");

    spawnSync(
      process.execPath,
      [
        "-e",
        `const net = require("node:net"); net.createServer().listen(process.argv[1], () => process.kill(process.pid, "SIGKILL"));`,
        stalePath,
      ],
      { stdio: "ignore" },
    );
    expect((await lstat(stalePath)).isSocket()).toBe(true);

    const recovered = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: stalePath },
    }).with(AlephaServer);
    apps.push(recovered);
    await recovered.start();
    expect((await lstat(stalePath)).isSocket()).toBe(true);

    const socketPath = join(dir, "live.sock");

    const app1 = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: socketPath },
    }).with(AlephaServer);
    apps.push(app1);
    await app1.start();

    const app2 = Alepha.create({
      env: { NODE_ENV: "test", SERVER_UNIX: socketPath },
    }).with(AlephaServer);
    apps.push(app2);

    let caught: unknown;
    try {
      await app2.start();
    } catch (error) {
      caught = error;
    }
    expect((caught as { code?: string })?.code).toBe("EADDRINUSE");
    expect((await lstat(socketPath)).isSocket()).toBe(true);
  });

  it("keeps timeout armed after response headers arrive for fetchRaw and raw: true body reads", async () => {
    const dir = await makeTempDir();
    const socketPath = join(dir, "stall.sock");

    const sockets = new Set<import("node:net").Socket>();
    const server = createNetServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.once("data", () => {
        socket.write(
          'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n10\r\n{"step":"start"}\r\n',
        );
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
      let rawErr: unknown;
      try {
        await rawRes.text();
      } catch (error) {
        rawErr = error;
      }
      expect(rawErr).toBeInstanceOf(TimeoutError);

      const fetchRes = await http.fetch("http://docker/pull", {
        method: "POST",
        unix: socketPath,
        raw: true,
        timeout: 120,
      });
      expect(fetchRes.status).toBe(200);
      let fetchErr: unknown;
      try {
        await fetchRes.data.text();
      } catch (error) {
        fetchErr = error;
      }
      expect(fetchErr).toBeInstanceOf(TimeoutError);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
