import type { PrimitiveSide } from "alepha";
import { $inject, createPrimitive, Primitive } from "alepha";
import { KIND } from "alepha/internal";
import {
  ReactServerProvider,
  ReactServerTemplateProvider,
  reactBootOptions,
} from "alepha/react/router";
import {
  buildToken,
  type ServerRequest,
  ServerRouterProvider,
  serverApiOptions,
} from "alepha/server";

import { offlineOptions } from "../atoms/offlineOptions.ts";
import {
  OfflineWorker,
  type OfflineWorkerConfig,
} from "../services/OfflineWorker.ts";

/**
 * Make the app reopen with no network, signed in, after a first visit.
 *
 * Serves `/sw.js`, a service worker whose code is fixed in the framework and
 * whose bytes carry the build id, so every deploy installs a new worker; and
 * `/sw-shell`, the app's document with an empty root. The worker installs
 * the shell and its files, keeps the hashed files a visit loads, and answers a
 * navigation that gets no network with the shell, which boots the app and
 * renders the URL in the browser. The signed-in user is kept on the device
 * (never a token), so a guarded page opens offline too.
 *
 * Never touched by the worker: anything but a GET, another origin, the API,
 * `/oauth/`, any route whose first segment starts with `_`, `/.well-known/` and
 * `/health`. A page never opened online, or one whose loader calls the API,
 * shows the offline screen when there is no network.
 *
 * Both files are prerendered by the build. `alepha dev` registers no worker,
 * and its `/sw.js` removes any worker a build left on the same origin.
 *
 * @example
 * ```ts
 * import { $serviceWorker } from "alepha/react/offline";
 *
 * class AppRouter {
 *   offline = $serviceWorker();
 * }
 * ```
 */
export const $serviceWorker = (
  options: ServiceWorkerPrimitiveOptions = {},
): ServiceWorkerPrimitive => {
  return createPrimitive(ServiceWorkerPrimitive, options);
};

// ---------------------------------------------------------------------------------------------------------------------

export interface ServiceWorkerPrimitiveOptions {
  /**
   * Plain files of `public/` loaded at the top of the worker, for handlers of
   * the app's own (a `sync` or `push` listener). A path without a leading
   * slash is under the app's base. One that fails to load fails the install,
   * which the browser retries at the next visit.
   *
   * @example ["/sync-worker.js"]
   */
  importScripts?: string[];
}

// ---------------------------------------------------------------------------------------------------------------------

export class ServiceWorkerPrimitive extends Primitive<ServiceWorkerPrimitiveOptions> {
  /**
   * `boot` for the pure controller rule: read by the prerender at boot.
   */
  public static override readonly side: PrimitiveSide = "boot";

  /**
   * Where the worker is served.
   */
  public static readonly SCRIPT_PATH = "/sw.js";

  /**
   * Where the shell is served. No `$page` may claim it. Without an extension:
   * a static host (Cloudflare's assets, Bay) answers it from
   * {@link SHELL_FILE} directly, where `/sw-shell.html` would be redirected
   * to `/sw-shell`, and a worker's install refuses a redirect.
   */
  public static readonly SHELL_PATH = "/sw-shell";

  /**
   * The file the build writes the shell to, in `dist/public`.
   */
  public static readonly SHELL_FILE = "/sw-shell.html";

  /**
   * The attribute on the shell's `<html>`: a boot from it is a boot from the
   * worker, the only one that restores the user kept on the device.
   */
  public static readonly SHELL_MARKER = "data-alepha-offline-shell";

  /**
   * The name prefixes of the content-hashed build files, as
   * `BuildClientTask.HASHED_PREFIXES` gives them to Vite (a spec holds the
   * two equal: the CLI is not a dependency of the router).
   */
  public static readonly HASHED_PREFIXES = ["entry.", "chunk.", "asset."];

  protected readonly router = $inject(ServerRouterProvider);
  protected readonly serverProvider = $inject(ReactServerProvider);
  protected readonly templateProvider = $inject(ReactServerTemplateProvider);

