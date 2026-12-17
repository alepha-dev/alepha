import {
  $inject,
  $store,
  Alepha,
  type Middleware,
  RuntimeRulesProvider,
  TimeoutError,
} from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { ServerHeadProvider } from "alepha/react/head";
import { Tracer } from "alepha/tracing";

import {
  type RenderDeadline,
  reactServerOptions,
} from "../atoms/reactServerOptions.ts";
import { Redirection } from "../errors/Redirection.ts";
import { ReactDomServerProvider } from "../providers/ReactDomServerProvider.ts";
import { ReactPageCacheProvider } from "../providers/ReactPageCacheProvider.ts";
import {
  type PageRoute,
  ReactPageProvider,
  type ReactRouterState,
} from "../providers/ReactPageProvider.ts";
import { ReactServerTemplateProvider } from "../providers/ReactServerTemplateProvider.ts";
import { RouterLocaleProvider } from "../providers/RouterLocaleProvider.ts";
import { SSRManifestProvider } from "../providers/SSRManifestProvider.ts";
import { ReactDeferred } from "./ReactDeferred.ts";

/**
 * Core SSR rendering pipeline shared by production HTTP streaming, non-streaming
 * buffered SSR, anonymous page-cache verification, and the test `render()` API.
 */
export class ReactSsrRenderer {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly pageApi = $inject(ReactPageProvider);
  protected readonly templateProvider = $inject(ReactServerTemplateProvider);
  protected readonly serverHeadProvider = $inject(ServerHeadProvider);
  protected readonly ssrManifestProvider = $inject(SSRManifestProvider);
  protected readonly localeProvider = $inject(RouterLocaleProvider);
  protected readonly tracer = $inject(Tracer);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly reactDomServer = $inject(ReactDomServerProvider);
  protected readonly pageCache = $inject(ReactPageCacheProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly deferred = $inject(ReactDeferred);
  protected readonly options = $store(reactServerOptions);

  /**
   * Collect middleware from the entire parent chain + the page itself.
   * Parent middleware runs first (outermost -> innermost -> page).
   */
  public collectMiddleware(page: PageRoute): Middleware[] {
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
   * The deadline of one page render: a signal that aborts with a
   * {@link TimeoutError} once `renderTimeout` has passed since the render
   * started, whether or not the visitor is still there.
   */
  public renderDeadline(route: PageRoute): RenderDeadline {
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
   */
  public underDeadline<R>(deadline: RenderDeadline, fn: () => R): R {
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
   * The app's own address, from `PUBLIC_URL`, or nothing when it is not set.
   */
  public publicOrigin(): string | undefined {
    const url = String(this.alepha.env.PUBLIC_URL ?? "").replace(/\/+$/, "");
    return url || undefined;
  }

  /**
   * Inject SEO `hreflang` alternate links and `<html lang>` for the current
   * route when locale-prefix routing is enabled.
   */
  public injectLocaleHead(state: ReactRouterState): void {
    if (!this.localeProvider.enabled) {
      return;
    }

    const { search } = state.url;
    const origin =
      this.publicOrigin() ?? this.pageCache.requestOrigin(state.url);
    const canonical = this.localeProvider.detect(state.url.pathname).pathname;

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
   * Core page rendering logic shared between SSR handler and static prerendering.
   */
  public async renderPage(
    route: PageRoute,
    state: ReactRouterState,
    options: { preloadLinks?: boolean; streamed?: boolean } = {},
  ): Promise<{ redirect?: string; reactStream?: ReadableStream<Uint8Array> }> {
    const unit = this.runtimeRules.currentUnit();
    const result = await this.renderLayersAndShell(route, state, options);
    if (unit) {
      unit.state.pageReadyMs = this.runtimeRules.now() - unit.startedAt;
    }
    return result;
  }

  protected async renderLayersAndShell(
    route: PageRoute,
    state: ReactRouterState,
    options: { preloadLinks?: boolean; streamed?: boolean },
  ): Promise<{ redirect?: string; reactStream?: ReadableStream<Uint8Array> }> {
    const { redirect } = await this.pageApi.createLayers(route, state);
    if (redirect) {
      this.log.debug("Loader resulted in redirection", { redirect });
      return { redirect };
    }

    if (!this.tracer.recording) {
      return this.renderStream(route, state, options);
    }
    return this.tracer.span(`render ${route.name}`, () =>
      this.renderStream(route, state, options),
    );
  }

  protected async renderStream(
    route: PageRoute,
    state: ReactRouterState,
    options: { preloadLinks?: boolean; streamed?: boolean },
  ): Promise<{ reactStream?: ReadableStream<Uint8Array> }> {
    this.serverHeadProvider.fillHead(state);

    if (options.preloadLinks !== false) {
      const preloadLinks = this.ssrManifestProvider.collectPreloadLinks(route);
      if (preloadLinks.length > 0) {
        state.head ??= {};
        state.head.link = [...(state.head.link ?? []), ...preloadLinks];
      }
    }

    this.injectLocaleHead(state);

    const deferred = this.deferred.has(state.layers);

    if (deferred && !this.pageApi.isSSR(route)) {
      await this.deferred.settle(state.layers);
    }

    const element = this.pageApi.root(state);
    this.alepha.store.set("alepha.react.router.state", state);
    this.alepha.store.set(
      "alepha.react.router.streamed",
      options.streamed === true,
    );

    const { renderToReadableStream } = await this.reactDomServer.load();

    const reactStream = await renderToReadableStream(element, {
      signal: this.alepha.context.signal,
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
        }
      },
    });

    if (deferred && !options.streamed) {
      await (reactStream as ReadableStream & { allReady: Promise<void> })
        .allReady;
    }

    return { reactStream };
  }

  /**
   * Collect a ReadableStream into a string.
   * Shared by production non-streaming SSR, anonymous cache diffing, and the
   * test `render()` API.
   */
  public async streamToString(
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
