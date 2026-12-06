import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { ReactBootHealth } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { apiLinksAtom } from "alepha/server/links";

import { offlineOptions } from "../atoms/offlineOptions.ts";
import { $serviceWorker } from "../primitives/$serviceWorker.browser.ts";
import { OfflineWorker } from "./OfflineWorker.ts";

/**
 * The browser side of "reopens offline, its signed-in user kept".
 *
 * A page rendered for a request always says who is signed in (its
 * `#__ssr_private`, `{}` for nobody). On such a page this keeps the user and
 * the API links in `localStorage`, or forgets them; it keeps them in step as
 * they change (a sign-in, a ping), and forgets them on a logout. A
 * prerendered page says nothing, and changes nothing.
 *
 * When the app boots from the worker's offline shell (no server state at
 * all), a boot task puts them back before the first transition, so a page
 * guarded by a sign-in renders for the user it was rendered for last.
 *
 * Only the user and the API links are kept: never a token, which the
 * browser holds in a cookie the page cannot read.
 */
export class OfflineUserStore {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly bootHealth = $inject(ReactBootHealth);

  /**
   * The `<html>` attribute of the worker's offline shell.
   */
  public static readonly SHELL_MARKER = "data-alepha-offline-shell";

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      if (!this.enabled()) {
        return;
      }
      const document = this.document();
      if (!document) {
        return;
      }
      if (document.getElementById("__ssr_private")) {
        // Rendered for a request: hydrated already, the truth of this visit.
        this.save();
        return;
      }
      if (
        !document.getElementById("__ssr") &&
        document.documentElement.hasAttribute(OfflineUserStore.SHELL_MARKER)
      ) {
        this.bootHealth.addBootTask(async () => this.restore());
      }
    },
  });

  protected readonly onMutated = $hook({
    on: "state:mutated",
    handler: ({ key }) => {
      if (
        (key === currentUserAtom.key || key === apiLinksAtom.key) &&
        this.enabled() &&
        !this.restoring
      ) {
        this.save();
      }
    },
  });

  protected readonly onLogout = $hook({
    on: "react:auth:logout:before",
    handler: () => {
      this.clear();
      this.forgetResponses();
    },
  });

  protected restoring = false;

  /**
   * The `localStorage` key, one per app (its base).
   */
  public get storageKey(): string {
    const raw = import.meta.env?.BASE_URL ?? "/";
    const base = `/${raw}/`.replace(/\/+/g, "/");
    return `${OfflineWorker.CACHE_PREFIX}${base}:user`;
  }

  /**
   * Keep the current user and API links, or forget them with no user.
   */
  public save(): void {
    const user = this.alepha.store.get(currentUserAtom);
    const previous = this.read()?.[currentUserAtom.key] as
      | { id?: unknown }
      | undefined;
    if (previous && previous.id !== user?.id) {
      // Another user, or nobody: what the worker kept may be the previous one's.
      this.forgetResponses();
    }
    if (!user) {
      this.clear();
      return;
    }
    const links = this.alepha.store.get(apiLinksAtom);
    this.write(
      JSON.stringify({
        [currentUserAtom.key]: user,
        ...(links ? { [apiLinksAtom.key]: links } : {}),
      }),
    );
  }

  /**
   * Put the kept values back into the store, each one validated by its atom:
   * anything that no longer fits is forgotten.
   */
  public restore(): void {
    const kept = this.read();
    const user = kept?.[currentUserAtom.key];
    if (!user) {
      return;
    }
    this.restoring = true;
    try {
      this.alepha.store.set(currentUserAtom, user as never);
      const links = kept?.[apiLinksAtom.key];
      if (links) {
        this.alepha.store.set(apiLinksAtom, links as never);
      }
    } catch (error) {
      this.log.warn("The kept user no longer fits; forgotten", error);
      this.alepha.store.set(currentUserAtom, undefined);
      this.alepha.store.set(apiLinksAtom, undefined);
      this.clear();
    } finally {
      this.restoring = false;
    }
  }

  /**
   * Forget the kept user.
   */
  public clear(): void {
    try {
      this.storage()?.removeItem(this.storageKey);
    } catch {
      // Storage refused (private mode, a sandboxed frame): nothing was kept.
    }
  }

  /**
   * Ask the worker to drop the responses it kept for this user (any GET
   * stored on the way), keeping only the build's own files.
   */
  public forgetResponses(): void {
    try {
      this.controller()?.postMessage({ type: OfflineWorker.MESSAGE_FORGET });
    } catch (error) {
      this.log.warn("The offline worker could not be told to forget", error);
    }
  }

  /**
   * The kept values, or nothing.
   */
  public read(): Record<string, unknown> | undefined {
    try {
      const raw = this.storage()?.getItem(this.storageKey);
      if (!raw) {
        return undefined;
      }
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether this app keeps a user: a `$serviceWorker`, not turned off.
   */
  protected enabled(): boolean {
    return (
      this.alepha.primitives($serviceWorker).length > 0 &&
      this.alepha.store.get(offlineOptions)?.enabled !== false
    );
  }

  protected write(value: string): void {
    try {
      this.storage()?.setItem(this.storageKey, value);
    } catch (error) {
      this.log.warn("The user could not be kept for an offline boot", error);
    }
  }

  protected storage(): Storage | undefined {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  }

  protected controller(): ServiceWorker | null | undefined {
    return typeof navigator === "undefined"
      ? undefined
      : navigator.serviceWorker?.controller;
  }

  protected document(): Document | undefined {
    return typeof document === "undefined" ? undefined : document;
  }
}