  protected onInit() {
    this.alepha.store.mut(reactBootOptions, (options) => ({
      ...options,
      offline: true,
    }));

    this.router.createRoute({
      method: "GET",
      path: ServiceWorkerPrimitive.SCRIPT_PATH,
      static: true,
      silent: true,
      handler: (request: ServerRequest) => {
        request.reply.setHeader(
          "content-type",
          "text/javascript; charset=utf-8",
        );
        request.reply.setHeader("cache-control", "no-cache");
        return this.script();
      },
    });

    this.router.createRoute({
      method: "GET",
      path: ServiceWorkerPrimitive.SHELL_PATH,
      static: true,
      silent: true,
      handler: (request: ServerRequest) => {
        request.reply.setHeader("content-type", "text/html; charset=utf-8");
        request.reply.setHeader("cache-control", "no-cache");
        return this.shell();
      },
    });
  }

  /**
   * Both files, for the build to write into `dist/public`.
   */
  public prerender(): Array<{ path: string; body: string }> {
    const shell = this.shell();
    return [
      { path: ServiceWorkerPrimitive.SCRIPT_PATH, body: this.script(shell) },
      { path: ServiceWorkerPrimitive.SHELL_FILE, body: shell },
    ];
  }

  /**
   * Whether the worker acts: see `offlineOptions`.
   */
  public get enabled(): boolean {
    return this.alepha.store.get(offlineOptions)?.enabled !== false;
  }

  /**
   * The app's base path, with a leading and a trailing slash: the worker's
   * scope, where the browser registers it.
   */
  public get base(): string {
    const raw = import.meta.env?.BASE_URL ?? "/";
    return `/${raw}/`.replace(/\/+/g, "/");
  }

  /**
   * The served worker: this build's, or with no build (`alepha dev`) or
   * turned off, the one that removes itself.
   */
  public script(shell?: string): string {
    const config = this.enabled
      ? this.workerConfig(shell ?? this.shell())
      : undefined;
    return config
      ? OfflineWorker.script(config)
      : OfflineWorker.removalScript(this.base);
  }

  /**
   * The worker's config, or nothing when no build made this code.
   */
  public workerConfig(shell: string): OfflineWorkerConfig | undefined {
    const buildId = this.buildId();
    if (!buildId) {
      return undefined;
    }
    const base = this.base;
    const shellUrl = `${base}${ServiceWorkerPrimitive.SHELL_PATH.slice(1)}`;
    const install = [shellUrl];
    if (this.alepha.browserEnvKeys().length > 0) {
      install.push("/config.js");
    }
    install.push(...this.hashedFilesOf(shell, base));

    return {
      buildId,
      base,
      apiPrefix: this.alepha.store.get(serverApiOptions)?.prefix ?? "/api",
      script: `${base}${ServiceWorkerPrimitive.SCRIPT_PATH.slice(1)}`,
      shell: shellUrl,
      install,
      importScripts: (this.options.importScripts ?? []).map((path) =>
        /^(\/|https?:)/.test(path) ? path : `${base}${path}`,
      ),
      hashedPrefixes: ServiceWorkerPrimitive.HASHED_PREFIXES,
    };
  }

  /**
   * The build of this code, hashed (`buildToken`): `/sw.js` is public, so it
   * names the build without giving its date or commit away. Nothing when no
   * build made it (`alepha dev`).
   */
  protected buildId(): string | undefined {
    return buildToken(this.alepha.meta);
  }

  /**
   * The shell: the app's document with an empty root, the browser env ahead of
   * the entry, and the marker on its `<html>`.
   */
  public shell(): string {
    return this.serverProvider.renderShell({
      head: this.templateProvider.browserEnvHead(),
      htmlAttributes: { [ServiceWorkerPrimitive.SHELL_MARKER]: "" },
    });
  }

  /**
   * The same-origin hashed files the shell names (entry, stylesheets, module
   * preloads), once each, in order.
   */
  protected hashedFilesOf(html: string, base: string): string[] {
    const files = new Set<string>();
    for (const match of html.matchAll(/\s(?:src|href)="([^"]+)"/g)) {
      const url = match[1];
      const name = url.slice(url.lastIndexOf("/") + 1);
      if (
        url.startsWith(base) &&
        ServiceWorkerPrimitive.HASHED_PREFIXES.some((prefix) =>
          name.startsWith(prefix),
        )
      ) {
        files.add(url);
      }
    }
    return [...files];
  }
}

$serviceWorker[KIND] = ServiceWorkerPrimitive;
