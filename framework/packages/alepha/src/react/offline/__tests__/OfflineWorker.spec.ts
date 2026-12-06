import { describe, it } from "vitest";

import {
  OfflineWorker,
  type OfflineWorkerConfig,
} from "../services/OfflineWorker.ts";

const ORIGIN = "https://app.example";

/**
 * A fake worker global scope: `caches`, `fetch`, `clients`, the registration
 * and the event bus, so each rule is driven by dispatching the event the
 * browser would.
 */
const createScope = (
  routes: Record<string, () => Response | Promise<Response>> = {},
) => {
  const listeners: Record<string, Array<(event: any) => void>> = {};
  const stores = new Map<string, Map<string, Response>>();
  const fetched: string[] = [];
  let online = true;
  const state = {
    skipped: false,
    claimed: false,
    preload: false,
    unregistered: false,
    navigated: [] as string[],
    imported: [] as string[],
  };

  const keyOf = (input: Request | string) =>
    new URL(typeof input === "string" ? input : input.url, ORIGIN).href;

  const cacheOf = (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    return {
      match: async (input: Request | string) =>
        store.get(keyOf(input))?.clone(),
      put: async (input: Request | string, response: Response) => {
        store.set(keyOf(input), response);
      },
      keys: async () => [...store.keys()].map((key) => new Request(key)),
      delete: async (input: Request | string) => store.delete(keyOf(input)),
    };
  };

  const self = {
    location: { origin: ORIGIN },
    importScripts: (...urls: string[]) => state.imported.push(...urls),
    addEventListener: (type: string, fn: (event: any) => void) => {
      listeners[type] ??= [];
      listeners[type].push(fn);
    },
    skipWaiting: async () => {
      state.skipped = true;
    },
    registration: {
      navigationPreload: {
        enable: async () => {
          state.preload = true;
        },
      },
      unregister: async () => {
        state.unregistered = true;
        return true;
      },
    },
    clients: {
      claim: async () => {
        state.claimed = true;
      },
      matchAll: async () => [
        {
          url: `${ORIGIN}/page`,
          navigate: (url: string) => state.navigated.push(url),
        },
      ],
    },
    caches: {
      open: async (name: string) => cacheOf(name),
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
    },
    fetch: async (input: Request | string) => {
      const url = keyOf(input);
      fetched.push(url);
      if (!online) {
        throw new TypeError("Failed to fetch");
      }
      const route = routes[new URL(url).pathname];
      return route ? route() : new Response("not found", { status: 404 });
    },
  };

  const dispatch = async (type: string, event: object) => {
    const pending: Promise<unknown>[] = [];
    let responded: Promise<Response> | undefined;
    const full = {
      ...event,
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      respondWith: (promise: Promise<Response>) => {
        responded = promise;
      },
    };
    for (const fn of listeners[type] ?? []) {
      fn(full);
    }
    await Promise.all(pending);
    return responded;
  };

  return {
    self,
    state,
    stores,
    fetched,
    goOffline: () => {
      online = false;
    },
    keyOf,
    install: () => dispatch("install", {}),
    activate: () => dispatch("activate", {}),
    message: (data: unknown) => dispatch("message", { data }),
    fetch: (
      path: string,
      init: RequestInit & { mode?: string; preload?: Response } = {},
    ) => {
      const request = new Request(new URL(path, ORIGIN), {
        method: init.method,
        cache: init.cache,
      });
      // `mode: "navigate"` cannot be set through the Request constructor.
      const view = init.mode
        ? new Proxy(request, {
            get: (target, key) =>
              key === "mode" ? init.mode : Reflect.get(target, key, target),
          })
        : request;
      return dispatch("fetch", {
        request: view,
        preloadResponse: Promise.resolve(init.preload),
      });
    },
  };
};

const config = (
  overrides: Partial<OfflineWorkerConfig> = {},
): OfflineWorkerConfig => ({
  buildId: "2026-12-06-abc1234",
  base: "/",
  apiPrefix: "/api",
  script: "/sw.js",
  shell: "/sw-shell",
  install: ["/sw-shell", "/config.js", "/entry.abc.js", "/asset.abc.css"],
  importScripts: [],
  hashedPrefixes: ["entry.", "chunk.", "asset."],
  ...overrides,
});

const CACHE = "alepha-offline:/:2026-12-06-abc1234";

const shellRoutes = () => ({
  "/sw-shell": () =>
    new Response("<html data-alepha-offline-shell></html>", {
      headers: {
        "content-type": "text/html",
        "content-security-policy": "default-src 'self'",
        "content-length": "999",
        "content-encoding": "br",
      },
    }),
  "/config.js": () => new Response("window.__env={}"),
  "/entry.abc.js": () => new Response("entry"),
  "/asset.abc.css": () => new Response("css"),
});

