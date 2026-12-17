import { join } from "node:path";

import {
  $atom,
  $hook,
  $inject,
  $store,
  Alepha,
  AlephaError,
  type Infer,
  type Middleware,
  PipelineHandler,
  RuntimeRulesProvider,
  ReadRecorder,
  TimeoutError,
  z,
} from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { ServerHeadProvider, type SimpleHead } from "alepha/react/head";
import {
  type ServerHandler,
  ServerReply,
  ServerHelmetProvider,
  type ServerRequest,
  type ServerRequestData,
  ServerRouterProvider,
} from "alepha/server";
import { ServerLinksProvider } from "alepha/server/links";
import {
  EmbeddedStaticFileSource,
  ServerStaticProvider,
  type StaticFileSource,
  staticEmbeddedAtom,
} from "alepha/server/static";
import { FileSystemProvider } from "alepha/system";
import { Tracer } from "alepha/tracing";

import { PAGE_ROUTE, type PageServerRoute } from "../constants/PAGE_ROUTE.ts";
import { Redirection } from "../errors/Redirection.ts";
import {
  $page,
  type PagePrimitiveRenderOptions,
  type PagePrimitiveRenderResult,
} from "../primitives/$page.ts";
import { ReactDeferred } from "../services/ReactDeferred.ts";
import { ReactDomServerProvider } from "./ReactDomServerProvider.ts";
import {
  type PageCacheEntry,
  PageCacheSink,
  ReactPageCacheProvider,
} from "./ReactPageCacheProvider.ts";
import {
  type PageRoute,
  ReactPageProvider,
  type ReactRouterState,
  reactPageOptions,
} from "./ReactPageProvider.ts";
import { ReactServerTemplateProvider } from "./ReactServerTemplateProvider.ts";
import { RouterLocaleProvider } from "./RouterLocaleProvider.ts";
import { SSRManifestProvider } from "./SSRManifestProvider.ts";

/**
 * React server provider responsible for SSR and static file serving.
 *
 * Coordinates between:
 * - ReactPageProvider: Page routing and layer resolution
 * - ReactServerTemplateProvider: HTML template parsing and streaming
 * - ServerHeadProvider: Head content management
 * - SSRManifestProvider: Module preload link collection
 *
 * Uses `react-dom/server` under the hood.
 */
export class ReactServerProvider {
  public static readonly id: string = "alepha.react.ReactServerProvider";
  /**
   * SSR response headers - pre-allocated to avoid object creation per request.
   */
  protected readonly SSR_HEADERS = {
    "content-type": "text/html",
    "cache-control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    pragma: "no-cache",
    expires: "0",
  } as const;

