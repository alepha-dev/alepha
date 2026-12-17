import type { PrimitiveSide, RuntimeRuleOverrides } from "alepha";
import {
  $inject,
  AlephaError,
  type Async,
  createPrimitive,
  type Infer,
  type Middleware,
  Primitive,
  type ZType,
} from "alepha";
import type { DurationLike } from "alepha/datetime";
import { KIND, OPTIONS } from "alepha/internal";
import type { Head } from "alepha/react/head";
import type { ServerRequest } from "alepha/server";
import type { ComponentType, FC, ReactNode } from "react";

import { PAGE_PRELOAD_KEY } from "../constants/PAGE_PRELOAD_KEY.ts";
import type { Redirection } from "../errors/Redirection.ts";
import type { ReactRouterState } from "../providers/ReactPageProvider.ts";
import { ReactPageService } from "../services/ReactPageService.ts";

/**
 * Main primitive for defining a React route in the application.
 *
 * The $page primitive is the core building block for creating type-safe, SSR-enabled React routes.
 * It provides a declarative way to define pages with powerful features:
 *
 * **Routing & Navigation**
 * - URL pattern matching with parameters (e.g., `/users/:id`)
 * - Nested routing with parent-child relationships
 * - Type-safe URL parameter and query string validation
 * - A page REMOUNTS when its params change (`/users/1` to `/users/2`), and
 *   the layouts above it keep their state; a query-only change or
 *   `router.invalidate()` re-runs the loader without remounting. State that
 *   must survive a param change belongs in the parent layout.
 *
 * **Data Loading**
 * - Server-side data fetching with the `loader` function
 * - Automatic serialization and hydration for SSR
 * - Access to request context, URL params, and parent data
 *
 * **Component Loading**
 * - Direct component rendering or lazy loading for code splitting
 * - Client-only rendering when browser APIs are needed
 * - Automatic fallback handling during hydration
 *
 * **Performance Optimization**
 * - Static generation for pre-rendered pages at build time
 * - Automatic page cache: a page that reads nothing about its visitor is
 *   cached for everyone, signed in or not (see the `cache` option)
 * - Code splitting through lazy component loading
 *
 * **Error Handling**
 * - Custom error handlers with support for redirects
 * - Hierarchical error handling (child → parent)
 * - HTTP status code handling (404, 401, etc.)
 *
 * **Extending a page from another module**
 * - `page.override({ ... })` replaces options of a page you did not write
 *   (its `component`, `lazy`, `loader`, `head`), before the app starts: a
 *   shallow merge, so every option you leave out stays as declared
 * - `parent` on your page puts it under a page of another router, and
 *   `children` on your layout adopts another router's pages
 * - See the guide "Extending a Module"
 *
 * @example Replacing the component of a page declared by a package
 * ```typescript
 * const alepha = Alepha.create().with(CrmModule);
 *
 * alepha.inject(CrmRouter).clients.override({
 *   lazy: () => import("./AcmeClients.tsx"),
 * });
 * ```
 *
 * @example Simple page with data fetching
 * ```typescript
 * const userProfile = $page({
 *   path: "/users/:id",
 *   schema: {
 *     params: z.object({ id: z.integer() }),
 *     query: z.object({ tab: z.text().optional() })
 *   },
 *   loader: async ({ params }) => {
 *     const user = await userApi.getUser(params.id);
 *     return { user };
 *   },
 *   lazy: () => import("./UserProfile.tsx")
 * });
 * ```
 *
 * @example Nested routing with error handling
 * ```typescript
 * const projectSection = $page({
 *   path: "/projects/:id",
 *   children: () => [projectBoard, projectSettings],
 *   loader: async ({ params }) => {
 *     const project = await projectApi.get(params.id);
 *     return { project };
 *   },
 *   errorHandler: (error) => {
 *     if (isHttpError(error, 404)) {
 *       return <ProjectNotFound />;
 *     }
 *   }
 * });
 * ```
 *
 * @example Static generation
 * ```typescript
 * const blogPost = $page({
 *   path: "/blog/:slug",
 *   static: {
 *     entries: posts.map(p => ({ params: { slug: p.slug } }))
 *   },
 *   loader: async ({ params }) => {
 *     const post = await loadPost(params.slug);
 *     return { post };
 *   }
 * });
 * ```
 */
