import { $inject, Alepha, type ReadRecorder } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { ServerReply, type ServerRequest } from "alepha/server";
import { Tracer } from "alepha/tracing";

import {
  type PageCacheEntry,
  type PageCacheSink,
  ReactPageCacheProvider,
} from "../providers/ReactPageCacheProvider.ts";
import type {
  PageRoute,
  ReactRouterState,
} from "../providers/ReactPageProvider.ts";
import { ReactServerTemplateProvider } from "../providers/ReactServerTemplateProvider.ts";
import { ReactDeferred } from "./ReactDeferred.ts";
import { ReactSsrRenderer } from "./ReactSsrRenderer.ts";

/**
 * Orchestrates serving, storing, and anonymously verifying cached SSR pages on
 * top of {@link ReactPageCacheProvider}.
 */
export class ReactAnonymousCacheService {
  /**
   * SSR response headers - pre-allocated to avoid object creation per request.
   */
  public static readonly SSR_HEADERS = {
    "content-type": "text/html",
    "cache-control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    pragma: "no-cache",
    expires: "0",
  } as const;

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
    "content-security-policy",
  ]);

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly templateProvider = $inject(ReactServerTemplateProvider);
  protected readonly pageCache = $inject(ReactPageCacheProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly tracer = $inject(Tracer);
  protected readonly deferred = $inject(ReactDeferred);
  protected readonly renderer = $inject(ReactSsrRenderer);

  /**
   * The development `x-alepha-cache` value for a render whose verdict is known.
   */
  public describeVerdict(recorder: ReadRecorder, outcome: string): string {
    const read = recorder.describe();
    return `${outcome}; verdict=${recorder.verdict()}${read ? `; read=${read}` : ""}`;
  }

  /**
   * Report a finished render's verdict, in development only.
   */
  public logVerdict(
    route: PageRoute,
    recorder: ReadRecorder | undefined,
  ): void {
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
   * Answer from the page cache: the stored shared bytes, a private script
   * built for this request, the closing tags. No loader, no React.
   */
  public serveCachedPage(
    serverRequest: ServerRequest,
    entry: PageCacheEntry,
    plan: { key: string; ttlMs: number },
  ): void {
    const { reply } = serverRequest;
    reply.status = entry.status;
    const { at, ...stored } = entry;
    Object.assign(
      reply.headers,
      stored.headers,
      ReactAnonymousCacheService.SSR_HEADERS,
    );
    if (!this.alepha.isProduction()) {
      reply.headers["x-alepha-cache"] = `hit; verdict=${entry.verdict}`;
    }
    reply.body =
      entry.head + this.templateProvider.renderPrivateScript() + entry.tail;

    if (this.pageCache.edge()) {
      reply.headers[ReactAnonymousCacheService.EDGE_HIT_HEADER] = "1";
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
          reply.headers[ReactAnonymousCacheService.EDGE_STORE_HEADER] =
            `${Math.floor(remaining / 1000)};${at};${encodeURIComponent(plan.key)}`;
        }
      }
    }
  }

  /**
   * Write a finished render to the page cache, if it may be shared: a clean
   * render, a 200, no `Set-Cookie`, no CSP nonce leakage, and a non-personal
   * verdict (plus anonymous byte-equality check outside production).
   */
  public async storePage(
    route: PageRoute,
    serverRequest: ServerRequest,
    state: ReactRouterState,
    recorder: ReadRecorder,
    sink: PageCacheSink,
    plan: { key: string; ttlMs: number; lang?: string },
    renderRoute: (route: PageRoute, request: ServerRequest) => unknown,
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
        !ReactAnonymousCacheService.UNCACHED_HEADERS.has(name.toLowerCase())
      ) {
        headers[name] = value as string | string[];
      }
    }

    const parts = sink.parts();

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

    if (this.pageCache.anonymousCheck) {
      const difference = await this.renderAnonymously(
        route,
        serverRequest,
        plan.lang,
        parts.head + parts.tail,
        renderRoute,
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
   * the visitor's state, and return where the shared bytes first differ.
   */
  public async renderAnonymously(
    route: PageRoute,
    serverRequest: ServerRequest,
    lang: string | undefined,
    shared: string,
    renderRoute: (route: PageRoute, request: ServerRequest) => unknown,
  ): Promise<{ at: number; cached: string; anonymous: string } | undefined> {
    const html = await this.alepha.context.runIsolated(() =>
      this.tracer.startRoot(
        `page cache anonymous render ${route.name}`,
        {},
        () => this.renderAnonymousHtml(route, serverRequest, lang, renderRoute),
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

  protected async renderAnonymousHtml(
    route: PageRoute,
    serverRequest: ServerRequest,
    lang: string | undefined,
    renderRoute: (route: PageRoute, request: ServerRequest) => unknown,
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

    await renderRoute(route, request);
    const body = reply.body as string | ReadableStream<Uint8Array> | undefined;
    if (body === undefined) {
      return "";
    }
    return typeof body === "string" ? body : this.renderer.streamToString(body);
  }
}
