import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

/**
 * What the browser does about code it could not load.
 *
 * An open tab still runs the build it started with, so after a deploy it may
 * import a chunk the server no longer has. Loading the document again fixes
 * it, unless the network is what is missing. Two callers: `ReactPageProvider`
 * for a page's own `lazy` import, which fails before anything is painted, and
 * the router's error boundaries for a `React.lazy` inside a component, which
 * fails while rendering.
 */
export class ReactChunkRecovery {
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly log = $logger();

  /**
   * The last recovery {@link recover} started for an error.
   */
  protected readonly recoveries = new WeakMap<
    object,
    Promise<ReactChunkOutcome>
  >();

  /**
   * Set once this document has started reloading after a chunk failure.
   */
  protected reloadPending = false;

  /**
   * Whether an error, in this browser, is a chunk that could not be loaded.
   * Always false on the server, which has nothing to reload.
   */
  public handles(error: unknown): boolean {
    return this.alepha.isBrowser() && this.isChunkLoadError(error);
  }

  /**
   * Answer a chunk that failed while rendering. A router boundary asks each
   * time it catches one: React throws the same error again for as long as the
   * document lives, and by then the network may be back.
   *
   * The network is always checked first, `reactBootOptions.offline` or not:
   * with none, no deploy replaced the chunk, and a reload would trade the app
   * for the browser's own offline page.
   */
  public recover(error: Error): Promise<ReactChunkOutcome> {
    const recovery = this.start();
    this.recoveries.set(error, recovery);
    return recovery;
  }

  /**
   * The outcome of the last recovery an error got, or nothing when no router
   * boundary took it: an app's own boundary shows its own fallback.
   */
  public recoveryOf(error: unknown): Promise<ReactChunkOutcome> | undefined {
    return typeof error === "object" && error !== null
      ? this.recoveries.get(error)
      : undefined;
  }

  protected async start(): Promise<ReactChunkOutcome> {
    try {
      if (await this.isOffline()) {
        this.log.warn("Chunk load failed with no network, not reloading");
        return "offline";
      }
      return this.reload() ? "reloading" : "failed";
    } catch (error) {
      // A browser that blocks site storage throws on the loop guard, and
      // without a guard nothing may reload.
      this.log.error("Chunk load failed, and the page cannot reload", error);
      return "failed";
    }
  }

  /**
   * Try again from the offline screen. React keeps a failed `lazy` import, so
   * only a new document runs it again: load one once the network answers.
   */
  public async retry(): Promise<void> {
    if (!(await this.isOffline())) {
      this.leave();
    }
  }

  /**
   * Detect chunk load errors caused by stale dynamic imports after a deployment.
   * When new assets are deployed with different hashes, old chunk URLs return 404.
   */
  public isChunkLoadError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    const msg = error.message;
    return (
      /Failed to fetch dynamically imported module/.test(msg) ||
      /error loading dynamically imported module/i.test(msg) ||
      /Unable to preload CSS/.test(msg) ||
      /Importing a module script failed/.test(msg)
    );
  }

  /**
   * Whether the network is gone: the browser says so, or a `HEAD` of the
   * app's base gets no answer at all (any status is an answer). A `HEAD` is
   * never answered by the offline worker, which serves `GET` only.
   */
  public async isOffline(): Promise<boolean> {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return true;
    }
    const raw = import.meta.env?.BASE_URL ?? "/";
    const base = `/${raw}/`.replace(/\/+/g, "/");
    try {
      await fetch(base, { method: "HEAD", cache: "no-store" });
      return false;
    } catch {
      return true;
    }
  }

  /**
   * Load a fresh document to get the updated assets: the target URL of the
   * navigation that failed, or the current one. Uses sessionStorage to prevent
   * infinite reload loops. Returns true if navigation was initiated.
   */
  public reload(url?: URL): boolean {
    // Already leaving this document: a second failure in the same navigation
    // (or a click before the unload) is not a reload loop.
    if (this.reloadPending) {
      return true;
    }

    const key = "alepha:chunk-reload";
    const lastReload = sessionStorage.getItem(key);
    const now = this.dateTime.nowMillis();

    if (lastReload && now - Number(lastReload) < 10_000) {
      this.log.error(
        "Chunk load failed after recent reload, not retrying to avoid loop",
      );
      return false;
    }

    this.log.warn("Chunk load failed after deployment, reloading page");
    sessionStorage.setItem(key, String(now));
    this.reloadPending = true;
    this.leave(url);
    return true;
  }

  /**
   * Leave the document. The current page is reloaded rather than assigned:
   * assigning a URL that has a `#hash` to itself only scrolls.
   */
  protected leave(url?: URL): void {
    if (url) {
      window.location.assign(url.pathname + url.search);
    } else {
      window.location.reload();
    }
  }
}

/**
 * `reloading`: the browser is leaving for a fresh document. `offline`: there
 * is no network, nothing was reloaded. `failed`: the page was reloaded moments
 * ago and the chunk still does not load.
 */
export type ReactChunkOutcome = "reloading" | "offline" | "failed";