export const $page = <
  TConfig extends PageConfigSchema = PageConfigSchema,
  TProps extends object = TPropsDefault,
  TPropsParent extends object = TPropsParentDefault,
  TName extends string = string,
>(
  options: PagePrimitiveOptions<TConfig, TProps, TPropsParent, TName>,
): PagePrimitive<TConfig, TProps, TPropsParent, TName> => {
  return createPrimitive(
    PagePrimitive<TConfig, TProps, TPropsParent, TName>,
    options,
  );
};

// ---------------------------------------------------------------------------------------------------------------------

export interface PagePrimitiveOptions<
  TConfig extends PageConfigSchema = PageConfigSchema,
  TProps extends object = TPropsDefault,
  TPropsParent extends object = TPropsParentDefault,
  TName extends string = string,
> {
  /**
   * Identifier name for the page. Must be unique.
   *
   * @default Primitive key
   */
  name?: TName;

  /**
   * Add a pathname to the page.
   *
   * Pathname can contain parameters, like `/post/:slug`.
   *
   * @default ""
   */
  path?: string;

  /**
   * Add an input schema to define:
   * - `params`: parameters from the pathname.
   * - `query`: query parameters from the URL.
   */
  schema?: TConfig;

  /**
   * Middleware to apply to the loader function.
   * Works the same as `use` on `$action` and `$job`. A `$cache` here is
   * refused: the page cache is automatic (see `cache`).
   *
   * @example
   * ```ts
   * dashboard = $page({
   *   use: [$secure()],
   *   loader: async ({ params }) => this.dashboardService.getData(),
   *   lazy: () => import("./Dashboard.tsx"),
   * });
   * ```
   */
  use?: Middleware[];

  /**
   * Load data before rendering the page.
   *
   * This function receives
   * - the request context (params, query, etc.)
   * - the parent props (if page has a parent)
   *
   * > In SSR, the returned data will be serialized and sent to the client, then reused during the client-side hydration.
   *
   * A promise at the top level of the result is deferred: it is not awaited,
   * the page paints at once and reads it with `use()` inside a `<Suspense>`,
   * and on a server render it streams into that boundary. A rejection reaches
   * the nearest `errorHandler`. Such a page is never stored in the page cache.
   *
   * Loader can be stopped by throwing an error, which will be handled by the `errorHandler` function.
   * It's common to throw a `NotFoundError` to display a 404 page.
   *
   * A `Redirection` can be thrown to redirect the user to another page.
   */
  loader?: (context: PageLoader<TConfig, TPropsParent>) => Async<TProps>;

  /**
   * Declare the `loader` free of side effects, so a prefetch may run it.
   *
   * On a prefetch (a link's `prefetch`, or `router.prefetch`) the router runs
   * the layers the target would not reuse, and keeps the result for the
   * navigation that follows, for 30 seconds. It runs only if EVERY one of those
   * layers has a loader marked this way, or none: a loader that writes atoms
   * must not run on a hover, and a target with one simply prefetches its code.
   * A `use` guard runs as on a navigation, and a denial or a failure is dropped.
   *
   * @default false
   */
  prefetch?: boolean;

  /**
   * Default props to pass to the component when rendering the page.
   *
   * Props returned by the `loader` will override these default props.
   */
  props?: () => Partial<TProps>;

  /**
   * The component to render when the page is loaded.
   *
   * If `lazy` is defined, this will be ignored.
   * Prefer using `lazy` to improve the initial loading time.
   */
  component?: FC<TProps & TPropsParent>;

  /**
   * Lazy load the component when the page is loaded.
   *
   * It's recommended to use this for components to improve the initial loading time
   * and enable code-splitting.
   */
  lazy?: () => Promise<{ default: FC<TProps & TPropsParent> }>;

  /**
   * Shown in this page's slot when a navigation to it takes longer than 200 ms
   * (`reactPageOptions.loadingDelay`), with the layouts above it staying in
   * place. A page without one uses its nearest parent's.
   *
   * A plain component, never lazy: a skeleton that has to be fetched is not
   * instant. It lands in the static graph, so keep it light.
   *
   * It only replaces a page for another page. A query change or
   * `router.invalidate` keeps the page on screen. The URL does not move early:
   * the address bar stays on the old page until the new one is ready.
   *
   * It is also the page's `<Suspense>` fallback.
   *
   * ```ts
   * invoices = $page({
   *   path: "/invoices",
   *   loading: () => <TableSkeleton />,
   *   lazy: () => import("./Invoices.tsx"),
   * });
   * ```
   */
  loading?: ComponentType;

  /**
   * Open this page as an overlay over another one, on an in-app navigation
   * from it: one URL, two presentations. A reload, a shared link or a
   * navigation from anywhere else renders the page in full, which is what
   * makes the overlay's URL safe to share.
   *
   * `component` (or `lazy`) replaces the page's own and receives its loader
   * props. The page behind stays mounted and is not re-fetched, and
   * `useRouterState()` keeps describing it: the overlay is in `state.overlay`.
   * Close it with `useOverlay().close()`, which goes back through history.
   *
   * ```ts
   * board = $page({ path: "/board", lazy: () => import("./Board.tsx") });
   *
   * card = $page({
   *   path: "/cards/:id",
   *   loader: ({ params }) => this.api.card(params),
   *   lazy: () => import("./CardPage.tsx"),
   *   overlay: {
   *     over: () => [this.board],
   *     lazy: () => import("./CardSheet.tsx"),
   *   },
   * });
   * ```
   */
  overlay?: PageOverlay<TProps & TPropsParent>;

  /**
   * Attach child pages to create nested routes, adopting them as children of
   * this page.
   *
   * Use this when you want a parent to own children it cannot modify, most
   * notably pages that come from an injected router in another package, whose
   * `$page` definitions are frozen and cannot declare `parent` themselves.
   *
   * ```ts
   * layout = $page({
   *   path: "/app",
   *   children: () => [
   *     this.productRouter.catalogPage,  // from $inject(ProductRouter)
   *     this.productRouter.checkoutPage,
   *   ],
   * });
   * ```
   *
   * Use a thunk (`() => [...]`) when the children are defined later in the
   * same class.
   *
   * **Declare each edge from one side only.** If a child already sets
   * `parent: thisPage`, do NOT also add it to `children`: the link is
   * already established, and declaring it on both sides creates a TypeScript
   * circular dependency between the two class fields (each references the
   * other before it is initialised).
   */
  children?: Array<PagePrimitive> | (() => Array<PagePrimitive>);

  /**
   * Define a parent page for nested routing.
   *
   * Use this when you own the child page and can edit its definition: it is
   * the simplest way to nest routes and reads top-down. For pages you do NOT
   * own (e.g. pages exposed by an injected router from another package), let
   * the parent adopt them via its `children` option instead.
   *
   * **Declare each edge from one side only.** If you set `parent` here, do
   * NOT also add this page to the parent's `children` array: the link is
   * already established, and declaring it on both sides creates a TypeScript
   * circular dependency between the two class fields.
   */
  parent?: PagePrimitive<PageConfigSchema, TPropsParent, any>;

  /**
   * Serve this page in development only.
   *
   * Under `alepha dev` and in tests the page registers and renders as usual.
   * In production it is dropped, with every page nested under it: its path
   * answers 404, and it appears in no navigation, sitemap or prerendered
   * output.
   *
   * Written as the literal `devOnly: true`, the production build also strips
   * its `lazy`, `component`, `loading` and `overlay`, so no chunk is emitted
   * for it and the preload table needs no `allowUnresolved` entry. A computed
   * value still keeps the page out of the routes, but its code ships.
   */
  devOnly?: boolean;

  /**
   * UI-affordance predicate for this page's navigation entry - **NOT security**.
   * For real access control, gate the route with `use: [$secure({ permissions })]`
   * (server-enforced); `can` is only consulted by navigation surfaces (sidebar,
   * breadcrumbs, command palette), never by the router.
   *
   * Receives a `{ has }` context (a permission probe equivalent to
   * `useAuth().has`) so it can express arbitrary access logic, including
   * OR-of-permissions, which `nav.permission` (AND) cannot.
   *
   * - `true` (or omitted) → nav entry visible and enabled.
   * - `"disabled"` → visible but disabled (greyed, e.g. insufficient role / paywalled).
   * - `false` → hidden.
   *
   * For the common "needs these permissions" case, prefer the declarative
   * {@link PageNav.permission} instead.
   */
  can?: (ctx: PageCanContext) => boolean | "disabled";

  /**
   * Navigation metadata - declares this page's presence in navigation
   * surfaces: the sidebar, the breadcrumb trail, and a command palette
   * (Spotlight). A page WITHOUT `nav` is route-only (reachable by URL but not
   * listed).
   *
   * `$page` is pure React, so `label` / `icon` / `description` / `badge` accept
   * `ReactNode` (pass `<Users />` directly).
   *
   * Visibility is UI-only (NOT security: gate the route with `use: [$secure(...)]`):
   * an entry is hidden when `nav.hidden`, when `nav.permission` is set and not
   * fully granted, or when `can()` returns `false`; it renders disabled when
   * `can()` returns `"disabled"`.
   */
  nav?: PageNav;

  /**
   * Catch any error from the `loader` function or during `rendering`.
   *
   * Expected to return one of the following:
   * - a ReactNode to render an error page
   * - a Redirection to redirect the user
   * - undefined to let the error propagate
   *
   * A page with no handler inherits the nearest parent's. With none in the
   * chain, or when every one returns `undefined`, the router renders its
   * built-in error view in the layer that failed.
   *
   * @example Catch a 404 from API and render a custom not found component:
   * ```ts
   * loader: async ({ params, query }) => {
   *    api.fetch("/api/resource", { params, query });
   * },
   * errorHandler: (error, context) => {
   *   if (isHttpError(error, 404)) {
   *     return <ResourceNotFound />;
   *   }
   * }
   * ```
   *
   * @example Catch an 401 error and redirect the user to the login page:
   * ```ts
   * loader: async ({ params, query }) => {
   *   // but the user is not authenticated
   *   api.fetch("/api/resource", { params, query });
   * },
   * errorHandler: (error, context) => {
   *   if (isHttpError(error, 401)) {
   *     // throwing a Redirection is also valid!
   *     return new Redirection({ redirect: "/login" });
   *   }
   * }
   * ```
   */
  errorHandler?: ErrorHandler;

  /**
   * This page's exceptions to the runtime rules, by rule: a wider limit, or
   * the rule turned off, each with the reason it is needed. Applies to the
   * server render of this page (its loaders, its shell), not to its parent's.
   *
   * ```ts
   * rules: {
   *   "request.slow-page": { limit: 3000, reason: "renders the yearly report" },
   * }
   * ```
   */
  rules?: RuntimeRuleOverrides;

  /**
   * If true, the page will be considered as a static page, immutable and cacheable.
   * Replace boolean by an object to define static entries. (e.g. list of params/query)
   *
   * Browser-side: it only works with the build pipeline, which can pre-render the page at build time.
   *
   * Server-side: the page goes through the automatic page cache like any
   * other (see `cache`), and lives there until the next deploy whether or not
   * it has a loader.
   */
  static?:
    | boolean
    | {
        entries?: Array<Partial<PageRequestConfig<TConfig>>>;
      };

  /**
   * The automatic page cache, for this page. (server only)
   *
   * Every page whose render reads nothing about its visitor is cached with no
   * option: the framework records what a render reads (the user, a cookie,
   * the raw request, a remote call carrying the visitor's credential) and
   * caches only the pages that read none of it, keyed by build, page,
   * params, declared query and language. A signed-in visitor gets the shared
   * page followed by their own private hydration script.
   *
   * - Omitted: a page with no loader in its layer chain is kept until the
   *   next deploy, one with a loader for 60 seconds.
   * - `{ ttl }`: this lifetime instead.
   * - `false`: never cached, for a page whose content must be fresh on every
   *   request (a payment status, a live counter).
   *
   * A personal page is never cached, whatever this says. A raw `$cache` in
   * `use` is refused: it would store the whole document, the visitor's
   * private state included.
   */
  cache?: false | PageCacheOptions;

  /**
   * Enable or disable server-side rendering for this page.
   *
   * - `true` (default): the page component is rendered on the server and
   *   hydrated on the client.
   * - `false`: the loader still runs on the server (so data is preloaded and
   *   serialized for hydration), but the component is rendered only on the
   *   client. The server emits no HTML for this page.
   *
   * **Decided at the leaf, inherited as default by descendants.**
   *
   * The effective value is determined by the matched leaf page: walk up the
   * parent chain and use the nearest explicit `ssr` value. Setting
   * `ssr: false` on a parent therefore acts as the default for its children;
   * a child can override with `ssr: true`.
   *
   * Skipping rendering while keeping the loader is the recommended strategy
   * for CPU-constrained server environments (e.g. Cloudflare Workers) and
   * heavy admin/dashboard views where SSR provides little SEO value.
   *
   * @example
   * ```ts
   * root  = $page({ ssr: false });               // default for children
   * home  = $page({ parent: root, ssr: true });  // overrides → SSR
   * about = $page({ parent: root });             // inherits  → no SSR
   * ```
   *
   * @default true
   */
  ssr?: boolean;

  /**
   * Buffer the HTML instead of streaming it, so the page can choose its status
   * code. (server only)
   *
   * By default a page is streamed with an early `<head>` flush: the head leaves
   * before the loader has run, which is what makes the first paint fast. The cost
   * is that the HTTP status is already committed by then: `onServerResponse` runs
   * before the loader, so it cannot know what the loader found, and a page whose
   * existence depends on data has no way to answer 404. A missing product
   * rendered the error boundary with a 200, which a crawler indexes as a real
   * page.
   *
   * With `stream: false` the page renders to a string first and only then
   * replies, so `onServerResponse` sees the finished render and can set
   * `reply.status`.
   *
   * Use it for the handful of routes that can legitimately not exist: a product,
   * an article, a profile. Leave it alone everywhere else: buffering delays the
   * first byte by the whole render.
   *
   * ```ts
   * product = $page({
   *   path: "/product/:slug",
   *   stream: false,
   *   loader: async ({ params }) => {
   *     const product = await api.find(params.slug);
   *     if (!product) throw new NotFoundError("No such product");
   *     return { product };
   *   },
   *   onServerResponse: ({ reply }) => { ... },
   * });
   * ```
   *
   * @default true
   */
  stream?: boolean;

  /**
   * Called before the server response is sent to the client. (server only)
   *
   * Runs *before* the loader on a streamed page, and *after* the render on one
   * with `stream: false`, which is the only way it can react to what the loader
   * found. See {@link stream}.
   */
  onServerResponse?: (request: ServerRequest) => unknown;

  /**
   * Called when user enters the page. (browser only)
   *
   * Useful for browser-only side effects like analytics, scroll management,
   * or focus handling that don't need to return data to the component.
   *
   * @example
   * ```ts
   * onEnter: () => {
   *   analytics.trackPageView("/dashboard");
   *   window.scrollTo(0, 0);
   * }
   * ```
   */
  onEnter?: () => void;

  /**
   * Called when user leaves the page. (browser only)
   */
  onLeave?: () => void;

  /**
   * Animate this page's slot when a navigation commits, with a view
   * transition. The rest of the document does not move, and a browser without
   * the API swaps instantly.
   *
   * Values are CSS class names, which your CSS targets through
   * `::view-transition-old(.name)` for a page leaving and
   * `::view-transition-new(.name)` for a page arriving. A string is `enter`
   * and `exit`; `update` is a change inside a page that stays, a query change
   * for example, and only runs when asked for.
   *
   * `prefers-reduced-motion`, and a back gesture the browser already animated,
   * turn it off.
   *
   * @example One class for both directions
   * ```ts
   * viewTransition: "fade"
   * ```
   *
   * CSS example:
   * ```css
   * ::view-transition-old(.fade) { animation: 200ms ease-in both fadeOut; }
   * ::view-transition-new(.fade) { animation: 200ms ease-out both fadeIn; }
   * ```
   *
   * @example Only the way in
   * ```ts
   * viewTransition: { enter: "fade" }
   * ```
   *
   * @example From the target of the navigation
   * ```ts
   * viewTransition: ({ url }) =>
   *   url.pathname === "/checkout" ? { exit: "slide-left" } : undefined
   * ```
   *
   * @example From where it comes from, and which way history moved
   * ```ts
   * viewTransition: (to, { from, direction }) =>
   *   direction === "back" ? "slide-right" : "slide-left"
   * ```
   */
  viewTransition?: PageViewTransition;

  /**
   * Head configuration for the page (title, meta tags, etc.).
   *
   * Can be a static object or a function that receives resolved props.
   *
   * @example Static head
   * ```ts
   * head: {
   *   title: "My Page",
   *   description: "Page description",
   * }
   * ```
   *
   * @example Dynamic head based on props
   * ```ts
   * head: (props) => ({
   *   title: props.user.name,
   *   description: `Profile of ${props.user.name}`,
   * })
   * ```
   */
  head?: Head | ((props: TProps, previous?: Head) => Head);

  /**
   * Redirect to another path when this page is matched.
   *
   * This is a shorthand for throwing a `Redirection` in the loader.
   * The redirect is performed before any loader or component rendering.
   *
   * @example
   * ```ts
   * home = $page({
   *   path: "/",
   *   redirect: "/dashboard",
   * });
   * ```
   */
  redirect?: string;

  /**
   * Label for the page, used for navigation menus or breadcrumbs.
   *
   * This is optional and can be used by the application to display a user-friendly name for the page.
   * It has no functional impact on routing or rendering.
   */
  label?: string;

  /**
   * Source path for SSR module preloading.
   *
   * This is automatically injected by the viteAlephaPreload plugin.
   * It maps to the source file path used in Vite's SSR manifest.
   *
   * @internal
   */
  [PAGE_PRELOAD_KEY]?: string;
}

