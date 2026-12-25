import { $module } from "alepha";
import { AlephaBackground } from "alepha/background";
import { AlephaCache } from "alepha/cache";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaReact } from "alepha/react";
import { AlephaReactHead } from "alepha/react/head";
import { AlephaServer, type ServerRequest } from "alepha/server";
import { AlephaServerEtag } from "alepha/server/etag";
import { AlephaServerLinks } from "alepha/server/links";
import type { ComponentType, ReactNode } from "react";

import { $page } from "./primitives/$page.ts";
import type { ReactHydrationState } from "./providers/ReactBrowserProvider.ts";
import { ReactDomServerProvider } from "./providers/ReactDomServerProvider.ts";
import {
  type PageEdgeConfig,
  ReactPageCacheProvider,
} from "./providers/ReactPageCacheProvider.ts";
import {
  ReactPageProvider,
  type ReactRouterState,
} from "./providers/ReactPageProvider.ts";
import { ReactPreloadProvider } from "./providers/ReactPreloadProvider.ts";
import { ReactRuntimeRules } from "./providers/ReactRuntimeRules.ts";
import { ReactServerErrorProvider } from "./providers/ReactServerErrorProvider.ts";
import { ReactServerProvider } from "./providers/ReactServerProvider.ts";
import { ReactServerTemplateProvider } from "./providers/ReactServerTemplateProvider.ts";
import { RouterLocaleProvider } from "./providers/RouterLocaleProvider.ts";
import { SSRManifestProvider } from "./providers/SSRManifestProvider.ts";
import { ReactAnonymousCacheService } from "./services/ReactAnonymousCacheService.ts";
import { ReactDeferred } from "./services/ReactDeferred.ts";
import { ReactPageServerService } from "./services/ReactPageServerService.ts";
import { ReactPageService } from "./services/ReactPageService.ts";
import { ReactPrefetchCache } from "./services/ReactPrefetchCache.ts";
import { ReactRouter } from "./services/ReactRouter.ts";
import { ReactSsrRenderer } from "./services/ReactSsrRenderer.ts";
import { ReactSsrRequestHandler } from "./services/ReactSsrRequestHandler.ts";
import { ReactSsrTestRenderer } from "./services/ReactSsrTestRenderer.ts";
import { ReactViewTransition } from "./services/ReactViewTransition.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./constants/PAGE_ROUTE.ts";
export * from "./index.shared.ts";
export * from "./providers/ReactBrowserProvider.ts";
export * from "./providers/ReactDomServerProvider.ts";
export * from "./providers/ReactPageProvider.ts";
export * from "./providers/ReactPreloadProvider.ts";
export * from "./providers/ReactServerErrorProvider.ts";
export * from "./providers/ReactServerProvider.ts";
export * from "./providers/ReactPageCacheProvider.ts";
export * from "./providers/ReactServerTemplateProvider.ts";
export * from "./providers/RouterLocaleProvider.ts";
export * from "./providers/SSRManifestProvider.ts";
export * from "./schemas/reactPageCacheEnvSchema.ts";

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  interface State {
    "alepha.react.router.state"?: ReactRouterState;
    /**
     * The CSP nonce of the page being rendered on the server, set only when
     * the CSP is on and the response is rendered (never on a page cache hit
     * or a prerender). Every inline script the render writes and no hash
     * covers carries it.
     */
    "alepha.react.router.nonce"?: string;
    /**
     * Whether the page being rendered for a request writes its
     * `#__ssr_private` element even with no personal state (`{}`), so the
     * browser can tell "signed out" from "a page with no private state" (a
     * prerendered one). Set by `alepha/react/offline` for each request.
     */
    "alepha.react.router.privateAlways"?: boolean;
    /**
     * Whether the page is being written to a static file by the build. Such a
     * file is every visitor's, so it carries no personal state: a value the
     * page seeded would replace the visitor's own, cookie included.
     */
    "alepha.react.router.prerender"?: boolean;
    /**
     * Whether the page being rendered on the server streams its deferred
     * values (`DeferredScript`), or settles them first and ships them in the
     * payload (`stream: false`, a prerender, a client-rendered page).
     */
    "alepha.react.router.streamed"?: boolean;
    /**
     * The active locale path-prefix (e.g. `"fr"`), when `routing: "prefix"` is
     * enabled on the i18n module. Empty/absent for the default locale.
     */
    "alepha.react.router.locale"?: string;
  }

  interface Hooks {
    /**
     * Fires when the React application is starting to be rendered on the server.
     */
    "react:server:render:begin": {
      request?: ServerRequest;
      state: ReactRouterState;
    };
    /**
     * Asked by `alepha build` when it writes the Cloudflare worker: what the
     * worker needs to find a cached page before the app boots (#E78). The page
     * cache fills `enabled`, `alepha/react/i18n` fills `lang`.
     */
    "react:edge:configure:before": PageEdgeConfig;
    /**
     * Asks the server renderer for the application's document with an empty
     * root, rendered without any page (no loader runs). The handler fills
     * `html`. Emitted by the static build of an app shell; `viewport`, when
     * set, replaces the app's own (a native shell's `viewport-fit=cover`).
     */
    "react:shell:render:before": {
      html?: string;
      viewport?: string;
    };
    /**
     * The first screen of a browser boot settled, once per boot: `healthy`
     * when a page or the offline screen is on the screen, `failed` when an
     * error is. Distinct from `ready` and from `react:transition:end`, which
     * both fire before React has rendered anything. See `ReactBootHealth`.
     */
    "react:boot:settled": {
      outcome: "healthy" | "failed";
      error?: unknown;
    };
    /**
     * Fires when the React application has been rendered on the server.
     */
    "react:server:render:end": {
      request?: ServerRequest;
      state: ReactRouterState;
      html: string;
    };
    // -----------------------------------------------------------------------------------------------------------------
    /**
     * Fires when the React application is being rendered on the browser.
     *
     * Note: this one is not really necessary, it's a hack because we need to isolate renderer from server code in order
     * to avoid including react-dom/client in server bundles.
     */
    "react:browser:render:before": {
      root: HTMLElement;
      element: ReactNode;
      state: ReactRouterState;
      hydration?: ReactHydrationState;
    };
    /**
     * Fires when React recovered from a render error on the browser, most
     * often a hydration mismatch (`#418` in a production build).
     *
     * **Recovered**, so the visitor sees a correct page: React re-rendered
     * the offending subtree on the client. It is a defect to report, never a
     * reason to show an error boundary.
     *
     * It exists so a crash reporter has something better to listen to than
     * `window.onerror`. React's own default handler calls `reportError`, which
     * strips a production mismatch down to a minified code with blank
     * arguments; this carries `componentStack`, which names the subtree, and
     * the router state, which names the route.
     *
     * ⚠️ Passing `onRecoverableError` REPLACES React's default, so a reporter
     * listening only on `window.onerror` now hears nothing at all about these.
     * That is the point: one report with context beats two, one of them
     * useless, but a reporter has to subscribe here to keep hearing them.
     */
    "react:render:recovered": {
      error: unknown;
      componentStack?: string;
      state: ReactRouterState;
    };
    /**
     * Fires when an error boundary caught a render error on the browser: the
     * router's own around every page and overlay, or one the app mounted.
     *
     * **Not recovered**, unlike `react:render:recovered`: the visitor sees the
     * boundary's fallback instead of the page. A crash reporter subscribes
     * here because React fires no `window.onerror` for an error a boundary
     * caught, so this event is the only trace a client-side render crash
     * leaves.
     *
     * Not for a `React.lazy` whose chunk could not be loaded when the router
     * answers it: the page reloads, or the offline screen takes its place.
     *
     * `state` is the router state at the moment of the crash, absent only
     * when the app renders without the router.
     */
    "react:render:caught": {
      error: unknown;
      componentStack?: string;
      state?: ReactRouterState;
    };
    /**
     * A page layer failed (its loader threw, or its lazy component would not
     * load or build) and the route's `errorHandler` answered with an element
     * in its place: the visitor sees an error page, a 404 page included. No
     * boundary caught it and no transition failed, so without this event
     * that page is the only trace the failure leaves. `route` is the name of
     * the page whose layer failed.
     */
    "react:layer:error": {
      error: Error;
      route?: string;
      state: ReactRouterState;
    };
    // -----------------------------------------------------------------------------------------------------------------
    // SPECIFIC: Route transitions
    /**
     * Fires when a route transition is starting.
     */
    "react:transition:begin": {
      previous: ReactRouterState;
      state: ReactRouterState;
    };
    /**
     * The first layer of a navigation that will not be the page on screen,
     * announced before its loader runs. `index` is the `NestedView` it lands
     * in, `loading` what the page declared, and `delay` how long to wait
     * before showing it. Never on a query change, an invalidation or a first
     * screen, where the page stays or there is none.
     */
    "react:layer:requested": {
      index: number;
      loading?: ComponentType;
      delay: number;
    };
    /**
     * Fires when a route transition has succeeded.
     */
    "react:transition:success": {
      state: ReactRouterState;
    };
    /**
     * Fires when a route transition has failed.
     */
    "react:transition:error": {
      state: ReactRouterState;
      error: Error;
    };
    /**
     * Fires when a route transition has completed, regardless of success or failure.
     */
    "react:transition:end": {
      state: ReactRouterState;
    };
    /**
     * Fires once the views of a navigation are in the DOM. They commit in a
     * transition, so this comes after `react:transition:end`, which only says
     * the router has decided.
     */
    "react:transition:committed": {
      state: ReactRouterState;
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Provides declarative routing with the `$page` primitive for building type-safe React routes.
 *
 * This module enables:
 * - URL pattern matching with parameters (e.g., `/users/:id`)
 * - Nested routing with parent-child relationships
 * - Type-safe URL parameter and query string validation
 * - Server-side data fetching with the `loader` function
 * - Lazy loading and code splitting
 * - View transitions and error handling
 *
 * @see {@link $page}
 * @module alepha.react.router
 */
export const AlephaReactRouter = $module({
  name: "alepha.react.router",
  primitives: [$page],
  services: [
    ReactDomServerProvider,
    ReactPageProvider,
    ReactPageService,
    ReactPreloadProvider,
    ReactRouter,
    ReactViewTransition,
    ReactPrefetchCache,
    ReactDeferred,
    ReactServerErrorProvider,
    ReactSsrRenderer,
    ReactAnonymousCacheService,
    ReactSsrRequestHandler,
    ReactSsrTestRenderer,
    ReactServerProvider,
    ReactServerTemplateProvider,
    ReactPageCacheProvider,
    RouterLocaleProvider,
    SSRManifestProvider,
    ReactPageServerService,
    ReactRuntimeRules,
  ],
  register: (alepha) =>
    alepha
      .with(AlephaReact)
      .with(AlephaReactHead)
      .with(AlephaDateTime)
      .with(AlephaServer)
      .with(AlephaServerEtag)
      .with(AlephaServerLinks)
      .with({
        provide: ReactPageService,
        use: ReactPageServerService,
      })
      .with(SSRManifestProvider)
      .with(AlephaBackground)
      .with(AlephaCache)
      .with(ReactPageCacheProvider)
      .with(ReactServerTemplateProvider)
      .with(ReactPreloadProvider)
      .with(ReactSsrRenderer)
      .with(ReactAnonymousCacheService)
      .with(ReactSsrRequestHandler)
      .with(ReactSsrTestRenderer)
      .with(ReactServerProvider)
      .with(ReactServerErrorProvider)
      .with(RouterLocaleProvider)
      .with(ReactPageProvider)
      .with(ReactRuntimeRules)
      .with(ReactRouter),
});