  protected readonly fs = $inject(FileSystemProvider);
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly pageApi = $inject(ReactPageProvider);
  protected readonly templateProvider = $inject(ReactServerTemplateProvider);
  protected readonly serverHeadProvider = $inject(ServerHeadProvider);
  protected readonly serverStaticProvider = $inject(ServerStaticProvider);
  protected readonly serverRouterProvider = $inject(ServerRouterProvider);
  protected readonly ssrManifestProvider = $inject(SSRManifestProvider);
  protected readonly localeProvider = $inject(RouterLocaleProvider);
  protected readonly tracer = $inject(Tracer);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly reactDomServer = $inject(ReactDomServerProvider);
  protected readonly pageCache = $inject(ReactPageCacheProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly deferred = $inject(ReactDeferred);
  protected readonly helmet = $inject(ServerHelmetProvider);

  /**
   * Cached check for ServerLinksProvider - avoids has() lookup per request.
   */
  protected hasServerLinksProvider = false;

  /**
   * Lazily built handler for the not-found page, reused by every denied
   * navigation. Built on first use rather than at registration: most apps
   * never hit it, and building it eagerly would run `createHandler` for a
   * route that is already registered by the normal loop.
   */
  protected notFoundHandler?: ServerHandler;

  protected readonly options = $store(reactServerOptions);
  protected readonly pageOptions = $store(reactPageOptions);

  /**
   * Configure the React server provider.
   */
  public readonly onConfigure = $hook({
    on: "configure",
    handler: async () => {
      this.registerCspHashes();

      const pages = this.alepha.primitives($page);
      // Page routers a build list let the app declare without creating
      // (#Q3405): their pages are registered on the first page request.
      const deferred = this.pageApi.hasDeclaredPages();

      // A client-rendered page is `$page({ ssr: false })`: there is no switch
      // turning SSR off for the whole app, which used to register no page
      // route at all and answer 404 for every page (#Q3486).
      const ssrEnabled = pages.length > 0 || deferred;

      let root = "";

      // A compiled binary carries its own public/: serve that, even when a
      // public/ directory sits beside it, which can only be a stale one.
      const embedded = this.alepha.store.get(staticEmbeddedAtom);
      const embeddedFiles = embedded?.files ?? {};

      if (Object.keys(embeddedFiles).length > 0 && !this.alepha.isViteDev()) {
        this.log.debug(
          `Using ${Object.keys(embeddedFiles).length} static files embedded in the binary`,
        );
        await this.configureStaticServer(
          "",
          this.createEmbeddedSource(embeddedFiles, embedded?.builtAt ?? 0),
        );
      } else if (!this.alepha.isServerless() && !this.alepha.isViteDev()) {
        // non-serverless mode only -> serve static files from disk
        root = await this.getPublicDirectory();
        if (!root) {
          this.log.warn(
            "Missing static files, static file server will be disabled",
          );
        } else {
          this.log.debug(`Using static files from: ${root}`);
          await this.configureStaticServer(root);
        }
      }

      if (ssrEnabled && deferred) {
        this.registerPagesOnFirstRequest();
        this.log.info(
          "SSR OK (page routers created on the first page request)",
        );
        return;
      }

      if (ssrEnabled) {
        this.registerPages();
        this.log.info("SSR OK");
        return;
      }

      // No page at all: nothing is registered.
      this.log.info("SSR is disabled");
    },
  });

  /**
   * Allow the framework's constant inline scripts under the CSP by their
   * SHA-256: the boot signal of a streamed page, and every inline script of a
   * global `$head` given a literal object (the colour scheme boot of
   * `alepha/react/ui` is one). Computed once, here, never per request.
   *
   * Registered whether the CSP is on or not: helmet sends them only when it
   * is, and an app may turn it on after this hook.
   */
  protected registerCspHashes(): void {
    this.helmet.addCspScriptHash(this.templateProvider.bootSignalScript);
    for (const script of this.serverHeadProvider.constantInlineScripts()) {
      // As it is written, which is what a browser hashes: the template
      // rewrites a literal `</script`.
      this.helmet.addCspScriptHash(
        this.templateProvider.escapeInlineScript(script),
      );
    }
  }

  /**
   * Stands in for every page while the page routers are declared and not
   * created (#Q3405): one `GET /*` placeholder, below every API and static
   * route, so only a page request (or a not-found) reaches it. Its first hit
   * creates the routers, builds the tree and registers the real page routes,
   * whose `/*` replaces it, then answers through them. A cron or an API
   * request never creates a router.
   */
  protected registerPagesOnFirstRequest(): void {
    this.pageApi.onPagesBuilt = () => this.registerPages();
    this.serverRouterProvider.createPlaceholder(
      "GET",
      "/*",
      (request: ServerRequestData) => {
        this.pageApi.ensurePages();
        // Through the real route, with ITS params: this placeholder matched
        // as `/*`, so the request carries `*` and no page param (#Q3855).
        const route = this.serverRouterProvider.matchReplacement(
          "GET",
          request,
        );
        if (!route) {
          throw new AlephaError(
            "The page routers were created and registered no page route",
          );
        }
        return route.handler(request);
      },
    );
  }

  /**
   * Register all pages as server routes.
   */
  protected registerPages(): void {
    // Again here: the page routers are created on the first page request
    // (#Q3405), after `configure`, so a literal `$head` they declare is only
    // known now. Before the first response leaves, so its header has them.
    this.registerCspHashes();

    // Set up early head content (entry assets)
    this.setupEarlyHeadContent();

    // Cache ServerLinksProvider check at startup
    this.hasServerLinksProvider = this.alepha.has(ServerLinksProvider);

    this.registerBrowserEnvRoute();

    for (const page of this.pageApi.getPages()) {
      if (page.component || page.lazy || page.redirect) {
        this.log.debug(`+ ${page.match} -> ${page.name}`);

        // Collect middleware from the entire parent chain + own page.
        // Parent middleware runs first (outermost → innermost). A page
        // `$cache` is refused by `$page` itself: the page cache is automatic.
        const serverMiddleware = this.collectMiddleware(page);

        const rawHandler = this.createHandler(page);
        const handler = this.withStaticFileSkip(
          page,
          this.withReadRecording(
            serverMiddleware.length
              ? this.withGuardDenial(
                  page,
                  new PipelineHandler(rawHandler, serverMiddleware),
                )
              : rawHandler,
          ),
        );

        // Canonical (default-locale) route, served unprefixed.
        this.serverRouterProvider.createRoute(
          this.markAsPage(
            {
              ...page,
              schema: undefined, // schema is handled by the page primitive provider
              // A page's `static` is page-shaped (`{ entries }`) and handled by the
              // page prerender pass: it must not leak into the route's boolean
              // `static` snapshot flag.
              static: undefined,
              method: "GET",
              path: page.match,
              handler,
            },
            page,
          ),
        );

        // Locale-prefixed variants (`/fr/about`, …) point at the SAME handler.
        // The handler reads the active locale back out of the request URL, so
        // no extra route param is needed and matching stays native.
        // Tested explicitly rather than left to `withPrefix`: on an excluded
        // page that returns the path unchanged, so the loop below would
        // re-register `page.match` once per locale: a duplicate route, not a
        // no-op.
        if (
          this.localeProvider.enabled &&
          !this.localeProvider.isExcluded(page.match)
        ) {
          for (const locale of this.localeProvider.prefixedLocales) {
            const prefixedPath = this.localeProvider.withPrefix(
              page.match,
              locale,
            );
            this.log.debug(`+ ${prefixedPath} -> ${page.name} (${locale})`);
            this.serverRouterProvider.createRoute(
              this.markAsPage(
                {
                  ...page,
                  schema: undefined,
                  static: undefined,
                  method: "GET",
                  path: prefixedPath,
                  handler,
                },
                page,
              ),
            );
          }
        }
      }
    }
  }

  /**
   * `GET /config.js`: the `browser: true` keys of the env, as the runtime
   * holds them, for a page that was prerendered at build time and so carries
   * no value of its own (`ReactServerTemplateProvider.browserEnvHead`).
   * Registered only when the app declares such a key. Never cached for long:
   * the file is the environment, and changes with it.
   */
  protected registerBrowserEnvRoute(): void {
    if (this.alepha.browserEnvKeys().length === 0) {
      return;
    }
    this.serverRouterProvider.createRoute({
      method: "GET",
      path: "/config.js",
      handler: (request) => {
        request.reply.headers["content-type"] =
          "text/javascript; charset=utf-8";
        request.reply.headers["cache-control"] =
          "public, max-age=0, must-revalidate";
        return this.browserEnvScript(this.alepha.browserEnv());
      },
    });
  }

  /**
   * The body of a `config.js`: one global holding `values`. The static build
   * writes the same line (`BuildStaticTask`), and so may a host's entrypoint.
   */
  public browserEnvScript(values: Record<string, string>): string {
    return `globalThis.${Alepha.BROWSER_ENV_GLOBAL} = ${JSON.stringify(values).replace(/</g, "\\u003c")};\n`;
  }

  /**
   * Record which `$page` a server route came from.
   *
   * `ReactServerErrorProvider` needs it to reach the page's `errorHandler`
   * when something around the render throws. The spread above already carries
   * the page's fields onto the route, but reading those back would be sniffing;
   * the symbol says it outright, and `createRoute` keeps the same object.
   */
  protected markAsPage<T extends object>(config: T, page: PageRoute): T {
    (config as T & PageServerRoute)[PAGE_ROUTE] = page;
    return config;
  }

  /**
   * Set up early head content with entry assets.
   *
   * This content is sent immediately when streaming starts, before page loaders run,
   * allowing the browser to start downloading entry.js and CSS files early.
   */
  protected setupEarlyHeadContent(override?: SimpleHead): void {
    const globalHead = {
      ...this.serverHeadProvider.resolveGlobalHead(),
      ...override,
    };
    const manifest = this.ssrManifestProvider.getManifest();
    const faviconTag = this.buildFaviconTag(manifest.favicon);

    // Dev mode: use pre-transformed head content from Vite
    if (manifest.devHead) {
      // `alepha dev` enforces the CSP as production does (#Q3353): its head
      // is inline scripts (the build metadata, the define constants, the
      // reload handler, the stylesheet import, the plugins' preambles), all
      // constant for the dev session, so each is allowed by its hash.
      for (const script of this.serverHeadProvider.inlineScriptsOf(
        manifest.devHead,
      )) {
        this.helmet.addCspScriptHash(script);
      }
      const devContent = faviconTag
        ? `${faviconTag}\n${manifest.devHead}\n`
        : `${manifest.devHead}\n`;
      this.templateProvider.setEarlyHeadContent(devContent, globalHead);
      // Vite's dev head is the module graph: the client runtime and the entry,
      // with the stylesheets reachable only through them. There is no subset to
      // keep, so a dev error page carries the favicon alone and relies on the
      // inline styles ErrorViewer already ships with.
      this.templateProvider.setErrorHeadContent(
        faviconTag ? `${faviconTag}\n` : "",
        globalHead,
      );
      this.log.debug("Early head content set (dev mode)");
      return;
    }

    // Production: build from SSR manifest entry assets
    const parts: string[] = [];
    if (faviconTag) {
      parts.push(faviconTag);
    }
    const assets = this.ssrManifestProvider.getEntryAssets();
    if (assets) {
      assets.css.forEach((css, i) => {
        const integrity = assets.cssIntegrity?.[i];
        // `crossorigin` with the integrity: SRI on a file served from
        // another origin (an asset base on a CDN) needs a CORS request, and it
        // matches the `preload as=style crossorigin` the same file gets.
        parts.push(
          integrity
            ? `<link rel="stylesheet" href="${css}" integrity="${integrity}" crossorigin="">`
            : `<link rel="stylesheet" href="${css}">`,
        );
      });
    }

    // Everything above is safe on an error page; the entry script is not, so
    // the two heads fork here. See ReactServerTemplateProvider.errorHeadContent.
    const styleOnlyParts = [...parts];

    // The entry is imported by every chunk (it holds the shared code). A
    // module enters the browser's module map on its first fetch, whoever made
    // it, and a later `<script integrity>` reuses that entry unchecked: when a
    // preloaded chunk's import of the entry got there first, a tampered entry
    // ran (#Q3319, measured in `apps/examples/ssr/e2e/prod/integrity.spec.ts`).
    // A checked `modulepreload` of the entry ahead of every other module tag
    // makes the first fetch the checked one.
    if (assets?.js && assets.jsIntegrity) {
      parts.push(
        `<link rel="modulepreload" href="${assets.js}" integrity="${assets.jsIntegrity}">`,
      );
    }

    // The entry's own static graph, which every page needs and nothing about
    // a request can change. Without it these chunks are discovered only by
    // parsing entry.js, two sequential round trips deep.
    //
    // Ahead of the entry script (#Q3319): a module is integrity-checked only
    // when its `modulepreload` was processed before something imports it, so
    // written after, the entry's static imports could be fetched unchecked.
    const entryGraph = this.templateProvider.renderHeadContent({
      link: this.ssrManifestProvider.collectEntryGraphLinks(),
    });
    if (entryGraph) {
      parts.push(entryGraph.trimEnd());
    }

    if (assets?.js) {
      const integrity = assets.jsIntegrity
        ? ` integrity="${assets.jsIntegrity}"`
        : "";
      parts.push(
        // `async`: it must be able to run before the document ends, or a
        // deferred value would hold the page dead until it settled. The early
        // head leaves before the loaders, so this cannot depend on the page:
        // `ReactBrowserProvider.payloadWritten` is what keeps every other page
        // waiting for the end of the document, as a deferred script did.
        `<script type="module" crossorigin="" src="${assets.js}"${integrity} async></script>`,
      );
    }

    this.templateProvider.setEarlyHeadContent(
      parts.length > 0 ? `${parts.join("\n")}\n` : "",
      globalHead,
    );
    this.templateProvider.setErrorHeadContent(
      styleOnlyParts.length > 0 ? `${styleOnlyParts.join("\n")}\n` : "",
      globalHead,
    );

    this.log.debug("Early head content set", {
      parts: parts.length,
    });
  }

  /**
   * Answers `react:shell:render:before`, the way a build reaches {@link renderShell}.
   *
   * An event rather than a call because the build runs in the CLI's process,
   * which loads the application through Vite: the app's `ReactServerProvider`
   * is another module instance than any class the CLI could import, so
   * `alepha.inject(ReactServerProvider)` from there would build a second,
   * unconfigured provider. An event name crosses that boundary.
   */
  protected readonly onShell = $hook({
    on: "react:shell:render:before",
    handler: (event) => {
      event.html = this.renderShell({ viewport: event.viewport });
    },
  });

  /**
   * The application's document with an empty root, rendered without any page.
   *
   * No loader runs, which is the point: an app shell (the `index.html` a
   * native WebView boots from) is built where the API may not exist, and
   * whatever a page loaded would be stripped from the shell anyway. Global
   * `$head` entries and the entry assets still apply, so the document is what
   * a server-rendered page would start with.
   *
   * `viewport` replaces the app's own: a native shell declares
   * `viewport-fit=cover`, which the same app served as a website must not.
   * `head` is written first in the head, ahead of the entry, and
   * `htmlAttributes` join the `<html>` element's.
   */
  public renderShell(
    opts: {
      viewport?: string;
      head?: string;
      htmlAttributes?: Record<string, string>;
    } = {},
  ): string {
    this.setupEarlyHeadContent(
      opts.viewport ? { viewport: opts.viewport } : undefined,
    );

    const head = this.serverHeadProvider.resolveGlobal();
    head.title ??= "App";
    head.htmlAttributes = {
      lang: "en",
      ...head.htmlAttributes,
      ...opts.htmlAttributes,
    };

    try {
      return this.templateProvider.renderShellDocument(head, opts.head);
    } finally {
      // The early head is the server's, shared by every page it renders: the
      // shell's viewport must not outlive the shell.
      if (opts.viewport) {
        this.setupEarlyHeadContent();
      }
    }
  }

  /**
   * Build a favicon link tag from the manifest favicon value.
   * Format is "mimeType:/path" (e.g., "image/svg+xml:/favicon.svg").
   */
  protected buildFaviconTag(favicon: string | undefined): string | undefined {
    if (!favicon) {
      return undefined;
    }
    const colonIndex = favicon.indexOf(":");
    if (colonIndex === -1) {
      return undefined;
    }
    const type = favicon.slice(0, colonIndex);
    const href = favicon.slice(colonIndex + 1);
    return `<link rel="icon" type="${type}" href="${href}">`;
  }

  /**
   * Get the public directory path where static files are located.
   */
  protected async getPublicDirectory(): Promise<string> {
    const maybe = [
      join(process.cwd(), `dist/${this.options.publicDir}`),
      join(process.cwd(), this.options.publicDir),
    ];

    for (const it of maybe) {
      if (await this.fs.exists(it)) {
        return it;
      }
    }

    return "";
  }

  /**
   * The source for the files embedded in a compiled binary. Its own method so
   * a spec can replace it: the real one needs the Bun runtime.
   */
  protected createEmbeddedSource(
    files: Record<string, string>,
    builtAt: number,
  ): StaticFileSource {
    return new EmbeddedStaticFileSource(files, builtAt);
  }

  /**
   * Configure the static file server to serve files from the given root
   * directory, or from `source` when the files do not live on disk.
   */
  protected async configureStaticServer(
    root: string,
    source?: StaticFileSource,
  ) {
    await this.serverStaticProvider.createStaticServer(
      {
        root,
        // `dist/public/_headers`, written by `alepha build`: the rules Cloudflare
        // and Bay apply to these same files, applied here too, so one artifact
        // sends the same headers on every host. When the file is present its
        // rules decide caching and `cacheControl` below is ignored; an artifact
        // built before it existed keeps exactly the behaviour below.
        headersFile: true,
        cacheControl: {
          // `[1, "hour"]`, not `3600`. The field is a `DurationLike`, and a bare
          // number there is read as **milliseconds**, so `3600` shipped
          // `cache-control: public, max-age=3.6, immutable` on every asset of
          // every Alepha app: an hour of caching turned into 3.6 seconds, and a
          // fractional delta-seconds is not even valid per RFC 9111, so a cache
          // is free to read it as zero and drop the directive entirely.
          //
          // An hour rather than the year `immutable` would normally earn,
          // because `getCacheControl` selects by file extension and not by
          // whether the name carries a content hash: `public/logo.png` gets this
          // same header as `asset.B_Zwhoqw.css`, and a year on a name the user
          // can overwrite is unrecoverable.
          maxAge: [1, "hour"],
          immutable: true,
        },
        ...this.options.staticServer,
      },
      source,
    );
  }

  /**
   * Resolve the static file pattern from page options.
   * Returns a compiled RegExp, or `false` if disabled (empty string).
   */
  protected resolveStaticFilePattern(): RegExp | false {
    const pattern = this.pageOptions.staticFilePattern;
    if (!pattern) return false;
    return new RegExp(pattern);
  }

  /**
   * Refuse a file-like URL on a route that swallows arbitrary paths, before
   * anything else on that route gets to answer it.
   *
   * Bots probe `/wp-login.php` and `/.env`, and a browser holding a previous
   * build asks for `/chunk.OLD.js` after every deploy. Neither is a page, and
   * rendering React for them is waste at best.
   *
   * ## ⚠️ Two things this used to get wrong
   *
   * **It only guarded the catch-all.** A **root-level param** swallows exactly
   * as much: `/:slug` matches every unclaimed root segment, so an application
   * that routes projects or profiles at the root took every orphaned asset and
   * every probe into that page. On lore.alepha.app, whose `/:projectSlug`
   * carries `$secure()`, `/chunk.OLD.js` was therefore answered as an
   * authorization question - a login redirect for a visitor, and a 403
   * "Access denied" page for a signed-in one, several times a day after a
   * run of deploys.
   *
   * **It sat inside the render**, which is inside the middleware chain. A
   * guard that has already run has already given the wrong answer, so the
   * check has to wrap the whole handler rather than live at the end of it.
   *
   * A deeper param (`/docs/:slug`) is left alone deliberately: it is scoped
   * under a segment the application owns, so a dot in it is far likelier to be
   * meant. `staticFilePattern: ""` disables the whole thing.
   */
  protected withStaticFileSkip(
    route: PageRoute,
    handler: ServerHandler,
  ): ServerHandler {
    // `/*`, or a single root-level param. Both match anything at the root.
    const swallowsAnyPath =
      route.match === "/*" || /^\/[:{][^/]+$/.test(route.match);

    const pattern = swallowsAnyPath ? this.resolveStaticFilePattern() : false;
    if (!pattern) {
      return handler;
    }

    return async (serverRequest) => {
      if (!pattern.test(serverRequest.url.pathname)) {
        return handler(serverRequest);
      }

      const { reply } = serverRequest;
      reply.status = 404;
      reply.headers["content-type"] = "text/plain";
      return "Not Found";
    };
  }

  /**
   * Install the request's {@link ReadRecorder} before anything of the page
   * runs: the server middleware (`$secure`, `$owns`), the
   * `react:server:render:begin` hooks, the loaders, the in-process actions
   * they call and the React render all report to it (#E78).
   *
   * It starts here, after `server:request:before`, because that event is where the
   * framework seeds the request: the session is decoded and the cookie-bound
   * atoms are written. Those writes are the same on a cache hit and are not
   * page reads.
   */
  protected withReadRecording(handler: ServerHandler): ServerHandler {
    return async (serverRequest) => {
      this.alepha.store.startRecording(
        new ReadRecorder(!this.alepha.isProduction()),
      );
      return handler(serverRequest);
    };
  }

  /**
   * The development `x-alepha-cache` value for a render whose verdict is
   * known: the cache outcome, the verdict, and the first personal read.
   */
  protected describeVerdict(recorder: ReadRecorder, outcome: string): string {
    const read = recorder.describe();
    return `${outcome}; verdict=${recorder.verdict()}${read ? `; read=${read}` : ""}`;
  }

  /**
   * Report a finished render's verdict, in development only: the stream-end
   * log names what made a page personal and where it was read.
   */
  protected logVerdict(route: PageRoute, recorder: ReadRecorder | undefined) {
    if (!recorder || this.alepha.isProduction()) {
      return;
    }
    this.log.info("Page verdict", {
      name: route.name,
      verdict: recorder.verdict(),
      read: recorder.describe(),
      source: recorder.first?.source,
    });
  }

  /**
   * Collect middleware from the entire parent chain + the page itself.
   * Parent middleware runs first (outermost → innermost → page).
   */
  protected collectMiddleware(page: PageRoute): Middleware[] {
    const chain: Middleware[][] = [];
    let current: PageRoute | undefined = page;

    while (current) {
      if (current.use?.length) {
        chain.unshift(current.use);
      }
      current = current.parent;
    }

    return chain.flat();
  }

  /**
   * Turn a guard's refusal into the same answer a client-side navigation gives.
   *
   * A page's `use` chain runs here, wrapped around the whole route handler, so
   * it sits *outside* `createLayers`: the loop that owns `errorHandler`. A
   * guard that throws therefore bypasses every handler an application could have
   * written, and the two `$secure` variants do not even fail the same way: the
   * browser short-circuits by returning, the server throws. Left alone, one
   * guarded URL redirected to login on an in-app navigation and answered a bare
   * 401 on a hard load or a crawl.
   *
   * The two denials get different answers, and neither is the raw error.
   *
   * A **401** redirects to login: the visitor is anonymous, and there is a page
   * that fixes that.
   *
   * A **403** renders the not-found page. Redirecting is not an option: the
   * user is already past login, so a bounce there is a loop, but neither is
   * letting the error escape: this is a page route, and a page route's caller
   * is a browser doing a hard navigation. It has asked for HTML, and what it
   * got was `{"name":"FORBIDDEN",…}` painted as text on a white
   * background, with no styles, no favicon and no way back. Rendering the
   * app's own `/*` page instead costs nothing, uses whatever design the
   * project already gave it, and tells a user who cannot enter the one true
   * thing they can act on: there is nothing here for you.
   *
   * It also stops the URL confirming what it is guarding: a signed-in user
   * probing `/admin` learns only that it is not their app to see, which is the
   * same answer GitHub gives for a private repository. The real reason stays
   * in the logs, where the developer is.
   */
  protected withGuardDenial(
    route: PageRoute,
    handler: { run: (...args: any[]) => any },
  ): ServerHandler {
    return async (serverRequest) => {
      try {
        return await handler.run(serverRequest);
      } catch (e) {
        const status = (e as { status?: number })?.status;
        if (status !== 401 && status !== 403) {
          throw e;
        }

        const { url, reply } = serverRequest;

        if (status === 403) {
          const notFound = this.resolveNotFoundRoute();
          // No `/*` page to fall back on: an app with no pages at all. The
          // error is still the most useful thing we have.
          if (!notFound) {
            throw e;
          }

          this.log.debug("Guard denied page, rendering not-found", {
            name: route.name,
            reason: (e as Error)?.message,
          });

          this.notFoundHandler ??= this.createHandler(notFound);
          const result = await this.notFoundHandler(serverRequest);
          reply.status = 404;
          return result;
        }

        // Throws for an authenticated caller, or when there is no `login` route
        // to send an anonymous one to, both cases keep surfacing as errors.
        const { redirect } = this.pageApi.denyGuardedPage(url);

        this.log.debug("Guard denied page, redirecting", {
          name: route.name,
          redirect,
        });

        reply.status = 302;
        reply.headers.location = redirect;
        return;
      }
    };
  }

  /**
   * The page a denied navigation falls back to.
   *
   * Prefers the conventional `notFound` name, then any `/*` catch-all, so an
   * app that defined its own 404 page gets its own design here rather than the
   * framework's built-in one.
   */
  protected resolveNotFoundRoute(): PageRoute | undefined {
    const pages = this.pageApi.getPages();
    return (
      pages.find((page) => page.name === "notFound") ??
      pages.find((page) => page.match === "/*")
    );
  }

  /**
   * Create the request handler for a page route.
   *
   * Streams with an early head, or renders to a string first for a
   * `stream: false` page. Either way it goes through the automatic page
   * cache: a hit answers without rendering, a miss tees its shared bytes into
   * an entry written at the end if the render may be shared.
   */
  protected createHandler(route: PageRoute): ServerHandler {
    return async (serverRequest) => {
      const { url, reply, query, params } = serverRequest;
      // A page is judged by `request.slow-page`, not `request.slow-action`
      // (`ServerRuntimeRules`): its handler returns before the rest of the
      // stream renders.
      const unit = this.runtimeRules.currentUnit();
      if (unit) {
        unit.state.page = true;
      }

      // The file-like URL skip that used to live here is now
      // `withStaticFileSkip`, wrapped around the whole handler: here it sat
      // inside the middleware chain, so a page guard answered a probe before
      // this line was ever reached.

      this.log.trace("Rendering page", { name: route.name });

      // Locale-prefix mode: the URL is the source of truth for language.
      // Record the active locale so links built during SSR (`pathname()`)
      // carry the prefix, and so hreflang alternates can be emitted.
      if (this.localeProvider.enabled) {
        this.localeProvider.adopt(url.pathname);
      }

      // Initialize router state
      const state: ReactRouterState = {
        url,
        params,
        query,
        name: route.name,
        onError: () => null,
        layers: [],
        meta: {},
        head: {},
      };

      // Set up API links if available
      if (this.hasServerLinksProvider) {
        this.alepha.store.set(
          "alepha.server.request.apiLinks",
          await this.alepha.inject(ServerLinksProvider).getCachedUserApiLinks({
            // `user` is declaration-merged onto `ServerRequest` by
            // `alepha/security`, which react cannot import: an optional
            // module must not become a compile-time dependency of the router.
            // Hence the cast: the field is real, react just cannot see it.
            user: serverRequest.user,
            authorization: serverRequest.headers.authorization,
          }),
        );
      }

      // Route access control is enforced by `use: [$secure(...)]` middleware
      // in the loader pipeline (below). `$page.can` is a UI-only nav gate
      // (sidebar visibility / disabled state) and is intentionally NOT consulted
      // here: it has no server-side permission context to evaluate against.

      await this.alepha.events.emit("react:server:render:begin", {
        request: serverRequest,
        state,
      });

      // Everything above runs again on a cache hit, so its writes reach the
      // private script either way; from here on, the render proper starts
      // and a write to a personal atom would be lost on a hit (#E78).
      const recorder = this.alepha.store.recorder();
      if (recorder) {
        recorder.writesTracked = true;
      }

      // Apply SSR headers early
      Object.assign(reply.headers, this.SSR_HEADERS);

      const dev = !this.alepha.isProduction();

      // The automatic page cache (#E78). Looked up here, after everything a
      // hit still needs: the middleware (guards), the api links and the
      // `render:begin` hooks, which together fill the private script.
      const plan = this.pageCache.plan(route, serverRequest);
      if (plan && "bypass" in plan) {
        this.log.debug("Page cache bypassed", {
          name: route.name,
          reason: plan.bypass,
        });
      }
      const cached = plan && "key" in plan ? plan : undefined;
      if (cached) {
        const entry = await this.pageCache.read(cached.key);
        if (entry) {
          this.serveCachedPage(serverRequest, entry, cached);
          return;
        }
      }
      // A rendered response asks for its CSP nonce now, before the headers
      // leave: on a streamed page they leave before the loaders run, so
      // whether the page will need one cannot be waited for. A hit (above)
      // asks for none, and keeps the static header.
      const nonce = this.helmet.cspNonce(serverRequest);
      if (nonce) {
        this.alepha.store.set("alepha.react.router.nonce", nonce);
      }
      const sink = cached && recorder ? new PageCacheSink() : undefined;
      const outcome = cached
        ? this.pageCache.refused.has(cached.key) && dev
          ? "refused"
          : "miss"
        : plan
          ? "bypass"
          : "off";
      // Read now: the stream-end write may run outside the request's context.
      const lang = this.pageCache.lang();

      if (route.stream === false) {
        // `stream: false` exists so a page can choose its status code: this
        // path calls `onServerResponse` *after* the render, whereas the
        // streaming path has already flushed the head by then.
        const deadline = this.renderDeadline(route);
        const { redirect, reactStream } = await this.underDeadline(
          deadline,
          () => this.renderPage(route, state),
        ).catch((error: unknown) => {
          deadline.clear();
          throw error;
        });
        if (redirect) {
          deadline.clear();
          reply.status = 302;
          reply.headers.location = redirect;
          return;
        }

        const html = await this.streamToString(
          this.templateProvider.createHtmlStream(reactStream!, state, {
            hydration: true,
            sink,
          }),
        ).finally(deadline.clear);

        route.onServerResponse?.(serverRequest);
        // Buffered: the verdict exists before the headers leave.
        if (recorder && dev) {
          reply.headers["x-alepha-cache"] = this.describeVerdict(
            recorder,
            outcome,
          );
          this.logVerdict(route, recorder);
        }
        reply.body = html;
        if (sink && cached && recorder) {
          await this.storePage(route, serverRequest, state, recorder, sink, {
            ...cached,
            lang,
          });
        }
        return;
      }

      // Resolve global head for early streaming (htmlAttributes only)
      let globalHead = this.serverHeadProvider.resolveGlobalHead();

      // In locale-prefix mode the language is known from the URL before any
      // rendering, so stamp the correct `<html lang>` onto the early head
      // (per-request copy, never mutate the shared global head).
      if (this.localeProvider.enabled) {
        globalHead = {
          ...globalHead,
          htmlAttributes: {
            ...globalHead?.htmlAttributes,
            lang: this.localeProvider.current,
          },
        };
      }

      // The route's preload links, ahead of the loaders rather than behind
      // them. Nothing in their resolution reads loader output, and the wait
      // they used to sit behind is 170ms to 1000ms of a browser holding one
      // script and nothing else.
      const preloadHead = this.templateProvider.renderHeadContent({
        link: this.ssrManifestProvider.collectPreloadLinks(route),
      });

      // Read now, in the request's context: it ends with the stream, below.
      const deadline = this.renderDeadline(route);

      // Create optimized HTML stream with early head
      const htmlStream = this.templateProvider.createEarlyHtmlStream(
        globalHead,
        async () => {
          // === ASYNC WORK (runs while early head is being sent) ===
          // Under the render's deadline: the loaders and React read the
          // ambient signal, which now aborts on a disconnect OR the deadline.
          const result = await this.underDeadline(deadline, () =>
            this.renderPage(route, state, {
              preloadLinks: false,
              streamed: true,
            }),
          ).catch((error: unknown) => {
            deadline.clear();
            throw error;
          });

          if (result.redirect) {
            deadline.clear();
            // Return redirect URL - template provider will inject meta refresh
            // since HTTP headers have already been sent
            return { redirect: result.redirect };
          }

          return { state, reactStream: result.reactStream! };
        },
        {
          hydration: true,
          state,
          earlyHead: preloadHead,
          sink,
          onError: (error) => {
            // The stream failed: no flush will clear the render's timer.
            deadline.clear();
            if (error instanceof Redirection) {
              this.log.debug("Streaming resulted in redirection", {
                redirect: error.data.redirect,
              });
              // The headers have left: no HTTP redirect is possible any more.
            } else {
              // disable logging here, it's noisy and duplicate
              // this.log.error("HTML stream error", error);
            }
          },
        },
      );

      this.log.trace("Page streaming started (early head optimization)");
      route.onServerResponse?.(serverRequest);
      // Streamed: the headers leave before the verdict exists, so the header
      // says only "miss" and the verdict goes to the stream-end log.
      if (recorder && dev) {
        reply.headers["x-alepha-cache"] = outcome;
      }
      // The write waits for the template to finish (`sink.finished`), so it
      // is registered as background work now, while the request's context is
      // at hand: on workerd that is `waitUntil`, without which the isolate is
      // frozen mid-write once the response ends. The visitor never waits.
      if (sink && cached && recorder) {
        this.background.defer(() =>
          this.storePage(route, serverRequest, state, recorder, sink, {
            ...cached,
            lang,
          }),
        );
      }
      reply.body = htmlStream.pipeThrough(
        new TransformStream({
          flush: () => {
            deadline.clear();
            this.log.info("Page streaming completed", { name: route.name });
            this.logVerdict(route, recorder);
          },
        }),
      );
    };
  }

  /**
   * The deadline of one page render (#Q4762): a signal that aborts with a
   * {@link TimeoutError} once `renderTimeout` has passed since the render
   * started, whether or not the visitor is still there. The render runs
   * under it composed with the request's own signal, so the loaders, their
   * queries and React all stop at whichever comes first.
   *
   * A streamed body outlives its handler: the response has left long before
   * the render ends, and nothing else bounds the work it still does. A
   * render that never finishes (a loader that loops, a boundary that never
   * resolves) otherwise runs until the runtime kills the isolate, taking
   * every other request on it along (on workerd, at the CPU limit or the
   * memory limit).
   *
   * `clear` stops the timer: called when the stream ends, and on its own
   * when the request's signal aborts first. `renderTimeout: 0` turns it off.
   */
  protected renderDeadline(route: PageRoute): RenderDeadline {
    const ms = this.options.renderTimeout ?? 0;
    if (!(ms > 0)) {
      return { clear: () => undefined };
    }
    const controller = new AbortController();
    const request = this.alepha.context.signal;
    let cleared = false;
    const timeout = this.dateTime.createTimeout(
      () => {
        if (cleared) {
          return;
        }
        cleared = true;
        request.removeEventListener("abort", clear);
        this.log.warn("Page render passed its deadline, aborted", {
          name: route.name,
          timeout: ms,
        });
        controller.abort(new TimeoutError({ timeout: ms }));
      },
      ms,
      undefined,
      { unref: true },
    );
    const clear = () => {
      if (cleared) {
        return;
      }
      cleared = true;
      request.removeEventListener("abort", clear);
      this.dateTime.clearTimeout(timeout);
    };
    request.addEventListener("abort", clear, { once: true });
    return { signal: controller.signal, clear };
  }

  /**
   * Run `fn` under `deadline`'s signal composed with the ambient one, or
   * unchanged when the deadline is off.
   *
   * ⚠️ Written into the CURRENT context layer, never a nested one
   * (`withSignal`): the render writes into the context (the page's verdicts,
   * what the private script carries), and a nested layer would drop all of
   * it when `fn` returns. The composed signal only narrows the request's: it
   * still aborts on a disconnect.
   */
  protected underDeadline<R>(deadline: RenderDeadline, fn: () => R): R {
    if (deadline.signal) {
      const current = this.alepha.context.signal;
      this.alepha.context.set(
        "signal",
        current === deadline.signal
          ? current
          : AbortSignal.any([current, deadline.signal]),
      );
    }
    return fn();
  }

  /**
   * Answer from the page cache: the stored shared bytes, a private script
   * built for this request, the closing tags. No loader, no React.
   */
  protected serveCachedPage(
    serverRequest: ServerRequest,
    entry: PageCacheEntry,
    plan: { key: string; ttlMs: number },
  ): void {
    const { reply } = serverRequest;
    reply.status = entry.status;
    const { at, ...stored } = entry;
    Object.assign(reply.headers, stored.headers, this.SSR_HEADERS);
    if (!this.alepha.isProduction()) {
      reply.headers["x-alepha-cache"] = `hit; verdict=${entry.verdict}`;
    }
    reply.body =
      entry.head + this.templateProvider.renderPrivateScript() + entry.tail;

    // workerd: tell the generated worker what it may do with this response
    // (#E78). It strips these headers before the response leaves.
    if (this.pageCache.edge()) {
      // A hit reads no D1 bookmark and must not rewrite the visitor's.
      reply.headers[ReactServerProvider.EDGE_HIT_HEADER] = "1";
      // A visitor with no cookie, no credential and no query gets the same
      // private script as every other such visitor: the worker may keep the
      // whole response, and serve it before the app boots.
      const headers = serverRequest.headers;
      if (
        !headers.cookie &&
        !headers.authorization &&
        !serverRequest.url.search &&
        at !== undefined
      ) {
        const remaining =
          at + this.pageCache.edgeTtlMs(plan.ttlMs) - this.dateTime.nowMillis();
        if (remaining > 1000) {
          reply.headers[ReactServerProvider.EDGE_STORE_HEADER] =
            `${Math.floor(remaining / 1000)};${at};${encodeURIComponent(plan.key)}`;
        }
      }
    }
  }

  /**
   * Internal header: this response is a page cache hit. Read and removed by
   * the generated Cloudflare worker, which then leaves the D1 bookmark alone.
   */
  public static readonly EDGE_HIT_HEADER = "x-alepha-page-hit";

  /**
   * Internal header: `<seconds>;<written at>;<key>`, the edge may store this
   * whole response for that long. Read and removed by the generated worker.
   */
  public static readonly EDGE_STORE_HEADER = "x-alepha-page-edge";

  /**
   * Write a finished render to the page cache, if it may be shared: a clean
   * render (no error page, no meta-refresh redirect, no layer error), a 200,
   * no `Set-Cookie`, and a verdict that is not personal.
   */
  protected async storePage(
    route: PageRoute,
    serverRequest: ServerRequest,
    state: ReactRouterState,
    recorder: ReadRecorder,
    sink: PageCacheSink,
    plan: { key: string; ttlMs: number; lang?: string },
  ): Promise<void> {
    const clean = await sink.finished;
    const { reply } = serverRequest;
    const status = reply.status ?? 200;
    const verdict = recorder.verdict();
    const setsCookie =
      reply.headers["set-cookie"] !== undefined ||
      Object.keys(
        (serverRequest as { cookies?: { res?: object } }).cookies?.res ?? {},
      ).length > 0;

    // A deferred value is a dynamic hole by definition, and the page's bytes
    // depend on whether it resolved before the shell flushed: the anonymous
    // comparison would refuse it with a false error.
    if (
      !clean ||
      verdict === "personal" ||
      status !== 200 ||
      setsCookie ||
      state.layers.some((layer) => layer.error) ||
      this.deferred.has(state.layers)
    ) {
      return;
    }

    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(reply.headers)) {
      if (
        value !== undefined &&
        !ReactServerProvider.UNCACHED_HEADERS.has(name.toLowerCase())
      ) {
        headers[name] = value as string | string[];
      }
    }

    const parts = sink.parts();

    // A nonce never enters shared bytes (#Q3318): a hit would replay it to
    // another visitor under a header that does not allow it, or hand a valid
    // nonce to whatever markup was stored with it. A page whose React stream
    // suspended, or whose head has an inline script no hash covers, is
    // rendered on every request instead.
    const nonce = this.alepha.store.getUntracked("alepha.react.router.nonce");
    if (nonce && (parts.head.includes(nonce) || parts.tail.includes(nonce))) {
      this.log.debug(
        `Page "${route.name}" was not cached: its markup carries the request's CSP nonce`,
        { key: plan.key },
      );
      if (!this.alepha.isProduction() && !reply.headers["x-alepha-cache"]) {
        reply.headers["x-alepha-cache"] = "bypass; reason=csp-nonce";
      }
      return;
    }

    // Outside production, the read tracker gets a second opinion before the
    // first write: the same page rendered for nobody must be byte for byte
    // the same. A difference is personal data that reached the markup through
    // a channel the tracker cannot see (#E78).
    if (this.pageCache.anonymousCheck) {
      const difference = await this.renderAnonymously(
        route,
        serverRequest,
        plan.lang,
        parts.head + parts.tail,
      );
      if (difference) {
        this.pageCache.refused.add(plan.key);
        this.log.error(
          `Page "${route.name}" was not cached: rendered again for an anonymous visitor, it differs. ` +
            "Something personal reached the markup without a tracked read (a service keyed by user, " +
            "a module variable, a value read from the raw request), or the markup is not deterministic " +
            "(a time, a random value). Fix the page, or set `cache: false`.",
          { key: plan.key, ...difference },
        );
        reply.headers["x-alepha-cache"] = "refused";
        return;
      }
    }

    this.pageCache.refused.delete(plan.key);
    await this.pageCache.write(
      plan.key,
      { ...parts, status, verdict, headers },
      plan.ttlMs,
    );
  }

  /**
   * Render `route` again for nobody, in a fresh store fork that cannot see
   * the visitor's: no user, no session cookie, no `authorization`, no
   * cookie-bound atom; the same URL and the same language. Returns where the
   * shared bytes first differ from `shared`, or nothing when they match.
   *
   * Loaders run a second time. Development and tests only.
   */
  protected async renderAnonymously(
    route: PageRoute,
    serverRequest: ServerRequest,
    lang: string | undefined,
    shared: string,
  ): Promise<{ at: number; cached: string; anonymous: string } | undefined> {
    const html = await this.alepha.context.runIsolated(() =>
      // Its own root (#E86): an isolated context sees nothing of the
      // visitor's, the trace included.
      this.tracer.startRoot(
        `page cache anonymous render ${route.name}`,
        {},
        () => this.renderAnonymousHtml(route, serverRequest, lang),
      ),
    );

    const anonymous = html.replace(
      /<script id="__ssr_private" type="application\/json"[^>]*>[\s\S]*?<\/script>/,
      "",
    );
    if (anonymous === shared) {
      return undefined;
    }

    let at = 0;
    while (at < shared.length && shared[at] === anonymous[at]) {
      at++;
    }
    const from = Math.max(0, at - 40);
    return {
      at,
      cached: shared.slice(from, at + 80),
      anonymous: anonymous.slice(from, at + 80),
    };
  }

  /**
   * Headers a cached page never replays: they belong to one response.
   */
  protected static readonly UNCACHED_HEADERS = new Set([
    "set-cookie",
    "cache-control",
    "pragma",
    "expires",
    "content-length",
    "content-encoding",
    "server-timing",
    "x-alepha-cache",
    "date",
    // Helmet's, per response: a hit carries the static policy, never the
    // nonce of the response it was stored from.
    "content-security-policy",
  ]);

  // ---------------------------------------------------------------------------
  // Core rendering logic - shared between SSR handler and static prerendering
  // ---------------------------------------------------------------------------

  /**
   * The app's own address, from `PUBLIC_URL` (what `$sitemap` and `$robots`
   * write their absolute URLs with), or nothing when it is not set.
   *
   * An absolute URL written into a page must come from here when it can: the
   * request's origin is its `Host` header, which the visitor chooses.
   */
  protected publicOrigin(): string | undefined {
    const url = String(this.alepha.env.PUBLIC_URL ?? "").replace(/\/+$/, "");
    return url || undefined;
  }

  /**
   * Inject SEO `hreflang` alternate links for the current route when
   * locale-prefix routing is enabled. Each registered locale gets an absolute
   * alternate URL (the default locale stays unprefixed), plus an `x-default`
   * pointing at the unprefixed URL: this is what lets crawlers index every
   * language. The origin is `PUBLIC_URL` when set, else the request's own
   * with its host in one spelling (see {@link publicOrigin}). Also sets `<html lang>` for the buffered and
   * prerender paths; the streamed path stamps it on its early head, from the
   * URL.
   *
   * No-op unless `routing: "prefix"` is enabled on the i18n module.
   */
  protected injectLocaleHead(state: ReactRouterState): void {
    if (!this.localeProvider.enabled) {
      return;
    }

    const { search } = state.url;
    const origin =
      this.publicOrigin() ?? this.pageCache.requestOrigin(state.url);
    const canonical = this.localeProvider.detect(state.url.pathname).pathname;

    // An excluded page has exactly one URL, so there is no alternate to point
    // at. Emitting them anyway would advertise one URL per language that all
    // resolve to the same page: the duplicate-content problem hreflang exists
    // to solve, caused by hreflang.
    if (this.localeProvider.isExcluded(canonical)) {
      return;
    }

    const links = this.localeProvider.locales.map((locale) => ({
      rel: "alternate",
      hreflang: locale,
      href: `${origin}${this.localeProvider.withPrefix(canonical, locale)}${search}`,
    }));
    links.push({
      rel: "alternate",
      hreflang: "x-default",
      href: `${origin}${canonical}${search}`,
    });

    state.head ??= {};
    state.head.link = [...(state.head.link ?? []), ...links];
    state.head.htmlAttributes = {
      ...state.head.htmlAttributes,
      lang: this.localeProvider.current,
    };
  }

  /**
   * The anonymous re-render of {@link renderAnonymously}, run inside its
   * isolated context: the page's HTML for nobody.
   */
  protected async renderAnonymousHtml(
    route: PageRoute,
    serverRequest: ServerRequest,
    lang: string | undefined,
  ): Promise<string> {
    const headers = { ...serverRequest.headers };
    delete headers.cookie;
    delete headers.authorization;
    const reply = new ServerReply();
    const request = {
      ...serverRequest,
      headers,
      reply,
      user: undefined,
      cookies: { req: {}, res: {} },
      metadata: {},
    } as ServerRequest;

    this.alepha.context.set(ReactPageCacheProvider.CHECK_KEY, true);
    this.alepha.context.set("alepha.http.request", request);
    if (lang !== undefined) {
      this.alepha.context.set("alepha.react.i18n.lang", lang);
    }

    await this.createHandler(route)(request);
    const body = reply.body as string | ReadableStream<Uint8Array> | undefined;
    if (body === undefined) {
      return "";
    }
    return typeof body === "string" ? body : this.streamToString(body);
  }

  /**
   * Core page rendering logic shared between SSR handler and static prerendering.
   *
   * Handles:
   * - Layer resolution (loaders)
   * - Redirect detection
   * - Head content filling
   * - Preload link collection
   * - React stream rendering
   *
   * @param route - The page route to render
   * @param state - The router state
   * @param options - `preloadLinks: false` when the caller has already put
   *   them in the early head, which only the streaming path can do. `streamed`
   *   when the document goes out as it renders: anything else awaits every
   *   deferred value and writes settled ones
   * @returns Render result with redirect or React stream
   */
  protected async renderPage(
    route: PageRoute,
    state: ReactRouterState,
    options: { preloadLinks?: boolean; streamed?: boolean } = {},
  ): Promise<{ redirect?: string; reactStream?: ReadableStream<Uint8Array> }> {
    // What `request.slow-page` times: until the loaders resolved and the
    // shell is ready, not the first byte (the early head leaves first).
    const unit = this.runtimeRules.currentUnit();
    const result = await this.renderLayersAndShell(route, state, options);
    if (unit) {
      unit.state.pageReadyMs = this.runtimeRules.now() - unit.startedAt;
    }
    return result;
  }

  /**
   * {@link renderPage}'s body: the loaders, then the render until its stream
   * opens.
   */
  protected async renderLayersAndShell(
    route: PageRoute,
    state: ReactRouterState,
    options: { preloadLinks?: boolean; streamed?: boolean },
  ): Promise<{ redirect?: string; reactStream?: ReadableStream<Uint8Array> }> {
    // Resolve page layers (loaders)
    const { redirect } = await this.pageApi.createLayers(route, state);
    if (redirect) {
      this.log.debug("Loader resulted in redirection", { redirect });
      return { redirect };
    }

    // One span for the render, beside the loaders' (#E86). It ends when the
    // stream opens (or, buffered, when every deferred value settled): the
    // rest of the streaming belongs to the request's root span.
    if (!this.tracer.recording) {
      return this.renderStream(route, state, options);
    }
    return this.tracer.span(`render ${route.name}`, () =>
      this.renderStream(route, state, options),
    );
  }

  /**
   * The render half of {@link renderPage}, once the layers are resolved:
   * head, preload links, and the React stream.
   */
  protected async renderStream(
    route: PageRoute,
    state: ReactRouterState,
    options: { preloadLinks?: boolean; streamed?: boolean },
  ): Promise<{ reactStream?: ReadableStream<Uint8Array> }> {
    // Fill head from route config
    this.serverHeadProvider.fillHead(state);

    // Collect and inject modulepreload links for page-specific chunks.
    //
    // The streaming path opts out: it emits the same links itself, before this
    // function is even called, so that the browser starts pulling the page's
    // chunks while the loaders are still running. The buffered
    // (`stream: false`) and prerender paths build the whole document from `state.head` and have no
    // early phase to put them in, so they still fill it here.
    if (options.preloadLinks !== false) {
      const preloadLinks = this.ssrManifestProvider.collectPreloadLinks(route);
      if (preloadLinks.length > 0) {
        state.head ??= {};
        state.head.link = [...(state.head.link ?? []), ...preloadLinks];
      }
    }

    // Inject SEO hreflang alternates for locale-prefix routing
    this.injectLocaleHead(state);

    const deferred = this.deferred.has(state.layers);

    // A client-rendered page has no HTML for a value to stream into, and no
    // script would carry it: the browser takes it from the payload.
    if (deferred && !this.pageApi.isSSR(route)) {
      await this.deferred.settle(state.layers);
    }

    // Render React to stream

    const element = this.pageApi.root(state);
    this.alepha.store.set("alepha.react.router.state", state);
    this.alepha.store.set(
      "alepha.react.router.streamed",
      options.streamed === true,
    );

    // Loaded here rather than imported at the top so the renderer stays off the
    // cold-start path, and loaded BEFORE the stream opens, because the error
    // paths inside it are synchronous controller callbacks that can only read
    // an already-resolved module. See ReactDomServerProvider.
    const { renderToReadableStream } = await this.reactDomServer.load();

    const reactStream = await renderToReadableStream(element, {
      // The ambient signal: the visitor's request, so a visitor who leaves
      // stops the render (#E85). The page cache's anonymous re-render runs in
      // an isolated context, where this is the app signal instead.
      signal: this.alepha.context.signal,
      // React's own streaming scripts (`$RC`, `$RB`...) change with the page:
      // only the request's nonce can allow them.
      nonce: this.alepha.store.getUntracked("alepha.react.router.nonce"),
      bootstrapScriptContent:
        deferred && options.streamed
          ? this.templateProvider.shellMarker
          : undefined,
      onError: (error: unknown) => {
        if (error instanceof Redirection) {
          this.log.warn("Redirect during streaming ignored", {
            redirect: error.data.redirect,
          });
        } else {
          // disable logging here, it's noisy and duplicate
          // this.log.error("Streaming render error", error);
        }
      },
    });

    if (deferred && !options.streamed) {
      await (reactStream as ReadableStream & { allReady: Promise<void> })
        .allReady;
    }

    return { reactStream };
  }

  // ---------------------------------------------------------------------------
  // Server-side rendering test API
  // ---------------------------------------------------------------------------

  /**
   * Test API: render a registered page to an HTML string.
   * Uses the same streaming code path as production, then collects to string.
   *
   * @param name - Page name to render
   * @param options - Render options (params, query, html, hydration)
   */
  public async render(
    name: string,
    options: PagePrimitiveRenderOptions = {},
  ): Promise<PagePrimitiveRenderResult> {
    const page = this.pageApi.page(name);
    const url = new URL(this.pageApi.url(name, options));
    const state: ReactRouterState = {
      url,
      params: options.params ?? {},
      query: options.query ?? {},
      onError: () => null,
      layers: [],
      meta: {},
      head: {},
    };

    this.log.trace("Rendering", { url });

    await this.alepha.events.emit("react:server:render:begin", { state });

    // Render the page and collect the stream into a string, inside the
    // page's middleware pipeline: a middleware wraps a function returning
    // { html, redirect? }, not a ReadableStream, and is handed the URL.
    const renderFn = async (
      _url: string,
    ): Promise<{
      html: string;
      redirect?: string;
    }> => {
      const { redirect, reactStream } = await this.renderPage(page, state);
      if (redirect) {
        return { redirect, html: "" };
      }

      if (!options.html) {
        return { html: await this.streamToString(reactStream!) };
      }

      const htmlStream = this.templateProvider.createHtmlStream(
        reactStream!,
        state,
        { hydration: options.hydration ?? true },
      );
      return { html: await this.streamToString(htmlStream) };
    };

    const allMiddleware = this.collectMiddleware(page);

    let result: { html: string; redirect?: string } | undefined;
    try {
      result = allMiddleware.length
        ? await new PipelineHandler(renderFn, allMiddleware).run(url.href)
        : await renderFn(url.href);
    } catch (e) {
      // A guard refused an anonymous visitor. The two `$secure` variants
      // disagree on how they say so (the browser returns, the server throws),
      // and that disagreement used to reach the user: the same guarded URL
      // redirected to login on a client-side navigation and answered a bare 401
      // on a hard load or a crawl.
      //
      // The page's own `errorHandler` cannot paper over it either. On the server
      // the middleware chain wraps the whole render, which puts it *outside*
      // `createLayers`: the loop that owns
      // `errorHandler`. A guard that throws therefore bypasses every handler an
      // app could have written.
      //
      // So translate the throw into the same denial as the short-circuit above.
      // Only 401: `denyGuardedPage` sends an anonymous visitor to login, and a
      // 403 is a decision about a known user that must keep its own message
      // rather than becoming a login loop.
      if ((e as { status?: number })?.status !== 401) {
        throw e;
      }

      const { redirect } = this.pageApi.denyGuardedPage(url);
      return { state, html: "", redirect };
    }

    // A guard middleware short-circuited without calling `next`, so `renderFn`
    // never ran and the pipeline resolved to whatever the guard returned:
    // `undefined` for `$secure` / `$owns`. Reading `.redirect` off that used to
    // throw a bare TypeError, which is neither a denial nor a render.
    //
    // `$secure` itself dodged this on the server by throwing, so only a
    // middleware that denies by returning (a paywall, a feature gate, the
    // browser-shaped guards) could reach it. Route it through the same denial
    // as client-side navigation instead.
    if (!result) {
      const { redirect } = this.pageApi.denyGuardedPage(url);
      return { state, html: "", redirect };
    }

    if (result.redirect) {
      return { state, html: "", redirect: result.redirect };
    }

    await this.alepha.events.emit("react:server:render:end", {
      state,
      html: result.html,
    });

    return { state, html: result.html };
  }

  /**
   * Collect a ReadableStream into a string.
   */
  protected async streamToString(
    stream: ReadableStream<Uint8Array>,
  ): Promise<string> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode()); // Flush remaining
    } finally {
      reader.releaseLock();
    }

    return chunks.join("");
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * One page render's deadline, from {@link ReactServerProvider.renderDeadline}:
 * no `signal` when `renderTimeout` is off.
 */
export interface RenderDeadline {
  signal?: AbortSignal;
  clear: () => void;
}

/**
 * React server provider configuration atom
 */
export const reactServerOptions = $atom({
  name: "alepha.react.server.options",
  schema: z.object({
    publicDir: z.string(),
    staticServer: z.object({
      disabled: z.boolean(),
      path: z.string().describe("URL path where static files will be served."),
    }),
    renderTimeout: z
      .integer()
      .min(0)
      .optional()
      .describe(
        "Milliseconds a page render may run, loaders included, before it is aborted, whether or not the visitor is still there. 0 turns it off.",
      ),
  }),
  default: {
    publicDir: "public",
    staticServer: {
      disabled: false,
      path: "/",
    },
    renderTimeout: 60_000,
  },
  serverOnly: true,
});

export type ReactServerProviderOptions = Infer<
  typeof reactServerOptions.schema
>;

declare module "alepha" {
  interface State {
    [reactServerOptions.key]: ReactServerProviderOptions;
  }
}