// ---------------------------------------------------------------------------------------------------------------------

export class PagePrimitive<
  TConfig extends PageConfigSchema = PageConfigSchema,
  TProps extends object = TPropsDefault,
  TPropsParent extends object = TPropsParentDefault,
  TName extends string = string,
> extends Primitive<
  PagePrimitiveOptions<TConfig, TProps, TPropsParent, TName>
> {
  /**
   * `table` for the pure controller rule: a page is served on request,
   * matched by the page router.
   */
  public static override readonly side: PrimitiveSide = "table";

  protected readonly reactPageService = $inject(ReactPageService);

  protected onInit() {
    // A page `$cache` stored the whole document, the visitor's private
    // hydration state included: one visitor's identity served to the next
    // (#Q2643). The automatic page cache replaces it (#E78).
    if (this.options.use?.some((m) => m[OPTIONS]?.name === "$cache")) {
      throw new AlephaError(
        `Page "${this.name}" uses $cache in \`use\`. A page is cached automatically when ` +
          "its render reads nothing personal; set `cache: { ttl }` for another lifetime, " +
          "`cache: false` to opt out, or put $cache on the data the loader reads.",
      );
    }

    this.deriveCanFromGuards();
  }

  /**
   * Give a guarded page a `can` predicate so navigation surfaces hide it.
   *
   * A page gated with `use: [$secure({ permissions })]` is already refused at
   * the router, but the sidebar, breadcrumbs and command palette read `can`,
   * so without one the entry stayed visible and led straight to a redirect or a
   * 403. Declaring the permissions twice (once to guard, once to hide) is the
   * kind of duplication that drifts, so derive the second from the first.
   *
   * Read structurally off `MiddlewareMetadata` rather than by importing
   * `SecureOptions`: `alepha/react/router` must not depend on
   * `alepha/security`. The `$secure` name match is the price of that direction.
   *
   * An explicit `can` always wins: this only fills a gap, and `false` from a
   * hand-written predicate must never be widened by a derived one.
   */
  protected deriveCanFromGuards(): void {
    if (this.options.can) {
      return;
    }

    const required: string[] = [];

    for (const middleware of this.options.use ?? []) {
      const metadata = middleware[OPTIONS];
      if (metadata?.name !== "$secure") {
        continue;
      }

      const permissions = (
        metadata.options as
          | { permissions?: Array<string | { name: string }> }
          | undefined
      )?.permissions;

      for (const permission of permissions ?? []) {
        required.push(
          typeof permission === "string" ? permission : permission.name,
        );
      }
    }

    if (!required.length) {
      return;
    }

    // AND, matching how `$secure` and `nav.permission` both read a list.
    this.options.can = ({ has }) => required.every((it) => has(it));
  }

  public get name(): string {
    return this.options.name ?? this.config.propertyKey;
  }

  /**
   * For testing or build purposes.
   *
   * This will render the page (HTML layout included or not) and return the HTML + context.
   * Only valid for server-side rendering, it will throw an error if called on the client-side.
   */
  public async render(
    options?: PagePrimitiveRenderOptions,
  ): Promise<PagePrimitiveRenderResult> {
    return this.reactPageService.render(this.name, options);
  }

  /**
   * Purge this page from the automatic page cache (server only): every
   * entry, or with `params` (the page's full param set) the entries of those
   * params, in every query and every language. Call it from the handler that
   * changed what the page shows, or declare `cache.invalidatedBy` instead.
   */
  public async invalidate(params?: Record<string, unknown>): Promise<void> {
    await this.reactPageService.invalidate(this.name, params);
  }

  /**
   * Request this page from the running server over HTTP, at its full path
   * with `options.params` and `options.query` filled in. The server's own
   * routing answers, middlewares and page cache included.
   */
  public async fetch(options?: PagePrimitiveRenderOptions): Promise<{
    html: string;
    response: Response;
  }> {
    return this.reactPageService.fetch(this.name, options);
  }
}

