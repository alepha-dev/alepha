/**
 * What `/sw.js` writes into the worker: everything per app and per build.
 * The worker's code is fixed; this is the only part that changes.
 */
export interface OfflineWorkerConfig {
  /**
   * The build, hashed (`buildToken`): a new build is a new cache, so a deploy
   * never serves the previous build's files.
   */
  buildId: string;

  /**
   * The scope: the app's base path, ending with `/`.
   */
  base: string;

  /**
   * The API prefix (`/api`), left to the network.
   */
  apiPrefix: string;

  /**
   * The worker's own path (`<base>sw.js`), never answered from a cache.
   */
  script: string;

  /**
   * The generated shell (`<base>sw-shell`) answering a navigation offline.
   */
  shell: string;

  /**
   * Every URL fetched at install: the shell, `config.js` when the app has
   * browser env keys, and the hashed files the shell names. One failure fails
   * the install, which the browser retries at the next visit.
   */
  install: string[];

  /**
   * Plain files of `public/` loaded at the top of the worker.
   */
  importScripts: string[];

  /**
   * The name prefixes of content-hashed build files (`entry.`, `chunk.`,
   * `asset.`): cache first, kept for the build's lifetime.
   */
  hashedPrefixes: string[];
}

/**
 * The message the page posts once the worker is registered: the same-origin
 * hashed files it loaded, so the lazy chunks of a first visit are kept.
 */
export interface OfflineWorkerMessage {
  type: "alepha-offline:loaded";
  urls: string[];
}

/**
 * The offline service worker of `$serviceWorker`.
 *
 * ## ⚠️ Serialized, so self-contained
 *
 * {@link run} and {@link remove} are written into `/sw.js` with
 * `toString()`, the way the generated Cloudflare worker embeds
 * `ReactPageCacheProvider.builtId`. Neither may import anything, close over
 * module scope, or use syntax a bundler rewrites into a helper call: the
 * served text runs alone in the worker's global scope. A spec evaluates the
 * served text, so a leak fails a test, not a browser.
 *
 * A failed install throws a `TypeError`, as a failed `fetch` does, rather
 * than `AlephaError`, for the same reason: nothing of the framework exists in
 * the worker.
 */
export class OfflineWorker {
  /**
   * The cache-name prefix of every cache the worker owns, followed by the
   * scope and the build id.
   */
  public static readonly CACHE_PREFIX = "alepha-offline:";

  /**
   * The message type of {@link OfflineWorkerMessage}.
   */
  public static readonly MESSAGE_LOADED = "alepha-offline:loaded";

  /**
   * The message a page sends on a sign-out: the worker drops every response
   * it kept but the install list and the hashed files, since one of them may
   * be the previous user's.
   */
  public static readonly MESSAGE_FORGET = "alepha-offline:forget";

  /**
   * The served worker of a build: `config` written in as JSON.
   */
  public static script(config: OfflineWorkerConfig): string {
    return `/* Alepha offline worker, build ${config.buildId} */\n(${OfflineWorker.run.toString()})(self, ${JSON.stringify(config)});\n`;
  }

  /**
   * The served worker with no build (`alepha dev`): it removes itself.
   */
  public static removalScript(base: string): string {
    return `/* Alepha offline worker: no build, removes itself */\n(${OfflineWorker.remove.toString()})(self, ${JSON.stringify({ base })});\n`;
  }

