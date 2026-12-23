import {
  $inject,
  $store,
  Alepha,
  PipelineHandler,
  ReadRecorder,
  RuntimeRulesProvider,
} from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { $logger } from "alepha/logger";
import { ServerHeadProvider } from "alepha/react/head";
import { type ServerHandler, ServerHelmetProvider } from "alepha/server";
import { ServerLinksProvider } from "alepha/server/links";

import { Redirection } from "../errors/Redirection.ts";
import {
  PageCacheSink,
  ReactPageCacheProvider,
} from "../providers/ReactPageCacheProvider.ts";
import {
  type PageRoute,
  ReactPageProvider,
  type ReactRouterState,
  reactPageOptions,
} from "../providers/ReactPageProvider.ts";
import { ReactServerTemplateProvider } from "../providers/ReactServerTemplateProvider.ts";
import { RouterLocaleProvider } from "../providers/RouterLocaleProvider.ts";
import { SSRManifestProvider } from "../providers/SSRManifestProvider.ts";
import { ReactAnonymousCacheService } from "./ReactAnonymousCacheService.ts";
import { ReactSsrRenderer } from "./ReactSsrRenderer.ts";

/**
 * Builds HTTP page route handlers (streaming with early head, buffered SSR,
 * page cache integration, static-file probe skipping, read recording, and
 * guard denial handling) for {@link ReactServerProvider}.
 */
export class ReactSsrRequestHandler {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly pageApi = $inject(ReactPageProvider);
  protected readonly templateProvider = $inject(ReactServerTemplateProvider);
  protected readonly serverHeadProvider = $inject(ServerHeadProvider);
  protected readonly ssrManifestProvider = $inject(SSRManifestProvider);
  protected readonly localeProvider = $inject(RouterLocaleProvider);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly pageCache = $inject(ReactPageCacheProvider);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly helmet = $inject(ServerHelmetProvider);
  protected readonly renderer = $inject(ReactSsrRenderer);
  protected readonly anonymousCache = $inject(ReactAnonymousCacheService);
  protected readonly pageOptions = $store(reactPageOptions);

  protected hasServerLinksProvider = false;
  protected notFoundHandler?: ServerHandler;

  /**
   * Cache container-level checks once pages are registered.
   */
  public prepare(): void {
    this.hasServerLinksProvider = this.alepha.has(ServerLinksProvider);
  }