$page[KIND] = PagePrimitive;

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Options of the automatic page cache for one page. See `$page`'s `cache`.
 */
export interface PageCacheOptions {
  /**
   * How long an entry lives, instead of the default (until the next deploy
   * for a page without a loader, 60 seconds for one with a loader).
   */
  ttl?: DurationLike;

  /**
   * The writes that make this page stale, purged as soon as one succeeds,
   * whether the action is called over HTTP or in process.
   *
   * Declared on the page rather than on the action: the writing action often
   * lives in a package that cannot know the app's pages, while the page can
   * always name the action. Without `params`, every entry of the page is
   * purged; with it, the entries of those params (every query, every
   * language). `params` must return the page's full param set.
   *
   * ```ts
   * product = $page({
   *   path: "/product/:slug",
   *   cache: {
   *     ttl: [1, "hour"],
   *     invalidatedBy: [
   *       { action: "productUpdate", params: ({ result }) => ({ slug: result.slug }) },
   *     ],
   *   },
   * });
   * ```
   */
  invalidatedBy?: PageInvalidation[];
}

/**
 * One write that makes a page stale. See `PageCacheOptions.invalidatedBy`.
 */
export interface PageInvalidation {
  /**
   * The action, or its name. A name keeps a server controller out of a page
   * module the browser loads.
   */
  action: string | { name: string };