const start = (
  routes: Record<string, () => Response | Promise<Response>> = {},
  cfg: OfflineWorkerConfig = config(),
) => {
  const scope = createScope({ ...shellRoutes(), ...routes });
  OfflineWorker.run(scope.self, cfg);
  return scope;
};

describe("OfflineWorker", () => {
  describe("install", () => {
    it("stores every URL of the install list in the build's cache, then skips waiting", async ({
      expect,
    }) => {
      const scope = start();

      await scope.install();

      const store = scope.stores.get(CACHE);
      expect([...(store?.keys() ?? [])].sort()).toEqual(
        [
          `${ORIGIN}/asset.abc.css`,
          `${ORIGIN}/config.js`,
          `${ORIGIN}/entry.abc.js`,
          `${ORIGIN}/sw-shell`,
        ].sort(),
      );
      expect(scope.state.skipped).toBe(true);
    });

    it("fails the install when one URL fails, and does not skip waiting", async ({
      expect,
    }) => {
      const scope = start({
        "/entry.abc.js": () => new Response("gone", { status: 404 }),
      });

      await expect(scope.install()).rejects.toThrow("install failed");
      expect(scope.state.skipped).toBe(false);
    });

    it("stores the shell as a fresh response: never redirected, CSP kept, length and encoding dropped", async ({
      expect,
    }) => {
      const scope = start({
        "/sw-shell": () => {
          const response = new Response("<html></html>", {
            headers: {
              "content-security-policy": "default-src 'self'",
              "content-length": "13",
              "content-encoding": "gzip",
            },
          });
          Object.defineProperty(response, "redirected", { value: true });
          return response;
        },
      });

      await scope.install();

      const shell = scope.stores.get(CACHE)?.get(`${ORIGIN}/sw-shell`);
      expect(shell?.redirected).toBe(false);
      expect(shell?.headers.get("content-security-policy")).toBe(
        "default-src 'self'",
      );
      expect(shell?.headers.has("content-length")).toBe(false);
      expect(shell?.headers.has("content-encoding")).toBe(false);
      expect(await shell?.text()).toBe("<html></html>");
    });

    it("loads importScripts at the top of the worker", ({ expect }) => {
      const scope = start(
        {},
        config({ importScripts: ["/sync.js", "/push.js"] }),
      );

      expect(scope.state.imported).toEqual(["/sync.js", "/push.js"]);
    });
  });

  describe("activate", () => {
    it("deletes the scope's other caches, keeps other scopes, claims clients and turns preload on", async ({
      expect,
    }) => {
      const scope = start();
      await scope.self.caches.open("alepha-offline:/:2026-11-01-old");
      await scope.self.caches.open("alepha-offline:/admin/:2026-11-01-old");
      await scope.self.caches.open("someone-else");
      await scope.install();

      await scope.activate();

      expect([...scope.stores.keys()].sort()).toEqual(
        [CACHE, "alepha-offline:/admin/:2026-11-01-old", "someone-else"].sort(),
      );
      expect(scope.state.claimed).toBe(true);
      expect(scope.state.preload).toBe(true);
    });

    it("a new build id's activate deletes the previous build's cache", async ({
      expect,
    }) => {
      const previous = start();
      await previous.install();

      // The same origin's caches, under the next build's worker.
      const next = createScope(shellRoutes());
      for (const [name, store] of previous.stores) {
        next.stores.set(name, store);
      }
      OfflineWorker.run(next.self, config({ buildId: "2026-12-07-def5678" }));
      await next.install();
      await next.activate();

      expect([...next.stores.keys()]).toEqual([
        "alepha-offline:/:2026-12-07-def5678",
      ]);
    });
  });

  describe("not intercepted", () => {
    const cases: Array<[string, string, RequestInit & { mode?: string }]> = [
      ["a POST", "/form", { method: "POST" }],
      ["another origin", "https://cdn.example/entry.abc.js", {}],
      ["outside the scope", "/other/page", {}],
      ["the API prefix", "/api/users", {}],
      ["the API prefix itself", "/api", {}],
      ["a first segment starting with _", "/_auth/userinfo", {}],
      ["/_version", "/_version", {}],
      ["/oauth/", "/oauth/callback", {}],
      ["/.well-known/", "/.well-known/openid-configuration", {}],
      ["/health", "/health", {}],
      ["the worker itself", "/sw.js", {}],
      ["cache: no-store", "/robots.txt", { cache: "no-store" }],
    ];

    for (const [name, path, init] of cases) {
      it(`leaves ${name} to the network`, async ({ expect }) => {
        const scope = start(
          {},
          name === "outside the scope" ? config({ base: "/app/" }) : config(),
        );

        expect(await scope.fetch(path, init)).toBeUndefined();
      });
    }

    it("leaves a server route under the base to the network too", async ({
      expect,
    }) => {
      const scope = start({}, config({ base: "/app/" }));

      expect(await scope.fetch("/app/_lore/x")).toBeUndefined();
      expect(await scope.fetch("/app/health")).toBeUndefined();
    });

    it("answers a navigation it leaves alone with its preload, never a second request", async ({
      expect,
    }) => {
      const scope = start({ "/oauth/callback": () => new Response("again") });

      const response = await scope.fetch("/oauth/callback?code=once", {
        mode: "navigate",
        preload: new Response("preloaded"),
      });

      expect(await response?.text()).toBe("preloaded");
      expect(scope.fetched).toEqual([]);
      expect(scope.stores.get(CACHE)).toBeUndefined();
    });

    it("sends a navigation it leaves alone to the network when nothing was preloaded", async ({
      expect,
    }) => {
      const scope = start({ "/oauth/login": () => new Response("login") });

      const response = await scope.fetch("/oauth/login", { mode: "navigate" });

      expect(await response?.text()).toBe("login");
      expect(scope.stores.get(CACHE)).toBeUndefined();
    });

    it("answers an install URL outside the base: config.js sits at the root", async ({
      expect,
    }) => {
      const cfg = config({
        base: "/app/",
        script: "/app/sw.js",
        shell: "/app/sw-shell",
        install: ["/app/sw-shell", "/config.js"],
      });
      const scope = start(
        { "/app/sw-shell": () => new Response("shell") },
        cfg,
      );
      await scope.install();
      scope.goOffline();

      const response = await scope.fetch("/config.js");

      expect(await response?.text()).toBe("window.__env={}");
      expect(await scope.fetch("/other.js")).toBeUndefined();
    });
  });

  describe("navigations", () => {
    it("answers from the network, and never stores the page", async ({
      expect,
    }) => {
      const scope = start({ "/about": () => new Response("about page") });
      await scope.install();

      const response = await scope.fetch("/about", { mode: "navigate" });

      expect(await response?.text()).toBe("about page");
      expect(scope.stores.get(CACHE)?.has(`${ORIGIN}/about`)).toBe(false);
    });

    it("takes the preload response first", async ({ expect }) => {
      const scope = start({ "/about": () => new Response("fetched") });

      const response = await scope.fetch("/about", {
        mode: "navigate",
        preload: new Response("preloaded"),
      });

      expect(await response?.text()).toBe("preloaded");
      expect(scope.fetched).not.toContain(`${ORIGIN}/about`);
    });

    it("answers the cached shell on a network failure", async ({ expect }) => {
      const scope = start();
      await scope.install();
      scope.goOffline();

      const response = await scope.fetch("/about", { mode: "navigate" });

      expect(await response?.text()).toContain("data-alepha-offline-shell");
    });

    it("passes a server error through: only a network failure answers the shell", async ({
      expect,
    }) => {
      const scope = start({
        "/about": () => new Response("boom", { status: 500 }),
      });
      await scope.install();

      const response = await scope.fetch("/about", { mode: "navigate" });

      expect(response?.status).toBe(500);
    });

    it("fails like the network when offline with no shell installed", async ({
      expect,
    }) => {
      const scope = start();
      scope.goOffline();

      await expect(scope.fetch("/about", { mode: "navigate" })).rejects.toThrow(
        "Failed to fetch",
      );
    });
  });

  describe("hashed files", () => {
    it("answers from the cache first", async ({ expect }) => {
      const scope = start();
      await scope.install();
      scope.goOffline();

      const response = await scope.fetch("/entry.abc.js");

      expect(await response?.text()).toBe("entry");
    });

    it("stores a miss on a 200", async ({ expect }) => {
      const scope = start({ "/chunk.def.js": () => new Response("chunk") });

      await scope.fetch("/chunk.def.js");

      expect(scope.stores.get(CACHE)?.has(`${ORIGIN}/chunk.def.js`)).toBe(true);
    });

    it("does not store a miss answered with another status", async ({
      expect,
    }) => {
      const scope = start({
        "/chunk.def.js": () => new Response("part", { status: 206 }),
      });

      await scope.fetch("/chunk.def.js");

      expect(scope.stores.get(CACHE)?.has(`${ORIGIN}/chunk.def.js`)).toBe(
        false,
      );
    });
  });

  describe("other GETs", () => {
    it("answers from the network and stores a 200", async ({ expect }) => {
      const scope = start({ "/logo.png": () => new Response("v2") });

      const response = await scope.fetch("/logo.png");

      expect(await response?.text()).toBe("v2");
      expect(scope.stores.get(CACHE)?.has(`${ORIGIN}/logo.png`)).toBe(true);
    });

    it("answers the stored copy offline", async ({ expect }) => {
      const scope = start({ "/logo.png": () => new Response("v1") });
      await scope.fetch("/logo.png");
      scope.goOffline();

      const response = await scope.fetch("/logo.png");

      expect(await response?.text()).toBe("v1");
    });

    for (const [name, headers] of [
      ["no-store", { "cache-control": "no-store" }],
      ["private", { "cache-control": "max-age=60, private" }],
      ["Set-Cookie", { "set-cookie": "a=b" }],
      ["Vary: Cookie", { vary: "Accept-Encoding, Cookie" }],
      ["Vary: Authorization", { vary: "authorization" }],
      ["Vary: *", { vary: "*" }],
    ] as const) {
      it(`does not store a response marked ${name}`, async ({ expect }) => {
        const scope = start({
          "/data.json": () => new Response("{}", { headers }),
        });

        await scope.fetch("/data.json");

        expect(scope.stores.get(CACHE)?.has(`${ORIGIN}/data.json`)).toBe(false);
      });
    }

    it("does not store a 404", async ({ expect }) => {
      const scope = start();

      await scope.fetch("/missing.txt");

      expect(scope.stores.get(CACHE)?.has(`${ORIGIN}/missing.txt`)).toBe(false);
    });
  });

  describe("the page's message", () => {
    it("stores the loaded same-origin hashed files of the scope, and nothing else", async ({
      expect,
    }) => {
      const scope = start({
        "/chunk.lazy.js": () => new Response("lazy"),
        "/logo.png": () => new Response("png"),
      });

      await scope.message({
        type: OfflineWorker.MESSAGE_LOADED,
        urls: [
          `${ORIGIN}/chunk.lazy.js`,
          `${ORIGIN}/logo.png`,
          "https://cdn.example/chunk.other.js",
          42,
        ],
      });

      const keys = [...(scope.stores.get(CACHE)?.keys() ?? [])];
      expect(keys).toEqual([`${ORIGIN}/chunk.lazy.js`]);
    });

    it("forgets what it kept but the install list and the hashed files", async ({
      expect,
    }) => {
      const scope = start({
        "/chunk.lazy.js": () => new Response("lazy"),
        "/me.json": () => new Response("{}"),
      });
      await scope.install();
      await scope.fetch("/chunk.lazy.js");
      await scope.fetch("/me.json");

      await scope.message({ type: OfflineWorker.MESSAGE_FORGET });

      const keys = [...(scope.stores.get(CACHE)?.keys() ?? [])].sort();
      expect(keys).toEqual(
        [
          `${ORIGIN}/asset.abc.css`,
          `${ORIGIN}/chunk.lazy.js`,
          `${ORIGIN}/config.js`,
          `${ORIGIN}/entry.abc.js`,
          `${ORIGIN}/sw-shell`,
        ].sort(),
      );
    });

    it("ignores any other message", async ({ expect }) => {
      const scope = start({ "/chunk.lazy.js": () => new Response("lazy") });

      await scope.message({ type: "other", urls: ["/chunk.lazy.js"] });

      expect(scope.stores.get(CACHE)).toBeUndefined();
    });
  });

  describe("the served text", () => {
    it("runs alone: no import, no helper, the config written in", async ({
      expect,
    }) => {
      const text = OfflineWorker.script(config());
      const scope = createScope(shellRoutes());

      // oxlint-disable-next-line typescript/no-implied-eval
      new Function("self", text)(scope.self);
      await scope.install();

      expect(text).toContain('"buildId":"2026-12-06-abc1234"');
      expect(text).not.toMatch(/\bimport\b|\brequire\(/);
      expect(scope.stores.has(CACHE)).toBe(true);
    });

    it("the removal worker deletes the scope's caches, unregisters and reloads its clients", async ({
      expect,
    }) => {
      const text = OfflineWorker.removalScript("/");
      const scope = createScope();
      await scope.self.caches.open(CACHE);
      await scope.self.caches.open("someone-else");

      // oxlint-disable-next-line typescript/no-implied-eval
      new Function("self", text)(scope.self);
      await scope.install();
      await scope.activate();

      expect([...scope.stores.keys()]).toEqual(["someone-else"]);
      expect(scope.state.skipped).toBe(true);
      expect(scope.state.unregistered).toBe(true);
      expect(scope.state.navigated).toEqual([`${ORIGIN}/page`]);
    });
  });
});