  /**
   * Build the full server handler for a `$page` route, including middleware,
   * guard-denial handling, read recording, and static-file skip.
   */
  public createPageRouteHandler(page: PageRoute): ServerHandler {
    const serverMiddleware = this.renderer.collectMiddleware(page);
    const rawHandler = this.createHandler(page);
    return this.withStaticFileSkip(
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
  }

  /**
   * A page answered with the app's empty document: no guard, no loader and no
   * render on the server, all of them left to the browser.
   */
  public createShellRouteHandler(
    page: PageRoute,
    document: () => string,
  ): ServerHandler {
    return this.withStaticFileSkip(page, ({ reply }) => {
      reply.headers["content-type"] = "text/html; charset=utf-8";
      reply.headers["cache-control"] = "no-store";
      return document();
    });
  }

  protected resolveStaticFilePattern(): RegExp | false {
    const pattern = this.pageOptions.staticFilePattern;
    if (!pattern) return false;
    return new RegExp(pattern);
  }

  protected withStaticFileSkip(
    route: PageRoute,
    handler: ServerHandler,
  ): ServerHandler {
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

  protected withReadRecording(handler: ServerHandler): ServerHandler {
    return async (serverRequest) => {
      this.alepha.store.startRecording(
        new ReadRecorder(!this.alepha.isProduction()),
      );
      return handler(serverRequest);
    };
  }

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

  protected resolveNotFoundRoute(): PageRoute | undefined {
    const pages = this.pageApi.getPages();
    return (
      pages.find((page) => page.name === "notFound") ??
      pages.find((page) => page.match === "/*")
    );
  }

  /**
   * Create the core SSR request handler for a page route.
   */
  public createHandler(route: PageRoute): ServerHandler {
    return async (serverRequest) => {
      const { url, reply, query, params } = serverRequest;
      const unit = this.runtimeRules.currentUnit();
      if (unit) {
        unit.state.page = true;
      }

      this.log.trace("Rendering page", { name: route.name });

      if (this.localeProvider.enabled) {
        this.localeProvider.adopt(url.pathname);
      }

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

      if (this.hasServerLinksProvider) {
        this.alepha.store.set(
          "alepha.server.request.apiLinks",
          await this.alepha.inject(ServerLinksProvider).getCachedUserApiLinks({
            user: serverRequest.user,
            authorization: serverRequest.headers.authorization,
          }),
        );
      }

      await this.alepha.events.emit("react:server:render:begin", {
        request: serverRequest,
        state,
      });

      const recorder = this.alepha.store.recorder();
      if (recorder) {
        recorder.writesTracked = true;
      }

      Object.assign(reply.headers, ReactAnonymousCacheService.SSR_HEADERS);

      const dev = !this.alepha.isProduction();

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
          this.anonymousCache.serveCachedPage(serverRequest, entry, cached);
          return;
        }
      }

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
      const lang = this.pageCache.lang();
      const renderRoute = (r: PageRoute, req: typeof serverRequest) =>
        this.createHandler(r)(req);

      if (route.stream === false) {
        const deadline = this.renderer.renderDeadline(route);
        const { redirect, reactStream } = await this.renderer
          .underDeadline(deadline, () => this.renderer.renderPage(route, state))
          .catch((error: unknown) => {
            deadline.clear();
            throw error;
          });
        if (redirect) {
          deadline.clear();
          reply.status = 302;
          reply.headers.location = redirect;
          return;
        }

        const html = await this.renderer
          .streamToString(
            this.templateProvider.createHtmlStream(reactStream!, state, {
              hydration: true,
              sink,
            }),
          )
          .finally(deadline.clear);

        route.onServerResponse?.(serverRequest);
        if (recorder && dev) {
          reply.headers["x-alepha-cache"] = this.anonymousCache.describeVerdict(
            recorder,
            outcome,
          );
          this.anonymousCache.logVerdict(route, recorder);
        }
        reply.body = html;
        if (sink && cached && recorder) {
          await this.anonymousCache.storePage(
            route,
            serverRequest,
            state,
            recorder,
            sink,
            { ...cached, lang },
            renderRoute,
          );
        }
        return;
      }

      let globalHead = this.serverHeadProvider.resolveGlobalHead();

      if (this.localeProvider.enabled) {
        globalHead = {
          ...globalHead,
          htmlAttributes: {
            ...globalHead?.htmlAttributes,
            lang: this.localeProvider.current,
          },
        };
      }

      const preloadHead = this.templateProvider.renderHeadContent({
        link: this.ssrManifestProvider.collectPreloadLinks(route),
      });

      const deadline = this.renderer.renderDeadline(route);

      const htmlStream = this.templateProvider.createEarlyHtmlStream(
        globalHead,
        async () => {
          const result = await this.renderer
            .underDeadline(deadline, () =>
              this.renderer.renderPage(route, state, {
                preloadLinks: false,
                streamed: true,
              }),
            )
            .catch((error: unknown) => {
              deadline.clear();
              throw error;
            });

          if (result.redirect) {
            deadline.clear();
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
            deadline.clear();
            if (error instanceof Redirection) {
              this.log.debug("Streaming resulted in redirection", {
                redirect: error.data.redirect,
              });
            }
          },
        },
      );

      this.log.trace("Page streaming started (early head optimization)");
      route.onServerResponse?.(serverRequest);
      if (recorder && dev) {
        reply.headers["x-alepha-cache"] = outcome;
      }
      if (sink && cached && recorder) {
        this.background.defer(() =>
          this.anonymousCache.storePage(
            route,
            serverRequest,
            state,
            recorder,
            sink,
            { ...cached, lang },
            renderRoute,
          ),
        );
      }
      reply.body = htmlStream.pipeThrough(
        new TransformStream({
          flush: () => {
            deadline.clear();
            this.log.info("Page streaming completed", { name: route.name });
            this.anonymousCache.logVerdict(route, recorder);
          },
        }),
      );
    };
  }
}
