import { $env, $inject, Alepha, createPrimitive, z } from "alepha";
import { BuildClientTask } from "alepha/cli";
import {
  $page,
  ReactServerProvider,
  ReactServerTemplateProvider,
  reactBootOptions,
} from "alepha/react/router";
import { ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import {
  $serviceWorker,
  AlephaReactOffline,
  OfflineWorker,
  offlineOptions,
  ServiceWorkerPrimitive,
} from "../index.ts";

/**
 * A primitive built by a build: the build id a built artifact's meta gives.
 */
class BuiltServiceWorker extends ServiceWorkerPrimitive {
  protected override buildId(): string | undefined {
    return "2026-12-06-abc1234";
  }
}

class Config {
  env = $env(z.object({ API_URL: z.text({ browser: true }) }));
}

describe("$serviceWorker", () => {
  const start = async (App: new () => object, env = {}) => {
    const alepha = Alepha.create({
      env: { SERVER_PORT: 0, LOG_LEVEL: "error", ...env },
    })
      .with(AlephaReactOffline)
      .with(App);
    await alepha.start();
    const base = alepha.inject(ServerProvider).hostname;
    return {
      alepha,
      get: (path: string) => fetch(`${base}${path}`),
    };
  };

  class DevApp {
    offline = $serviceWorker();
    home = $page({ path: "/", component: () => "Home" });
  }

  class BuiltApp {
    offline = createPrimitive(BuiltServiceWorker, {
      importScripts: ["/sync.js", "push.js"],
    });
    home = $page({ path: "/", component: () => "Home" });
  }

  describe("/sw.js", () => {
    it("answers JavaScript the browser revalidates every time", async ({
      expect,
    }) => {
      const { alepha, get } = await start(BuiltApp);

      const res = await get("/sw.js");

      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/javascript");
      expect(res.headers.get("cache-control")).toBe("no-cache");
      await alepha.stop();
    });

    it("carries the build id and the config the worker needs", async ({
      expect,
    }) => {
      const { alepha, get } = await start(BuiltApp);

      const text = await (await get("/sw.js")).text();
      const json = /\(self, (\{.*\})\);/.exec(text)?.[1];
      const config = JSON.parse(json ?? "{}");

      expect(config).toMatchObject({
        buildId: "2026-12-06-abc1234",
        base: "/",
        apiPrefix: "/api",
        script: "/sw.js",
        shell: "/sw-shell",
        importScripts: ["/sync.js", "/push.js"],
        hashedPrefixes: ["entry.", "chunk.", "asset."],
      });
      expect(config.install[0]).toBe("/sw-shell");
      await alepha.stop();
    });

    it("names the file the build bundled a TypeScript entry into", async ({
      expect,
    }) => {
      class App {
        offline = createPrimitive(BuiltServiceWorker, {
          importScripts: ["src/sw/sync.ts", "/push.js"],
        });
        home = $page({ path: "/", component: () => "Home" });
      }
      const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
        .with(AlephaReactOffline)
        .with(App);
      alepha.store.set("alepha.react.offline.importScripts", {
        "src/sw/sync.ts": "asset.0a1b2c3d.js",
      });
      await alepha.start();

      const worker = alepha.inject(App).offline;
      const config = worker.workerConfig(worker.shell());

      expect(config?.importScripts).toEqual(["/asset.0a1b2c3d.js", "/push.js"]);
      await alepha.stop();
    });

    it("refuses a TypeScript entry the build did not bundle", async ({
      expect,
    }) => {
      class App {
        offline = createPrimitive(BuiltServiceWorker, {
          importScripts: ["src/sw/sync.ts"],
        });
        home = $page({ path: "/", component: () => "Home" });
      }
      const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
        .with(AlephaReactOffline)
        .with(App);
      await alepha.start();

      const worker = alepha.inject(App).offline;
      expect(() => worker.workerConfig(worker.shell())).toThrow(
        /did not bundle/,
      );
      await alepha.stop();
    });

    it("answers the worker that removes itself with no build (alepha dev)", async ({
      expect,
    }) => {
      const { alepha, get } = await start(DevApp);

      const text = await (await get("/sw.js")).text();

      expect(text).toBe(OfflineWorker.removalScript("/"));
      await alepha.stop();
    });

    it("answers the worker that removes itself when turned off", async ({
      expect,
    }) => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
        .with(AlephaReactOffline)
        .with(BuiltApp);
      alepha.store.set(offlineOptions, { enabled: false });

      const primitive = alepha.inject(BuiltApp).offline;

      expect(primitive.script("<html></html>")).toBe(
        OfflineWorker.removalScript("/"),
      );
    });
  });

  describe("the shell", () => {
    it("answers the app's document with an empty root and the marker", async ({
      expect,
    }) => {
      const { alepha, get } = await start(BuiltApp);

      const res = await get("/sw-shell");
      const html = await res.text();

      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expect(html).toMatch(/<html[^>]* data-alepha-offline-shell=""/);
      expect(html).toContain('<div id="root"></div>');
      expect(html).not.toContain("Home");
      await alepha.stop();
    });

    it("carries the browser env ahead of everything else in the head", async ({
      expect,
    }) => {
      class App extends BuiltApp {
        config = $inject(Config);
      }
      const { alepha, get } = await start(App, { API_URL: "https://x.test" });

      const html = await (await get("/sw-shell")).text();

      expect(html).toMatch(/<head><script id="__alepha_env"/);
      expect(html).toContain("https://x.test");
      await alepha.stop();
    });
  });

  describe("prerender", () => {
    it("renders both files; prerendered, the shell loads /config.js and the worker installs it", async ({
      expect,
    }) => {
      class App extends BuiltApp {
        config = $inject(Config);
      }
      const alepha = Alepha.create({
        env: { LOG_LEVEL: "error", API_URL: "https://build.test" },
      })
        .with(AlephaReactOffline)
        .with(App);
      // What the build does: configure, never start.
      await alepha.events.emit("configure", alepha);
      const primitive = alepha.inject(App).offline;

      const files = primitive.prerender();

      expect(files.map((it) => it.path)).toEqual(["/sw.js", "/sw-shell.html"]);
      const [script, shell] = files.map((it) => it.body);
      expect(shell).toContain('<script src="/config.js"></script>');
      expect(shell).not.toContain("https://build.test");
      expect(script).toContain('"/config.js"');
    });

    it("lists the shell's hashed files in the install list, once each", ({
      expect,
    }) => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
        .with(AlephaReactOffline)
        .with(BuiltApp);
      const primitive = alepha.inject(BuiltApp).offline;

      const config = primitive.workerConfig(
        [
          '<link rel="stylesheet" href="/asset.AbC.css">',
          '<link rel="modulepreload" href="/chunk.DeF.js">',
          '<script type="module" src="/entry.GhI.js"></script>',
          '<link rel="modulepreload" href="/chunk.DeF.js">',
          '<link rel="icon" href="/favicon.svg">',
          '<link rel="stylesheet" href="https://cdn.test/asset.x.css">',
        ].join("\n"),
      );

      expect(config?.install).toEqual([
        "/sw-shell",
        "/asset.AbC.css",
        "/chunk.DeF.js",
        "/entry.GhI.js",
      ]);
    });

    it("names the hashed files as the client build does", ({ expect }) => {
      expect(ServiceWorkerPrimitive.HASHED_PREFIXES).toEqual(
        Object.values(BuildClientTask.HASHED_PREFIXES),
      );
    });
  });

  describe("configure", () => {
    it("refuses a $page at the shell's path", async ({ expect }) => {
      class App {
        offline = $serviceWorker();
        shell = $page({ path: "/sw-shell", component: () => "Mine" });
      }
      const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
        .with(AlephaReactOffline)
        .with(App);

      await expect(
        alepha.events.emit("configure", alepha, { catch: false }),
      ).rejects.toThrow("$serviceWorker serves");
    });

    it("turns the bounded boot on", ({ expect }) => {
      const alepha = Alepha.create().with(AlephaReactOffline).with(DevApp);

      expect(alepha.store.get(reactBootOptions).offline).toBe(true);
    });
  });

  describe("the private script", () => {
    const privateOf = (html: string) =>
      /<script id="__ssr_private"[^>]*>(.*?)<\/script>/s.exec(html)?.[1];

    it("is written for a visitor nobody signed in, on a page rendered for a request", async ({
      expect,
    }) => {
      const { alepha, get } = await start(BuiltApp);

      const html = await (await get("/")).text();
      const data = JSON.parse(privateOf(html) ?? "null");

      expect(data).toBeTypeOf("object");
      expect(data).not.toHaveProperty("alepha.security.user");
      await alepha.stop();
    });

    it("is written even with no personal state at all ({})", async ({
      expect,
    }) => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
        .with(AlephaReactOffline)
        .with(BuiltApp);
      const template = alepha.inject(ReactServerTemplateProvider);

      const script = await alepha.context.run(async () => {
        alepha.store.set("alepha.react.router.privateAlways", true);
        return template.renderPrivateScript();
      });

      expect(script).toBe(
        '<script id="__ssr_private" type="application/json">{}</script>',
      );
      expect(template.renderPrivateScript()).toBe("");
    });

    it("is not written by a prerender, which renders for nobody", async ({
      expect,
    }) => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
        .with(AlephaReactOffline)
        .with(BuiltApp);
      await alepha.events.emit("configure", alepha);

      const { html } = await alepha
        .inject(ReactServerProvider)
        .render("home", { html: true });

      expect(privateOf(html)).toBeUndefined();
    });
  });

  describe("turned off", () => {
    it("writes the setting into each page's state, so the browser registers nothing", async ({
      expect,
    }) => {
      const alepha = Alepha.create({
        env: { SERVER_PORT: 0, LOG_LEVEL: "error" },
      })
        .with(AlephaReactOffline)
        .with(BuiltApp);
      alepha.store.set(offlineOptions, { enabled: false });
      await alepha.start();
      const base = alepha.inject(ServerProvider).hostname;

      const html = await (await fetch(`${base}/`)).text();
      const ssr = /<script id="__ssr"[^>]*>(.*?)<\/script>/s.exec(html)?.[1];

      expect(JSON.parse(ssr ?? "{}")[offlineOptions.key]).toEqual({
        enabled: false,
      });
      await alepha.stop();
    });

    it("writes nothing when on", async ({ expect }) => {
      const { alepha, get } = await start(BuiltApp);

      const html = await (await get("/")).text();

      expect(html).not.toContain(offlineOptions.key);
      await alepha.stop();
    });
  });
});
