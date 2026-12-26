import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { Alepha } from "alepha";

import { AppProxy } from "../src/apps/AppProxy.ts";
import { type AppRecord, AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { ReplicaHealth } from "../src/apps/ReplicaHealth.ts";
import { ReplicaPool } from "../src/apps/ReplicaPool.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { TrustedPeers } from "../src/ingress/TrustedPeers.ts";

/**
 * The proxy against plain Bun servers standing in for app containers: what
 * it routes, strips, serves, holds and bridges, with no Docker in the way.
 */
describe("AppProxy", () => {
  const dir = mkdtempSync(join(tmpdir(), "bay-proxy-"));
  let proxy: AppProxy;
  let store: AppStore;
  let supervisor: AppSupervisor;
  let trustedPeers: TrustedPeers;
  let backend: ReturnType<typeof Bun.serve>;
  let base: string;
  const seen: Array<Record<string, string>> = [];

  const release = (
    app: string,
    name: string,
    files: Record<string, string | Buffer>,
  ) => {
    for (const [path, body] of Object.entries(files)) {
      const full = join(dir, "apps", app, "releases", name, "public", path);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, body);
    }
  };
  const get = (host: string, path = "/", init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { host, ...(init.headers as Record<string, string>) },
    });

  const startBackend = (port = 0) =>
    Bun.serve<undefined>({
      port,
      fetch(request, server) {
        if (request.headers.get("upgrade") === "websocket")
          return server.upgrade(request)
            ? undefined
            : new Response("no", { status: 400 });
        const headers: Record<string, string> = {};
        request.headers.forEach((v, k) => {
          headers[k] = v;
        });
        seen.push(headers);
        return new Response(`app ${new URL(request.url).pathname}`);
      },
      websocket: {
        message(ws, message) {
          ws.send(`echo ${String(message)}`);
        },
      },
    });

  beforeAll(async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    store = alepha.inject(AppStore);
    supervisor = alepha.inject(AppSupervisor);
    trustedPeers = alepha.inject(TrustedPeers);
    proxy = alepha.inject(AppProxy);
    backend = startBackend();
    const server: AppRecord = {
      name: "api",
      env: "production",
      domains: ["api.example.app"],
      release: "2026-12-13-120000000",
      port: 3000,
      hostPort: backend.port,
      runtime: "node",
      static: false,
    };
    const site: AppRecord = {
      name: "site",
      env: "production",
      domains: ["site.example.app"],
      release: "r2",
      port: 0,
      runtime: "static",
      static: true,
    };
    await store.upsert(server);
    await store.upsert(site);
    release("api-production", server.release, {
      "robots.txt": "robots",
      _headers: "/robots.txt\n  X-Robots: yes\n",
    });
    release("api-production", "2026-12-12-090000000", {
      "assets/app.a1b2c3d4.js": "old asset",
    });
    release("site-production", "r2", {
      "index.html": "home",
      "200.html": "shell",
      "404.html": "missing",
      "about.html": "about",
      "app.css": "body{}",
      "app.css.gz": gzipSync("body{}"),
    });
    proxy.start(dir, "127.0.0.1", 0);
    base = `http://127.0.0.1:${proxy.port}`;
  });

  afterAll(async () => {
    await proxy.stop();
    await backend.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it("routes by Host, and answers an unknown host and Bay's own paths with 404", async () => {
    const unknown = await get("nobody.example.app");
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("bay-ingress")).toBe("1");
    expect(await unknown.text()).toContain(
      "no app registered for host nobody.example.app",
    );
    expect((await get("api.example.app", "/metrics")).status).toBe(404);
    const ok = await get("api.example.app", "/hello?x=1");
    expect(await ok.text()).toBe("app /hello");
    expect(ok.headers.get("bay-ingress")).toBe("1");
  });

  it("strips the edge headers a client forged and overwrites the request id", async () => {
    seen.length = 0;
    await get("api.example.app", "/h", {
      headers: {
        "cf-connecting-ip": "6.6.6.6",
        "cf-ipcountry": "XX",
        "x-request-id": "mine",
        "x-forwarded-for": "1.1.1.1",
        "x-app": "kept",
      },
    });
    const headers = seen.at(-1)!;
    expect(headers["cf-connecting-ip"]).toBeUndefined();
    expect(headers["cf-ipcountry"]).toBeUndefined();
    expect(headers["x-request-id"]).toMatch(/^[0-9a-f]{32}$/);
    expect(headers["x-forwarded-for"]).toBe("127.0.0.1");
    expect(headers["x-forwarded-host"]).toBe("api.example.app");
    expect(headers["x-forwarded-proto"]).toBe("http");
    expect(headers["x-app"]).toBe("kept");
  });

  it("keeps Cloudflare's headers from a trusted ingress peer, and calls it https", async () => {
    trustedPeers.add("127.0.0.1");
    try {
      seen.length = 0;
      await get("api.example.app", "/t", {
        headers: {
          "cf-connecting-ip": "9.9.9.9",
          "cf-ipcountry": "FR",
          "true-client-ip": "6.6.6.6",
        },
      });
      const headers = seen.at(-1)!;
      expect(headers).toMatchObject({
        "cf-connecting-ip": "9.9.9.9",
        "cf-ipcountry": "FR",
        "x-forwarded-for": "9.9.9.9",
        "x-forwarded-proto": "https",
      });
      expect(headers["true-client-ip"]).toBeUndefined();
    } finally {
      trustedPeers.clear();
    }
  });

  it("serves public files first, from older releases too, with the release's _headers", async () => {
    const robots = await get("api.example.app", "/robots.txt");
    expect(await robots.text()).toBe("robots");
    expect(robots.headers.get("x-robots")).toBe("yes");
    expect(robots.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    const old = await get("api.example.app", "/assets/app.a1b2c3d4.js");
    expect(await old.text()).toBe("old asset");
    expect((await get("api.example.app", "/_headers")).status).toBe(200);
    expect(await (await get("api.example.app", "/_headers")).text()).toBe(
      "app /_headers",
    );
    expect(
      await (await get("api.example.app", "/../../state.json")).text(),
    ).toBe("app /state.json");
  });

  it("serves a static site: clean URLs, the SPA shell, 404.html, and a compressed sidecar", async () => {
    expect(await (await get("site.example.app", "/")).text()).toBe("home");
    expect(await (await get("site.example.app", "/about")).text()).toBe(
      "about",
    );
    expect(await (await get("site.example.app", "/some/route")).text()).toBe(
      "shell",
    );
    const missing = await get("site.example.app", "/nope.png");
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("missing");
    const css = await fetch(`${base}/app.css`, {
      headers: { host: "site.example.app", "accept-encoding": "gzip" },
      decompress: false,
    } as RequestInit);
    expect(css.headers.get("content-encoding")).toBe("gzip");
    expect(css.headers.get("cache-control")).toBe("no-cache");
    const rawCss = await fetch(`${base}/app.css`, {
      headers: { host: "site.example.app", "accept-encoding": "identity" },
      decompress: false,
    } as RequestInit);
    expect(rawCss.headers.get("content-encoding")).toBeNull();
    // RFC 9110: strong ETags of compressed and raw representations must differ (#Q5447).
    expect(css.headers.get("etag")).not.toBe(rawCss.headers.get("etag"));
    const notMod = await fetch(`${base}/app.css`, {
      headers: {
        host: "site.example.app",
        "accept-encoding": "gzip",
        "if-none-match": css.headers.get("etag")!,
      },
      decompress: false,
    } as RequestInit);
    expect(notMod.status).toBe(304);
  });

  it("returns 404 on missing static file and cleans up store listeners on stop (#Q5447)", async () => {
    const internal = proxy as unknown as {
      serveFile: (
        req: Request,
        app: AppRecord,
        urlPath: string,
        file: string,
        status: number,
      ) => Promise<Response>;
    };
    const site = store.get("site/production")!;
    const gone = await internal.serveFile(
      new Request("http://site.example.app/pruned.js"),
      site,
      "/pruned.js",
      join(dir, "does-not-exist.js"),
      200,
    );
    expect(gone.status).toBe(404);

    // Restarting the proxy must not accumulate AppStore onChange listeners.
    const listeners = (store as unknown as { listeners: Set<() => void> })
      .listeners;
    const before = listeners.size;
    await proxy.stop();
    expect(listeners.size).toBe(before - 1);
    proxy.start(dir, "127.0.0.1", 0);
    base = `http://127.0.0.1:${proxy.port}`;
    expect(listeners.size).toBe(before);
  });

  it("holds a request while Bay switches the app, then delivers it", async () => {
    const port = backend.port;
    await backend.stop(true);
    const release = supervisor.hold("api/production");
    const pending = get("api.example.app", "/held", {
      method: "POST",
      body: "form",
    });
    await Bun.sleep(300);
    backend = startBackend(port);
    release();
    const response = await pending;
    expect(await response.text()).toBe("app /held");
    // Not held: a dead upstream fails fast.
    await backend.stop(true);
    const started = Date.now();
    expect((await get("api.example.app", "/down")).status).toBe(502);
    expect(Date.now() - started).toBeLessThan(2000);
    backend = startBackend(port);
  });

  it("bridges a WebSocket both ways, and closes it with 1001 on stop", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/socket`, {
      headers: { host: "api.example.app" },
    } as unknown as string[]);
    const messages: string[] = [];
    const closed = new Promise<number>((resolve) =>
      ws.addEventListener("close", (e) => resolve(e.code)),
    );
    await new Promise((resolve) => ws.addEventListener("open", resolve));
    ws.addEventListener("message", (e) => messages.push(String(e.data)));
    ws.send("ping");
    const deadline = Date.now() + 3000;
    while (!messages.length && Date.now() < deadline) await Bun.sleep(20);
    expect(messages).toEqual(["echo ping"]);
    await proxy.stop();
    expect(await closed).toBe(1001);
    expect(store.get("api/production")?.lastRequestAt).toBeDefined();
    // Started again for afterAll.
    proxy.start(dir, "127.0.0.1", 0);
    base = `http://127.0.0.1:${proxy.port}`;
  });

  it("keeps a path starting with // or /\\ on the app's own replica (#Q6401)", async () => {
    // Raw sockets: `fetch` and `WebSocket` rewrite such a path before sending.
    const received: string[] = [];
    const app = Bun.serve<undefined>({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request, server) {
        const { pathname, search } = new URL(request.url);
        received.push(
          `${request.method} ${pathname}${search} ${await request.text()}`,
        );
        if (server.upgrade(request)) return undefined;
        if (request.method === "HEAD")
          return new Response(null, {
            status: 204,
            headers: { "x-app": "own" },
          });
        const headers = new Headers({ "content-encoding": "gzip" });
        headers.append("set-cookie", "a=1");
        headers.append("set-cookie", "b=2");
        return new Response(gzipSync("own app"), { headers });
      },
      websocket: { message() {} },
    });
    const strangerSaw: string[] = [];
    const stranger = createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        strangerSaw.push(String(chunk));
        socket.end("HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\nstranger");
      });
    });
    await new Promise<void>((resolve) =>
      stranger.listen(0, "127.0.0.1", resolve),
    );
    const other = `127.0.0.1:${(stranger.address() as { port: number }).port}`;
    const send = (method: string, path: string, extra = "", body = "") =>
      new Promise<string>((resolve, reject) => {
        const socket = connect({ host: "127.0.0.1", port: proxy.port! });
        socket.setEncoding("latin1");
        let answer = "";
        socket.setTimeout(5000, () =>
          socket.destroy(new Error(`no answer to ${method} ${path}`)),
        );
        socket.once("error", reject);
        socket.once("close", () => resolve(answer));
        socket.on("data", (chunk) => {
          answer += String(chunk);
          if (answer.startsWith("HTTP/1.1 101")) socket.destroy();
        });
        socket.write(
          `${method} ${path} HTTP/1.1\r\nHost: slashes.example.app\r\nCookie: session=secret\r\n${extra || "Connection: close\r\n"}Content-Length: ${body.length}\r\n\r\n${body}`,
        );
      });
    try {
      await store.upsert({
        name: "slashes",
        env: "production",
        domains: ["slashes.example.app"],
        release: "r1",
        port: 3000,
        hostPort: app.port,
        runtime: "node",
        static: false,
      });
      for (const [method, path, body, expected] of [
        ["GET", "//", "", "//"],
        ["GET", "//login", "", "//login"],
        ["GET", `//${other}/secret?x=1`, "", `//${other}/secret?x=1`],
        // A URL has no backslash in its path: it is read as a slash.
        ["GET", `/\\${other}/back`, "", `//${other}/back`],
        // Never the path Bay keeps to itself, which it checked as `//metrics`.
        ["GET", "//metrics", "", "//metrics"],
        ["POST", `//${other}/write`, "payload", `//${other}/write`],
      ] as const) {
        received.length = 0;
        const answer = await send(method, path, "", body);
        expect(answer).toStartWith("HTTP/1.1 200");
        // Both cookies, and the body as the app compressed it.
        expect(answer.toLowerCase()).toContain("set-cookie: a=1");
        expect(answer.toLowerCase()).toContain("set-cookie: b=2");
        expect(answer).toContain(gzipSync("own app").toString("latin1"));
        expect(received).toEqual([`${method} ${expected} ${body}`]);
      }

      // A dead replica costs a write nothing: its body goes to the next one.
      const gone = Bun.serve({ port: 0, fetch: () => new Response() });
      const dead = gone.port!;
      await gone.stop(true);
      await store.upsert({
        ...store.get("slashes/production")!,
        replicas: [dead, app.port!].map((port, i) => ({
          index: i + 1,
          port,
          container: `slashes-${i + 1}`,
        })),
      });
      for (let i = 0; i < 2; i++) {
        received.length = 0;
        expect(await send("POST", "//write", "", "payload")).toStartWith(
          "HTTP/1.1 200",
        );
        expect(received).toEqual(["POST //write payload"]);
      }

      const head = await send("HEAD", "//login");
      expect(head).toStartWith("HTTP/1.1 204");
      expect(head.toLowerCase()).toContain("x-app: own");

      const upgrade = `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.from("0123456789abcdef").toString("base64")}\r\nSec-WebSocket-Version: 13\r\n`;
      for (const path of [`//${other}/socket`, `/\\${other}/socket`]) {
        received.length = 0;
        expect(await send("GET", path, upgrade)).toStartWith("HTTP/1.1 101");
        const deadline = Date.now() + 3000;
        while (!received.length && Date.now() < deadline) await Bun.sleep(20);
        expect(received).toEqual([`GET //${other}/socket `]);
      }
      expect(strangerSaw).toEqual([]);
    } finally {
      stranger.close();
      await app.stop(true);
    }
  });

  it("sanitizes abnormal (1006) and no-status (1005) WebSocket closes in both directions without crashing (#Q5636)", async () => {
    const upstreamCloses: Array<{ code: number; reason: string }> = [];
    let upstreamOpened: (() => void) | undefined;
    const wsBackend = Bun.serve<undefined>({
      port: 0,
      fetch(request, server) {
        if (request.headers.get("upgrade") === "websocket")
          return server.upgrade(request)
            ? undefined
            : new Response("no", { status: 400 });
        return new Response("ok");
      },
      websocket: {
        open() {
          upstreamOpened?.();
        },
        message(ws, message) {
          ws.send(String(message));
        },
        close(_ws, code, reason) {
          upstreamCloses.push({ code, reason });
        },
      },
    });
    const rawUpstream = createServer((socket) => {
      let buf = "";
      let upgraded = false;
      socket.on("data", (chunk) => {
        if (upgraded) return;
        buf += chunk.toString("utf8");
        if (!buf.includes("\r\n\r\n")) return;
        upgraded = true;
        const reqLine = buf.split("\r\n")[0] ?? "";
        const keyMatch = buf.match(/sec-websocket-key:\s*([^\r\n]+)/i);
        const key = keyMatch?.[1]?.trim() ?? "";
        const accept = createHash("sha1")
          .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest("base64");
        socket.write(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
        if (reqLine.includes("/empty-close")) {
          // Send a close frame with empty payload (code 1005 on the receiving end).
          setTimeout(() => {
            socket.write(Buffer.from([0x88, 0x00]));
            socket.end();
          }, 30);
        } else {
          // Abrupt TCP drop without a close frame (code 1006 on the receiving end).
          setTimeout(() => socket.destroy(), 30);
        }
      });
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => rawUpstream.once("listening", resolve));
    const rawPort = (rawUpstream.address() as { port: number }).port;

    try {
      await store.upsert({
        name: "ws-close",
        env: "production",
        domains: ["ws-close.example.app"],
        release: "r1",
        port: 3000,
        hostPort: wsBackend.port,
        runtime: "node",
        static: false,
      });
      await store.upsert({
        name: "ws-raw",
        env: "production",
        domains: ["ws-raw.example.app"],
        release: "r1",
        port: 3000,
        hostPort: rawPort,
        runtime: "node",
        static: false,
      });

      // 1. Client -> upstream abnormal disconnect (1006) via raw TCP drop.
      const opened1006 = new Promise<void>((resolve) => {
        upstreamOpened = resolve;
      });
      const rawClient = connect({ host: "127.0.0.1", port: proxy.port! });
      await new Promise<void>((resolve, reject) => {
        rawClient.once("error", reject);
        rawClient.once("connect", () => {
          const key = Buffer.from("0123456789abcdef").toString("base64");
          rawClient.write(
            `GET /socket HTTP/1.1\r\nHost: ws-close.example.app\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
          );
        });
        rawClient.once("data", () => resolve());
      });
      await opened1006;
      rawClient.destroy();
      const deadline1 = Date.now() + 3000;
      while (!upstreamCloses.length && Date.now() < deadline1)
        await Bun.sleep(20);
      expect(upstreamCloses[0]?.code).toBe(1000);

      // 2. Client -> upstream no-status close (1005) via ws.close().
      const opened1005 = new Promise<void>((resolve) => {
        upstreamOpened = resolve;
      });
      const wsClient = new WebSocket(`ws://127.0.0.1:${proxy.port}/socket`, {
        headers: { host: "ws-close.example.app" },
      } as unknown as string[]);
      await Promise.all([
        opened1005,
        new Promise((resolve) => wsClient.addEventListener("open", resolve)),
      ]);
      wsClient.close();
      const deadline2 = Date.now() + 3000;
      while (upstreamCloses.length < 2 && Date.now() < deadline2)
        await Bun.sleep(20);
      expect(upstreamCloses[1]?.code).toBe(1000);

      // 3. Upstream -> client abnormal disconnect (1006) maps to 1011.
      const wsUp1006 = new WebSocket(`ws://127.0.0.1:${proxy.port}/drop`, {
        headers: { host: "ws-raw.example.app" },
      } as unknown as string[]);
      const codeUp1006 = await new Promise<number>((resolve) =>
        wsUp1006.addEventListener("close", (e) => resolve(e.code)),
      );
      expect(codeUp1006).toBe(1011);

      // 4. Upstream -> client no-status close (1005) maps to 1011.
      const wsUp1005 = new WebSocket(
        `ws://127.0.0.1:${proxy.port}/empty-close`,
        {
          headers: { host: "ws-raw.example.app" },
        } as unknown as string[],
      );
      const codeUp1005 = await new Promise<number>((resolve) =>
        wsUp1005.addEventListener("close", (e) => resolve(e.code)),
      );
      expect(codeUp1005).toBe(1011);

      // Proxy remains healthy after all abnormal/reserved close events.
      const healthCheck = await get("api.example.app", "/still-alive");
      expect(healthCheck.status).toBe(200);
    } finally {
      await wsBackend.stop(true);
      rawUpstream.close();
    }
  });
});

describe("AppProxy replica pool", () => {
  const dir = mkdtempSync(join(tmpdir(), "bay-pool-"));
  let proxy: AppProxy;
  let store: AppStore;
  let base: string;
  const backends: Array<ReturnType<typeof Bun.serve>> = [];
  const hits: Array<Array<{ method: string; path: string }>> = [[], [], []];

  /** A replica answering its index; `/slow` waits until released. */
  const gates: Array<() => void> = [];
  const replica = (i: number, port = 0) =>
    Bun.serve<{ i: number }>({
      port,
      async fetch(request, server) {
        if (request.headers.get("upgrade") === "websocket")
          return server.upgrade(request, { data: { i } })
            ? undefined
            : new Response("no", { status: 400 });
        const path = new URL(request.url).pathname;
        if (path !== "/health") hits[i]!.push({ method: request.method, path });
        if (path === "/slow")
          await new Promise<void>((resolve) => gates.push(resolve));
        return new Response(String(i + 1));
      },
      websocket: {
        open(ws) {
          ws.send(`replica ${ws.data.i + 1}`);
        },
        message() {},
      },
    });
  const app = (
    name: string,
    ports: number[],
    domain = `${name}.example.app`,
  ): AppRecord => ({
    name,
    env: "production",
    domains: [domain],
    release: "r1",
    port: 3000,
    runtime: "node",
    static: false,
    replicas: ports.map((port, i) => ({
      index: i + 1,
      port,
      container: `bay-${name}-production-blue-${i + 1}`,
    })),
    replicaCount: ports.length,
  });
  const get = (host: string, path = "/", init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { host, ...(init.headers as Record<string, string>) },
    });

  let replicaHealth: ReplicaHealth;

  beforeAll(async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    store = alepha.inject(AppStore);
    replicaHealth = alepha.inject(ReplicaHealth);
    proxy = alepha.inject(AppProxy);
    for (const i of [0, 1, 2]) backends.push(replica(i));
    await store.upsert(
      app(
        "pool",
        backends.map((b) => b.port!),
      ),
    );
    proxy.start(dir, "127.0.0.1", 0);
    base = `http://127.0.0.1:${proxy.port}`;
  });

  afterAll(async () => {
    await proxy.stop();
    for (const b of backends) await b.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it("spreads requests evenly across the replicas", async () => {
    const counts = [0, 0, 0];
    for (let n = 0; n < 300; n++) {
      const text = await (await get("pool.example.app", "/d")).text();
      counts[Number(text) - 1]!++;
    }
    for (const c of counts) expect(Math.abs(c - 100)).toBeLessThanOrEqual(10);
  });

  it("sends the next request to the replica with the fewest in flight", async () => {
    const slow = get("pool.example.app", "/slow");
    const deadline = Date.now() + 2000;
    while (!gates.length && Date.now() < deadline) await Bun.sleep(10);
    const busy = hits.findIndex((h) => h.at(-1)?.path === "/slow");
    const seen = new Set<string>();
    for (let n = 0; n < 6; n++)
      seen.add(await (await get("pool.example.app", "/q")).text());
    expect(seen.has(String(busy + 1))).toBe(false);
    gates.shift()!();
    expect((await slow).status).toBe(200);
  });

  it("fails no GET while one replica of three dies under load, and re-admits it", async () => {
    let stop = false;
    const failures: number[] = [];
    let served = 0;
    const worker = async () => {
      while (!stop) {
        const response = await get("pool.example.app", "/load");
        if (response.status !== 200) failures.push(response.status);
        else served++;
        await response.text();
      }
    };
    const workers = [worker(), worker(), worker(), worker()];
    await Bun.sleep(200);
    const port = backends[1]!.port!;
    await backends[1]!.stop(true);
    await Bun.sleep(500);
    expect(replicaHealth.isEjected(port)).toBe(true);
    backends[1] = replica(1, port);
    const deadline = Date.now() + 5000;
    while (replicaHealth.isEjected(port) && Date.now() < deadline)
      await Bun.sleep(50);
    expect(replicaHealth.isEjected(port)).toBe(false);
    hits[1]!.length = 0;
    await Bun.sleep(300);
    stop = true;
    await Promise.all(workers);
    expect(failures).toEqual([]);
    expect(served).toBeGreaterThan(50);
    expect(hits[1]!.length).toBeGreaterThan(0);
  });

  it("spreads WebSocket connections across the replicas, one at a time", async () => {
    const landed: string[] = [];
    const sockets: WebSocket[] = [];
    for (let n = 0; n < 3; n++) {
      const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/ws`, {
        headers: { host: "pool.example.app" },
      } as unknown as string[]);
      sockets.push(ws);
      landed.push(
        await new Promise<string>((resolve) =>
          ws.addEventListener("message", (e) => resolve(String(e.data)), {
            once: true,
          }),
        ),
      );
    }
    expect(new Set(landed).size).toBe(3);
    // A drain closes the sockets on the ports leaving the pool with 1001.
    const closed = new Promise<number>((resolve) =>
      sockets[0]!.addEventListener("close", (e) => resolve(e.code)),
    );
    const leaving = store
      .get("pool/production")!
      .replicas!.find((r) => `replica ${r.index}` === landed[0])!;
    await proxy.drain([leaving.port], 1000);
    expect(await closed).toBe(1001);
    for (const ws of sockets) ws.close();
  });

  it("retries a reset GET once elsewhere, never a reset POST, and any method after a dial failure", async () => {
    const connections = [0, 0];
    const resetters = [0, 1].map((i) =>
      createServer((socket) => {
        connections[i]!++;
        socket.once("data", () => socket.destroy());
      }).listen(0, "127.0.0.1"),
    );
    await Promise.all(
      resetters.map((r) => new Promise((ok) => r.once("listening", ok))),
    );
    const ports = resetters.map((r) => (r.address() as { port: number }).port);
    try {
      await store.upsert(app("resets", ports));
      // A POST that reached an app is never sent again: one connection, a 502.
      const post = await get("resets.example.app", "/w", {
        method: "POST",
        body: "pay",
      });
      expect(post.status).toBe(502);
      expect(connections[0]! + connections[1]!).toBe(1);
      // A GET is tried once more, on the other replica, and no further.
      replicaHealth.clear();
      connections[0] = connections[1] = 0;
      const read = await get("resets.example.app", "/r");
      expect(read.status).toBe(502);
      expect(connections).toEqual([1, 1]);

      // Nothing listening: a POST goes to the next replica, which answers.
      const closed = createServer().listen(0, "127.0.0.1");
      await new Promise((ok) => closed.once("listening", ok));
      const dead = (closed.address() as { port: number }).port;
      closed.close();
      hits[0]!.length = 0;
      await store.upsert(app("dial", [dead, backends[0]!.port!]));
      for (let n = 0; n < 2; n++) {
        const response = await get("dial.example.app", "/form", {
          method: "POST",
          body: "x",
        });
        expect(response.status).toBe(200);
      }
      expect(hits[0]!.filter((h) => h.method === "POST")).toHaveLength(2);
    } finally {
      for (const r of resetters) r.close();
    }
  });
});

describe("ReplicaPool", () => {
  it("picks the least busy, ties in turn, and counts a release once", () => {
    const pool = new ReplicaPool();
    const members = [
      { index: 1, port: 1 },
      { index: 2, port: 2 },
    ];
    const release = pool.acquire(1);
    expect(pool.pick("a", members)?.port).toBe(2);
    expect(pool.pick("a", members)?.port).toBe(2);
    release();
    release();
    expect(pool.busy(1)).toBe(0);
    const picks = [0, 1, 2, 3].map((_) => pool.pick("a", members)!.port);
    expect(new Set(picks)).toEqual(new Set([1, 2]));
    expect(ReplicaPool.isDialFailure("ECONNREFUSED")).toBe(true);
    expect(ReplicaPool.isDialFailure("ECONNRESET")).toBe(false);
  });
});

describe("proxy helpers", () => {
  it("cleans paths, spots edge headers and hashed assets", () => {
    expect(AppProxy.cleanPath("/a/../../b/")).toBe("/b");
    expect(AppProxy.cleanPath("/%2e%2e/x")).toBe("/x");
    expect(AppProxy.isEdgeHeader("CF-IPCountry")).toBe(true);
    expect(AppProxy.isEdgeHeader("cloudfront-viewer-country")).toBe(true);
    expect(AppProxy.isEdgeHeader("x-forwarded-for")).toBe(false);
    expect(AppProxy.hashedCacheControl("/x/app.a1b2c3d4.js")).toContain(
      "immutable",
    );
    expect(AppProxy.hashedCacheControl("/x/app.js")).toBe("no-cache");
  });

  it("sanitizes WebSocket close codes and truncates oversized reasons to 123 UTF-8 bytes (#Q5636)", () => {
    // Reserved and out-of-range codes fall back to the caller's default (1000 or 1011).
    for (const bad of [0, 999, 1004, 1005, 1006, 1015, 1016, 2999, 5000, NaN]) {
      expect(AppProxy.sanitizeClose(bad, "gone", 1000)).toEqual({
        code: 1000,
        reason: "gone",
      });
      expect(AppProxy.sanitizeClose(bad, "gone", 1011)).toEqual({
        code: 1011,
        reason: "gone",
      });
    }

    // Valid sendable codes are preserved in both directions.
    for (const good of [1000, 1001, 1003, 1007, 1011, 1014, 3000, 4000, 4999]) {
      expect(AppProxy.sanitizeClose(good, "ok", 1000)).toEqual({
        code: good,
        reason: "ok",
      });
      expect(AppProxy.sanitizeClose(good, "ok", 1011)).toEqual({
        code: good,
        reason: "ok",
      });
    }

    // ASCII reason > 123 bytes is truncated to exactly 123 bytes.
    const longAscii = "a".repeat(200);
    const asciiResult = AppProxy.sanitizeClose(1000, longAscii, 1000);
    expect(Buffer.byteLength(asciiResult.reason, "utf8")).toBe(123);
    expect(asciiResult.reason).toBe("a".repeat(123));

    // Multi-byte UTF-8 reason is truncated at a code-point boundary (<= 123 bytes).
    const longEmoji = "🔥".repeat(40); // 160 bytes (4 bytes each)
    const emojiResult = AppProxy.sanitizeClose(1006, longEmoji, 1011);
    expect(emojiResult.code).toBe(1011);
    expect(Buffer.byteLength(emojiResult.reason, "utf8")).toBe(120);
    expect(emojiResult.reason).toBe("🔥".repeat(30));

    // Undefined reason becomes empty string.
    expect(AppProxy.sanitizeClose(1006, undefined, 1000)).toEqual({
      code: 1000,
      reason: "",
    });
  });
});