  /**
   * The params of the entries to purge, from the call. Omitted: the whole
   * page.
   */
  params?: (event: PageInvalidationEvent) => Record<string, unknown>;
}

/**
 * What a successful write hands to `PageInvalidation.params`.
 */
export interface PageInvalidationEvent {
  /**
   * The action's response.
   */
  result: any;
  params: Record<string, any>;
  query: Record<string, any>;
  body: any;
}

/**
 * Context passed to {@link PagePrimitiveOptions.can}: a permission probe
 * (equivalent to `useAuth().has`) supplied by the navigation builder.
 */
export interface PageCanContext {
  has: (permission: string) => boolean;
}

/**
 * Navigation metadata for a page, see {@link PagePrimitiveOptions.nav}.
 * Consumed by the sidebar, breadcrumbs and the command palette, all derived
 * from the route tree (no separate nav list).
 */
export interface PageNav {
  /**
   * Label for nav surfaces. Falls back to the page's `label`, then `head.title`.
   */
  label?: ReactNode;
  /**
   * Leading icon: a React element, e.g. `icon: <Users />`.
   */
  icon?: ReactNode;
  /**
   * Section the entry belongs to: sidebar group heading + command-palette section.
   */
  group?: string;
  /**
   * Sort order within the group (ascending).
   */
  order?: number;
  /**
   * Permission(s) required to SEE the entry: a single string or an array
   * (ALL required, matching `$secure({ permissions })`). UI gate only; the
   * real route gate is `use: [$secure(...)]`. For OR / custom logic use `can`.
   */
  permission?: string | string[];
  /**
   * Extra search terms for the command palette (synonyms / aliases beyond the label).
   */
  keywords?: string[];
  /**
   * Short description: command-palette subtitle / sidebar tooltip.
   */
  description?: ReactNode;
  /**
   * Trailing badge (unread count, "New", …) for the sidebar entry.
   */
  badge?: ReactNode;
  /**
   * Keep the route but exclude it from nav surfaces (e.g. a `/users/:id` detail page).
   */
  hidden?: boolean;
}

