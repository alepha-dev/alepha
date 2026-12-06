import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { TrustedTypes } from "alepha/react";
import { buildToken } from "alepha/server";

import { offlineOptions } from "../atoms/offlineOptions.ts";
import { $serviceWorker } from "../primitives/$serviceWorker.browser.ts";
import { OfflineWorker } from "./OfflineWorker.ts";

/**
 * The browser side of `$serviceWorker`: registers `<base>sw.js` once the page
 * has loaded, then tells the worker which hashed files the page loaded, so the
 * lazy chunks of this visit are kept.
 *
 * Registers only when every one of these holds: a `$serviceWorker` exists,
 * `offlineOptions.enabled`, a build made this code (never under `alepha dev`),
 * a secure context, and a browser with service workers. A failure is logged,
 * never thrown: the app works the same without a worker.
 */
export class ServiceWorkerRegistrar {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();

  /**
   * The name prefixes of the content-hashed build files.
   */
  protected readonly hashedPrefixes = ["entry.", "chunk.", "asset."];

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      if (!this.shouldRegister()) {
        return;
      }
      this.afterLoad(() => {
        void this.register();
      });
    },
  });

  /**
   * Whether this page registers the worker.
   */
  public shouldRegister(): boolean {
    // By its factory, never by name: a production bundle minifies the
    // primitive's class name.
    if (this.alepha.primitives($serviceWorker).length === 0) {
      return false;
    }
    if (this.alepha.store.get(offlineOptions)?.enabled === false) {
      return false;
    }
    if (!this.buildId()) {
      return false;
    }
    return this.isSecureContext() && this.container() !== undefined;
  }

  /**
   * The app's base path, with a leading and a trailing slash.
   */
  public get base(): string {
    const raw = import.meta.env?.BASE_URL ?? "/";
    return `/${raw}/`.replace(/\/+/g, "/");
  }

  /**
   * Register the worker, script and scope under the base, the script never
   * read from the HTTP cache, then post the loaded files.
   */
  public async register(): Promise<void> {
    const container = this.container();
    if (!container) {
      return;
    }
    try {
      await container.register(TrustedTypes.scriptURL(`${this.base}sw.js`), {
        scope: this.base,
        updateViaCache: "none",
      });
      const registration = await container.ready;
      registration.active?.postMessage({
        type: OfflineWorker.MESSAGE_LOADED,
        urls: this.loadedFiles(),
      });
    } catch (error) {
      this.log.warn("The offline worker could not be registered", error);
    }
  }

  /**
   * The same-origin hashed files this page loaded, under the base.
   */
  public loadedFiles(): string[] {
    const origin = window.location.origin;
    const files = new Set<string>();
    for (const entry of this.resourceEntries()) {
      let url: URL;
      try {
        url = new URL(entry);
      } catch {
        continue;
      }
      const name = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
      if (
        url.origin === origin &&
        url.pathname.startsWith(this.base) &&
        this.hashedPrefixes.some((prefix) => name.startsWith(prefix))
      ) {
        files.add(url.pathname);
      }
    }
    return [...files];
  }

  /**
   * The build of this code: nothing under `alepha dev`.
   */
  protected buildId(): string | undefined {
    return buildToken(this.alepha.meta);
  }

  /**
   * The browser's service worker container, or nothing without one.
   */
  protected container(): ServiceWorkerContainer | undefined {
    return typeof navigator !== "undefined" && "serviceWorker" in navigator
      ? navigator.serviceWorker
      : undefined;
  }

  /**
   * A worker registers in a secure context only (https, or localhost).
   */
  protected isSecureContext(): boolean {
    return typeof window !== "undefined" && window.isSecureContext === true;
  }

  /**
   * The URLs of every resource the page loaded so far.
   */
  protected resourceEntries(): string[] {
    if (typeof performance === "undefined") {
      return [];
    }
    return performance.getEntriesByType("resource").map((entry) => entry.name);
  }

  /**
   * Run `fn` once the page has loaded: a worker installing during the load
   * would compete with the page for the network.
   */
  protected afterLoad(fn: () => void): void {
    if (document.readyState === "complete") {
      fn();
      return;
    }
    window.addEventListener("load", fn, { once: true });
  }
}
