import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { Alepha } from "alepha";

import {
  AppProxy,
  cleanPath,
  hashedCacheControl,
  isEdgeHeader,
} from "../src/apps/AppProxy.ts";
import { type AppRecord, AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { StateStore } from "../src/config/StateStore.ts";

/**
 * The proxy against plain Bun servers standing in for app containers: what
 * it routes, strips, serves, holds and bridges, with no Docker in the way.
 */
describe("AppProxy", () => {
  const dir = mkdtempSync(join(tmpdir(), "bay-proxy-"));
  let proxy: AppProxy;
  let store: AppStore;
  let supervisor: AppSupervisor;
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
    proxy.trustedPeers.add("127.0.0.1");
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
      proxy.trustedPeers.clear();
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
  });
});

describe("proxy helpers", () => {
  it("cleans paths, spots edge headers and hashed assets", () => {
    expect(cleanPath("/a/../../b/")).toBe("/b");
    expect(cleanPath("/%2e%2e/x")).toBe("/x");
    expect(isEdgeHeader("CF-IPCountry")).toBe(true);
    expect(isEdgeHeader("cloudfront-viewer-country")).toBe(true);
    expect(isEdgeHeader("x-forwarded-for")).toBe(false);
    expect(hashedCacheControl("/x/app.a1b2c3d4.js")).toContain("immutable");
    expect(hashedCacheControl("/x/app.js")).toBe("no-cache");
  });
});