export type ErrorHandler = (
  error: Error,
  state: ReactRouterState,
) => ReactNode | Redirection | undefined;

export interface PageConfigSchema {
  query?: ZType;
  params?: ZType;
}

export type TPropsDefault = any;

export type TPropsParentDefault = {};

export interface PagePrimitiveRenderOptions {
  params?: Record<string, string>;
  query?: Record<string, string>;

  /**
   * If true, the whole HTML document is returned.
   * If false, only the page content: what React rendered, inside the root.
   *
   * @default false
   */
  html?: boolean;
  hydration?: boolean;
}

export interface PagePrimitiveRenderResult {
  html: string;
  state: ReactRouterState;
  redirect?: string;
}

export interface PageRequestConfig<
  TConfig extends PageConfigSchema = PageConfigSchema,
> {
  params: TConfig["params"] extends ZType
    ? Infer<TConfig["params"]>
    : Record<string, string>;

  query: TConfig["query"] extends ZType
    ? Infer<TConfig["query"]>
    : Record<string, string>;
}

export type PageLoader<
  TConfig extends PageConfigSchema = PageConfigSchema,
  TPropsParent extends object = TPropsParentDefault,
> = PageRequestConfig<TConfig> &
  TPropsParent &
  Omit<ReactRouterState, "layers" | "onError">;

