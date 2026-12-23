import { join } from "node:path";

import { $hook, $inject, $store, Alepha, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { ServerHeadProvider, type SimpleHead } from "alepha/react/head";
import {
  ServerHelmetProvider,
  type ServerRequestData,
  ServerRouterProvider,
} from "alepha/server";
import {
  EmbeddedStaticFileSource,
  ServerStaticProvider,
  type StaticFileSource,
  staticEmbeddedAtom,
} from "alepha/server/static";
import { FileSystemProvider } from "alepha/system";

import { reactServerOptions } from "../atoms/reactServerOptions.ts";
import { PAGE_ROUTE, type PageServerRoute } from "../constants/PAGE_ROUTE.ts";
import {
  $page,
  type PagePrimitiveRenderOptions,
  type PagePrimitiveRenderResult,
} from "../primitives/$page.ts";
import { ReactAnonymousCacheService } from "../services/ReactAnonymousCacheService.ts";
import { ReactSsrRenderer } from "../services/ReactSsrRenderer.ts";
import { ReactSsrRequestHandler } from "../services/ReactSsrRequestHandler.ts";
import { ReactSsrTestRenderer } from "../services/ReactSsrTestRenderer.ts";
import { type PageRoute, ReactPageProvider } from "./ReactPageProvider.ts";
import { ReactServerTemplateProvider } from "./ReactServerTemplateProvider.ts";
import { RouterLocaleProvider } from "./RouterLocaleProvider.ts";
import { SSRManifestProvider } from "./SSRManifestProvider.ts";

export {
  type ReactServerProviderOptions,
  type RenderDeadline,
  reactServerOptions,
} from "../atoms/reactServerOptions.ts";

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
   * Internal header: this response is a page cache hit. Read and removed by
   * the generated Cloudflare worker, which then leaves the D1 bookmark alone.
   */
  public static readonly EDGE_HIT_HEADER =
    ReactAnonymousCacheService.EDGE_HIT_HEADER;

  /**
   * Internal header: `<seconds>;<written at>;<key>`, the edge may store this
   * whole response for that long. Read and removed by the generated worker.
   */
  public static readonly EDGE_STORE_HEADER =
    ReactAnonymousCacheService.EDGE_STORE_HEADER;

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
  protected readonly helmet = $inject(ServerHelmetProvider);
  protected readonly requestHandler = $inject(ReactSsrRequestHandler);
  protected readonly renderer = $inject(ReactSsrRenderer);
  protected readonly testRenderer = $inject(ReactSsrTestRenderer);

  protected readonly options = $store(reactServerOptions);

  /**
   * Configure the React server provider.
   */
  public readonly onConfigure = $hook({
    on: "configure",
    handler: async () => {
      this.registerCspHashes();

      const pages = this.alepha.primitives($page);
      const deferred = this.pageApi.hasDeclaredPages();
      const ssrEnabled = pages.length > 0 || deferred;

      let root = "";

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

      this.log.info("SSR is disabled");
    },
  });

  /**
   * Allow the framework's constant inline scripts under the CSP by their SHA-256.
   */
  protected registerCspHashes(): void {
    this.helmet.addCspScriptHash(this.templateProvider.bootSignalScript);
    for (const script of this.serverHeadProvider.constantInlineScripts()) {
      this.helmet.addCspScriptHash(
        this.templateProvider.escapeInlineScript(script),
      );
    }
  }

  /**
   * Register a placeholder catch-all that lazily creates declared page routers
   * on the first page request.
   */
  protected registerPagesOnFirstRequest(): void {
    this.pageApi.onPagesBuilt = () => this.registerPages();
    this.serverRouterProvider.createPlaceholder(
      "GET",
      "/*",
      (request: ServerRequestData) => {
        this.pageApi.ensurePages();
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
    this.registerCspHashes();
    this.setupEarlyHeadContent();
    this.requestHandler.prepare();
    this.registerBrowserEnvRoute();

    const shell = this.ssrManifestProvider.getManifest().shell;

    for (const page of this.pageApi.getPages()) {
      if (page.component || page.lazy || page.redirect) {
        this.log.debug(`+ ${page.match} -> ${page.name}`);

        const handler = shell
          ? this.requestHandler.createShellRouteHandler(page, () =>
              this.renderShell({
                viewport: shell.viewport,
                head: this.templateProvider.browserEnvHead(),
              }),
            )
          : this.requestHandler.createPageRouteHandler(page);

        this.serverRouterProvider.createRoute(
          this.markAsPage(
            {
              ...page,
              schema: undefined,
              static: undefined,
              method: "GET",
              path: page.match,
              handler,
            },
            page,
          ),
        );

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
   * holds them, for a page that was prerendered at build time.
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
   * The body of a `config.js`: one global holding `values`.
   */
  public browserEnvScript(values: Record<string, string>): string {
    return `globalThis.${Alepha.BROWSER_ENV_GLOBAL} = ${JSON.stringify(values).replace(/</g, "\\u003c")};\n`;
  }

  protected markAsPage<T extends object>(config: T, page: PageRoute): T {
    (config as T & PageServerRoute)[PAGE_ROUTE] = page;
    return config;
  }

  /**
   * Set up early head content with entry assets.
   */
  protected setupEarlyHeadContent(override?: SimpleHead): void {
    const globalHead = {
      ...this.serverHeadProvider.resolveGlobalHead(),
      ...override,
    };
    const manifest = this.ssrManifestProvider.getManifest();
    const faviconTag = this.buildFaviconTag(manifest.favicon);

    if (manifest.devHead) {
      for (const script of this.serverHeadProvider.inlineScriptsOf(
        manifest.devHead,
      )) {
        this.helmet.addCspScriptHash(script);
      }
      const devContent = faviconTag
        ? `${faviconTag}\n${manifest.devHead}\n`
        : `${manifest.devHead}\n`;
      this.templateProvider.setEarlyHeadContent(devContent, globalHead);
      this.templateProvider.setErrorHeadContent(
        faviconTag ? `${faviconTag}\n` : "",
        globalHead,
      );
      this.log.debug("Early head content set (dev mode)");
      return;
    }

    const parts: string[] = [];
    if (faviconTag) {
      parts.push(faviconTag);
    }
    const assets = this.ssrManifestProvider.getEntryAssets();
    if (assets) {
      assets.css.forEach((css, i) => {
        const integrity = assets.cssIntegrity?.[i];
        parts.push(
          integrity
            ? `<link rel="stylesheet" href="${css}" integrity="${integrity}" crossorigin="">`
            : `<link rel="stylesheet" href="${css}">`,
        );
      });
    }

    const styleOnlyParts = [...parts];

    if (assets?.js && assets.jsIntegrity) {
      parts.push(
        `<link rel="modulepreload" href="${assets.js}" integrity="${assets.jsIntegrity}">`,
      );
    }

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

  protected readonly onShell = $hook({
    on: "react:shell:render:before",
    handler: (event) => {
      event.html = this.renderShell({ viewport: event.viewport });
    },
  });

  /**
   * The application's document with an empty root, rendered without any page.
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
      if (opts.viewport) {
        this.setupEarlyHeadContent();
      }
    }
  }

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

  protected async configureStaticServer(
    root: string,
    source?: StaticFileSource,
  ) {
    await this.serverStaticProvider.createStaticServer(
      {
        root,
        headersFile: true,
        cacheControl: {
          maxAge: [1, "hour"],
          immutable: true,
        },
        ...this.options.staticServer,
      },
      source,
    );
  }

  /**
   * Test API: render a registered page to an HTML string.
   * Uses the same streaming code path as production, then collects to string.
   *
   * @param name - Page name to render
   * @param options - Render options (params, query, html, hydration)
   */
  public render(
    name: string,
    options: PagePrimitiveRenderOptions = {},
  ): Promise<PagePrimitiveRenderResult> {
    return this.testRenderer.render(name, options);
  }

  /**
   * Collect a ReadableStream into a string.
   */
  protected streamToString(
    stream: ReadableStream<Uint8Array>,
  ): Promise<string> {
    return this.renderer.streamToString(stream);
  }
}