  /**
   * The worker. Per request, the first rule that matches wins:
   *
   * 1. Not intercepted: not a GET, another origin, outside the scope (an
   *    install URL excepted: `/config.js` sits at the root), the API prefix, a
   *    first path segment starting with `_`, `/oauth/`, `/.well-known/`,
   *    `/health`, the worker itself, `cache: "no-store"`. Such a GET
   *    navigation still takes its preload response, which the browser has
   *    sent already: refused, the browser would send the request again (a
   *    second GET of an OAuth callback spends its one-time code).
   * 2. A navigation: the network (the preload response first); the cached
   *    shell on a network failure. Never stored, never timed out.
   * 3. A hashed file: cache first, a miss stored on a `200`.
   * 4. Any other GET: network first, stored on a `200` the response allows
   *    to be stored (no `Set-Cookie`, no `no-store` or `private`, no `Vary`
   *    on the cookie or the credentials); the cached copy offline.
   */
  public static readonly run = (self: any, config: OfflineWorkerConfig) => {
    const cacheName = `alepha-offline:${config.base}:${config.buildId}`;
    const ownPrefix = `alepha-offline:${config.base}:`;

    if (config.importScripts.length > 0) {
      self.importScripts.apply(self, config.importScripts);
    }

    const isHashed = (pathname: string): boolean => {
      const name = pathname.slice(pathname.lastIndexOf("/") + 1);
      return config.hashedPrefixes.some((prefix) => name.startsWith(prefix));
    };

    const isUnder = (pathname: string, prefix: string): boolean => {
      const trimmed = prefix.replace(/\/+$/, "");
      return pathname === trimmed || pathname.startsWith(`${trimmed}/`);
    };

    const isServerRoute = (pathname: string): boolean => {
      const rest = pathname.slice(config.base.length - 1);
      return [pathname, rest].some(
        (path) =>
          path.split("/")[1]?.startsWith("_") ||
          isUnder(path, "/oauth") ||
          isUnder(path, "/.well-known") ||
          isUnder(path, "/health"),
      );
    };

    const intercepted = (request: Request): URL | undefined => {
      if (request.method !== "GET" || request.cache === "no-store") {
        return undefined;
      }
      const url = new URL(request.url);
      if (url.origin !== self.location.origin) {
        return undefined;
      }
      if (
        !url.pathname.startsWith(config.base) &&
        !config.install.includes(url.pathname)
      ) {
        return undefined;
      }
      if (
        url.pathname === config.script ||
        isUnder(url.pathname, config.apiPrefix) ||
        isServerRoute(url.pathname)
      ) {
        return undefined;
      }
      return url;
    };

    const storable = (response: Response): boolean => {
      if (response.status !== 200 || response.headers.has("set-cookie")) {
        return false;
      }
      const control = new Set(
        (response.headers.get("cache-control") ?? "")
          .toLowerCase()
          .split(",")
          .map((it) => it.trim()),
      );
      const vary = (response.headers.get("vary") ?? "").toLowerCase();
      return (
        !control.has("no-store") &&
        !control.has("private") &&
        !/cookie|authorization|\*/.test(vary)
      );
    };

    // A fresh response: never one marked `redirected` (a redirected answer to
    // a navigation is a network error), and without the length and encoding
    // of the bytes the server sent, which the stored body no longer matches.
    const fresh = async (response: Response): Promise<Response> => {
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      headers.delete("content-encoding");
      return new Response(await response.blob(), {
        status: 200,
        statusText: "OK",
        headers,
      });
    };

    const install = async (): Promise<void> => {
      const cache = await self.caches.open(cacheName);
      await Promise.all(
        config.install.map(async (url) => {
          const response: Response = await self.fetch(url, {
            cache: "reload",
            credentials: "same-origin",
          });
          if (response.status !== 200) {
            throw new TypeError(
              `Alepha offline worker: ${url} answered ${response.status}, install failed`,
            );
          }
          await cache.put(
            url,
            url === config.shell ? await fresh(response) : response,
          );
        }),
      );
    };

    const activate = async (): Promise<void> => {
      const names: string[] = await self.caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(ownPrefix) && name !== cacheName)
          .map((name) => self.caches.delete(name)),
      );
      if (self.registration?.navigationPreload) {
        await self.registration.navigationPreload.enable();
      }
      await self.clients.claim();
    };

    const navigate = async (event: any): Promise<Response> => {
      try {
        const preload: Response | undefined = await event.preloadResponse;
        if (preload) {
          return preload;
        }
        return await self.fetch(event.request);
      } catch (error) {
        const cache = await self.caches.open(cacheName);
        const shell: Response | undefined = await cache.match(config.shell);
        if (shell) {
          return shell;
        }
        throw error;
      }
    };

    const cacheFirst = async (request: Request): Promise<Response> => {
      const cache = await self.caches.open(cacheName);
      const cached: Response | undefined = await cache.match(request);
      if (cached) {
        return cached;
      }
      const response: Response = await self.fetch(request);
      if (response.status === 200) {
        await cache.put(request, response.clone());
      }
      return response;
    };

    const networkFirst = async (request: Request): Promise<Response> => {
      const cache = await self.caches.open(cacheName);
      try {
        const response: Response = await self.fetch(request);
        if (storable(response)) {
          await cache.put(request, response.clone());
        }
        return response;
      } catch (error) {
        const cached: Response | undefined = await cache.match(request);
        if (cached) {
          return cached;
        }
        throw error;
      }
    };

    const keep = async (urls: unknown[]): Promise<void> => {
      const cache = await self.caches.open(cacheName);
      for (const raw of urls) {
        if (typeof raw !== "string") {
          continue;
        }
        let url: URL;
        try {
          url = new URL(raw, self.location.origin);
        } catch {
          continue;
        }
        if (
          url.origin !== self.location.origin ||
          !url.pathname.startsWith(config.base) ||
          !isHashed(url.pathname)
        ) {
          continue;
        }
        const key = url.pathname;
        if (await cache.match(key)) {
          continue;
        }
        try {
          const response: Response = await self.fetch(key);
          if (response.status === 200) {
            await cache.put(key, response);
          }
        } catch {
          // offline already: the next visit sends the list again
        }
      }
    };

    self.addEventListener("install", (event: any) => {
      event.waitUntil(install().then(() => self.skipWaiting()));
    });

    self.addEventListener("activate", (event: any) => {
      event.waitUntil(activate());
    });

    const forget = async (): Promise<void> => {
      const cache = await self.caches.open(cacheName);
      const requests: Request[] = await cache.keys();
      await Promise.all(
        requests
          .filter((request) => {
            const path = new URL(request.url).pathname;
            return !isHashed(path) && !config.install.includes(path);
          })
          .map((request) => cache.delete(request)),
      );
    };

    self.addEventListener("message", (event: any) => {
      const data = event.data;
      if (data && data.type === "alepha-offline:forget") {
        event.waitUntil(forget());
        return;
      }
      if (
        data &&
        data.type === "alepha-offline:loaded" &&
        Array.isArray(data.urls)
      ) {
        event.waitUntil(keep(data.urls));
      }
    });

    self.addEventListener("fetch", (event: any) => {
      const request: Request = event.request;
      const url = intercepted(request);
      if (!url) {
        if (request.mode === "navigate" && request.method === "GET") {
          event.respondWith(
            Promise.resolve(event.preloadResponse).then(
              (preload: Response | undefined) => preload ?? self.fetch(request),
            ),
          );
        }
        return;
      }
      if (request.mode === "navigate") {
        event.respondWith(navigate(event));
        return;
      }
      event.respondWith(
        isHashed(url.pathname) ? cacheFirst(request) : networkFirst(request),
      );
    });
  };

  /**
   * The worker of an origin with no build: on activate it deletes the
   * scope's caches, unregisters itself and reloads the pages it controlled,
   * so a worker a build left on a dev origin goes at the next navigation.
   */
  public static readonly remove = (self: any, config: { base: string }) => {
    const ownPrefix = `alepha-offline:${config.base}:`;

    self.addEventListener("install", (event: any) => {
      event.waitUntil(self.skipWaiting());
    });

    self.addEventListener("activate", (event: any) => {
      event.waitUntil(
        (async () => {
          const names: string[] = await self.caches.keys();
          await Promise.all(
            names
              .filter((name) => name.startsWith(ownPrefix))
              .map((name) => self.caches.delete(name)),
          );
          await self.registration.unregister();
          const clients: any[] = await self.clients.matchAll({
            type: "window",
          });
          for (const client of clients) {
            client.navigate(client.url);
          }
        })(),
      );
    });
  };
}