/**
 * How a page opens over another one. See `$page`'s `overlay`.
 */
export interface PageOverlay<TProps = any> {
  /**
   * The pages it opens over. From any other page, it is a full page.
   */
  over: () => Array<PagePrimitive<any, any, any>>;

  /**
   * What renders instead of the page's component, with the same props.
   */
  component?: FC<TProps>;

  lazy?: () => Promise<{ default: FC<TProps> }>;
}

export type PageViewTransition =
  | PageViewTransitionObject
  | ((
      state: ReactRouterState,
      navigation: PageViewTransitionNavigation,
    ) => PageViewTransitionObject | undefined);

/**
 * What a `viewTransition` function is told about the navigation, beside its
 * target.
 */
export interface PageViewTransitionNavigation {
  /**
   * What was on screen when the navigation started. Absent on the first
   * render, which has nothing behind it.
   */
  from?: ReactRouterState;

  /**
   * How the navigation was started: `push` for a link or `router.push`,
   * `replace` for one that keeps the history entry, `back` and `forward` for
   * a move through history, the browser's buttons included.
   */
  direction: PageViewTransitionDirection;
}

export type PageViewTransitionDirection =
  | "push"
  | "replace"
  | "back"
  | "forward";

type PageViewTransitionObject =
  | string
  | {
      enter?: string;
      exit?: string;
      update?: string;
    };
