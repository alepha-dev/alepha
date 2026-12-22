import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";

import { ReactBootHealth } from "../services/ReactBootHealth.ts";
import { ReactChunkRecovery } from "../services/ReactChunkRecovery.ts";
import type { ReactRouterState } from "./ReactPageProvider.ts";

/**
 * Browser specific React renderer (react-dom/client interface)
 */
export class ReactBrowserRendererProvider {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly bootHealth = $inject(ReactBootHealth);
  protected readonly chunkRecovery = $inject(ReactChunkRecovery);
  protected root?: Root;

  /**
   * An error an error boundary caught: the router's own around every page and
   * overlay, or one the app mounted.
   *
   * During the first screen it is a failed boot. At any time it is a crash the
   * visitor sees as a fallback, so it is emitted as `react:render:caught` for
   * a crash reporter: React fires no `window.onerror` for what a boundary
   * caught, so without this event a client-side render crash reaches nobody.
   *
   * The route is read from the store at the moment of the crash, not from the
   * boot's state: a crash after three navigations is on the third page.
   *
   * A chunk the router recovers from is not a crash: see
   * {@link reportCaughtChunk}.
   */
  protected onCaughtError = (
    error: unknown,
    errorInfo?: { componentStack?: string | null },
  ) => {
    // React's own default for a caught error is console.error.
    console.error(error);

    const state = this.alepha.store.get("alepha.react.router.state");
    if (this.chunkRecovery.handles(error)) {
      void this.reportCaughtChunk(error, errorInfo, state);
      return;
    }
    this.reportCaught(error, errorInfo, state);
  };

  /**
   * A `React.lazy` whose chunk could not be loaded. When a router boundary
   * took it, the page is being reloaded, or the offline screen is up: neither
   * is the fallback a crash report is about. Reported like any other when the
   * reload did not help, or when an app's own boundary caught it.
   */
  protected async reportCaughtChunk(
    error: unknown,
    errorInfo: { componentStack?: string | null } | undefined,
    state: ReactRouterState | undefined,
  ): Promise<void> {
    // React calls this handler inside the commit that shows the fallback, and
    // the fallback's layout effect starts the recovery: let that commit end.
    await Promise.resolve();
    const outcome = await this.chunkRecovery.recoveryOf(error);
    if (outcome === "reloading") {
      return;
    }
    if (outcome === "offline") {
      this.bootHealth.report("healthy");
      return;
    }
    this.reportCaught(error, errorInfo, state);
  }

  protected reportCaught(
    error: unknown,
    errorInfo: { componentStack?: string | null } | undefined,
    state: ReactRouterState | undefined,
  ): void {
    this.bootHealth.report("failed", error);
    this.alepha.events
      .emit("react:render:caught", {
        error,
        componentStack: errorInfo?.componentStack ?? undefined,
        state,
      })
      .catch((err) => {
        // Never silently: a listener that throws would otherwise make the
        // report this handler exists to produce disappear.
        this.log.error("Failed to emit react:render:caught", { error: err });
      });
  }

  protected onUncaughtError = (error: unknown) => {
    this.bootHealth.report("failed", error);
    // React's own default reports it to the window.
    reportError(error);
  };

  /**
   * Stamped on `<html>` once React has taken over the server-rendered DOM.
   *
   * It exists for end-to-end tests, which otherwise have nothing to wait on
   * between "the document loaded" and "the app is interactive" and reach for a
   * fixed sleep instead. A sleep is both slower than it needs to be and flaky
   * under load; this is the condition those tests actually mean.
   *
   * Set only on the hydration path: on a client-rendered boot there is no
   * server HTML to take over, and the app's own markup appearing is already
   * the signal.
   *
   * ⚠️ It means "the hydrating render returned", which is the same claim the
   * `Hydrated root element` log line makes. The shell is hydrated by then, but
   * a page with a deferred value suspends under its boundary: what sits inside
   * one is still server HTML, or still its fallback, when this is set.
   */
  static readonly HYDRATED_ATTRIBUTE = "data-alepha-hydrated";

  protected readonly onBrowserRender = $hook({
    on: "react:browser:render:before",
    handler: async ({ hydration, root, element, state }) => {
      if (hydration?.["alepha.react.router.layers"]) {
        this.root = hydrateRoot(root, element, {
          onRecoverableError: (error, errorInfo) =>
            this.onRecoverableError(error, errorInfo, state),
          onCaughtError: this.onCaughtError,
          onUncaughtError: this.onUncaughtError,
        });
        document.documentElement.setAttribute(
          ReactBrowserRendererProvider.HYDRATED_ATTRIBUTE,
          "true",
        );
        this.log.info("Hydrated root element");
      } else {
        this.root ??= createRoot(root, {
          onRecoverableError: (error, errorInfo) =>
            this.onRecoverableError(error, errorInfo, state),
          onCaughtError: this.onCaughtError,
          onUncaughtError: this.onUncaughtError,
        });
        this.root.render(element);
        this.log.info("Created root element");
      }
    },
  });

  /**
   * What React recovered from, with enough context to act on it.
   *
   * ## Why the option is passed at all
   *
   * Without it React installs its own handler, which calls `reportError`,
   * so the error reaches `window.onerror` and any crash reporter listening
   * there, **stripped**. A production hydration mismatch arrives as the
   * minified code `#418` with its arguments blanked (`args[]=HTML&args[]=`):
   * no route, no component, nothing to open. That is a report that costs
   * ingest and answers nothing, and it is what `apps/docs` had been emitting
   * daily.
   *
   * `errorInfo.componentStack` is the whole difference. React fills it even in
   * a production build, and it names the subtree that mismatched.
   *
   * ## Why nothing is re-thrown to `window.onerror`
   *
   * Passing this option REPLACES React's default, so the blank report stops on
   * its own. Calling `reportError` here as well would restore it beside the
   * useful one, and the two would not merge: a crash inbox fingerprints on the
   * stack, so one mismatch would open two rows, one of them the useless one.
   * The deliberate report is the report.
   *
   * `react:render:recovered` is what carries it. A crash reporter listens for
   * that event rather than for `window.onerror`, and gets the component stack
   * with it, see `@alepha/lore`'s `SigilBrowserProvider`.
   *
   * ## What it does NOT mean
   *
   * Not "the page is broken". React recovered (for a hydration mismatch, by
   * re-rendering that subtree on the client), so the visitor sees a correct
   * page. It is a defect worth a report and never worth an error boundary.
   *
   * Nor is it hydration-only: a root keeps this handler for its whole life, so
   * an error a Suspense boundary retried past also arrives here. Hence the
   * name, and hence `createRoot` taking the same option: a client-rendered
   * app has the same blank-report problem and no hydration at all.
   */
  protected onRecoverableError(
    error: unknown,
    errorInfo: { componentStack?: string | null },
    state: ReactRouterState,
  ): void {
    const componentStack = errorInfo.componentStack ?? undefined;
    // Read live router state first so a recoverable error after navigation
    // attributes to the current route rather than the initial boot route.
    const currentState =
      this.alepha.store.get("alepha.react.router.state") ?? state;
    const path = currentState?.url?.pathname;

    this.log.error("React recovered from a render error", {
      error,
      path,
      route: currentState?.name,
      componentStack,
    });

    this.alepha.events
      .emit("react:render:recovered", {
        error,
        componentStack,
        state: currentState,
      })
      .catch((err) => {
        // Never silently: a listener that throws would otherwise make the
        // report this handler exists to produce disappear.
        this.log.error("Failed to emit react:render:recovered", {
          error: err,
        });
      });
  }
}
