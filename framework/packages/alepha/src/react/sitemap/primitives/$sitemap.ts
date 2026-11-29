import type { PrimitiveSide } from "alepha";
import {
  $inject,
  createPrimitive,
  MIDDLEWARE_PROTECTED,
  Primitive,
} from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { KIND, OPTIONS } from "alepha/internal";
import { type PageRoute, ReactPageProvider } from "alepha/react/router";
import { type ServerRequest, ServerRouterProvider } from "alepha/server";

/**
 * Expose a `sitemap.xml` generated from the application's `$page` primitives.
 *
 * Registers a `GET /sitemap.xml` route that reads every registered page and
 * emits a standard XML sitemap. A page behind a guard (`use: [$secure()]`,
 * on the page or on a layout above it) is left out. Marked `static` by
 * default, so the build
 * prerenders it to `dist/public/sitemap.xml`. That file is what a built server
 * answers with too, because static files mount over the route, so its
 * `hostname` and `<lastmod>` are the build's. `alepha dev` answers live, and so
 * does a built server with `static: false`.
 *
 * Without `lastmod`, every URL carries the date the sitemap was built, which
 * says nothing about any one page. With it, each URL carries the date its
 * content last changed, and a URL it has no date for carries none. `exclude`
 * leaves a URL out.
 *
 * The hostname comes from `options.hostname`, falling back to `PUBLIC_URL`, then
 * to `""` (relative URLs). URLs that no page answers, a feed or an
 * `llms.txt`, are listed through `options.urls`.
 *
 * @example
 * ```ts
 * import { $sitemap } from "alepha/react/sitemap";
 *
 * class AppRouter {
 *   sitemap = $sitemap();
 * }
 * ```
 */
export const $sitemap = (
  options: SitemapPrimitiveOptions = {},
): SitemapPrimitive => {
  return createPrimitive(SitemapPrimitive, options);
};

// ---------------------------------------------------------------------------------------------------------------------

export interface SitemapPrimitiveOptions {
  /**
   * Absolute base URL used to build `<loc>` entries (e.g. "https://alepha.dev").
   *
   * Defaults to `PUBLIC_URL`, then to `""` (relative URLs).
   */
  hostname?: string;

  /**
   * Extra URLs to list after the pages: files and routes that are not a
   * `$page`, such as `/llms.txt`. A path is joined to the hostname like a
   * page's; an absolute URL is listed as is.
   *
   * @example ["/llms.txt", "/feed.xml"]
   */
  urls?: string[];

  /**
   * When the content at a URL last changed, as a W3C date (`2026-11-29`) or
   * datetime. Called with the path of each URL (`/blog/hello`, percent-encoded
   * as in its `<loc>`; an absolute URL from `urls` as given).
   *
   * A search engine only trusts `<lastmod>` when it tracks real changes, so
   * with this option a URL it answers `undefined` for is listed with no
   * `<lastmod>` at all, instead of the build's date.
   *
   * @example
   * ```ts
   * lastmod: (path) => posts.find((post) => `/blog/${post.slug}` === path)?.date
   * ```
   */
  lastmod?: (path: string) => string | undefined;

  /**
   * Leave a URL out of the sitemap. Called with the path of each URL, as
   * `lastmod` is; `true` drops it.
   *
   * For a page that is published but not meant for a search engine, one
   * marked `noindex`: listing it asks a crawler to index a page that then
   * tells it not to.
   *
   * @example
   * ```ts
   * exclude: (path) => path.startsWith("/drafts/")
   * ```
   */
  exclude?: (path: string) => boolean;

  /**
   * Route path the sitemap is served at.
   *
   * @default "/sitemap.xml"
   */
  path?: string;

  /**
   * Prerender the sitemap to a static file at build time.
   *
   * With `false` the build writes no file, so a built server generates the
   * sitemap per request, and a static site, having no server, has none.
   *
   * @default true
   */
  static?: boolean;
}

// ---------------------------------------------------------------------------------------------------------------------

export class SitemapPrimitive extends Primitive<SitemapPrimitiveOptions> {
  /**
   * `boot` for the pure controller rule: read by $robots and the prerender at boot.
   */
  public static override readonly side: PrimitiveSide = "boot";

  protected readonly router = $inject(ServerRouterProvider);
  protected readonly pageProvider = $inject(ReactPageProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected onInit() {
    this.router.createRoute({
      method: "GET",
      path: this.options.path ?? "/sitemap.xml",
      static: this.options.static ?? true,
      silent: true,
      handler: (request: ServerRequest) => {
        request.reply.setHeader("content-type", "application/xml");
        return this.buildSitemap();
      },
    });
  }

  /**
   * Render the sitemap to its path and body. Used by the build to snapshot the
   * sitemap to a static file.
   */
  public prerender(): { path: string; body: string } {
    return {
      path: this.options.path ?? "/sitemap.xml",
      body: this.buildSitemap(),
    };
  }

  /**
   * Build the sitemap XML from the application's page primitives.
   */
  protected buildSitemap(): string {
    const hostname =
      this.options.hostname ?? String(this.alepha.env.PUBLIC_URL ?? "");
    const pages = this.getSitemapPages();
    return this.generateSitemapFromPages(pages, hostname);
  }

  /**
   * Select the pages that should appear in the sitemap.
   *
   * Reads the router's compiled routes rather than the `$page` primitives, so
   * every decision below is made on the path a visitor would actually request.
   * A page's own `path` is only its last segment - `/intro` under two layouts
   * answers on `/docs/guides/intro` - and every one of these rules changes
   * answer depending on which of the two it is asked about: a parameter can sit
   * anywhere in the chain, and so can a wildcard.
   *
   * Excludes layout pages (those with children), wildcard paths, `/404`, and
   * every page that is not open to all (see {@link isGuarded}).
   * Parameterized pages are included only when they declare `static.entries`.
   */
  protected getSitemapPages(): any[] {
    return this.pageProvider.routes.filter((route: any) => {
      const path: string = route.match ?? "";
      if (route.children?.length) {
        return false;
      }
      if (path.includes("*")) {
        return false;
      }
      if (path === "/404") {
        return false;
      }
      if (this.isGuarded(route)) {
        return false;
      }
      if (!this.hasParams(route)) {
        return true;
      }
      if (
        route.static &&
        typeof route.static === "object" &&
        route.static.entries
      ) {
        return true;
      }
      return false;
    }) as any[];
  }

  /**
   * Whether a page turns some visitors away, itself or through a layout above
   * it: the sitemap is an invitation to crawl, and listing such a page also
   * publishes the map of the back office.
   *
   * A level is guarded when its `use` holds a middleware declaring
   * {@link MIDDLEWARE_PROTECTED}: what `$secure` does, and what any gate
   * that refuses a visitor for who they are should. The flag is the one
   * thing read, never a middleware's name (as `ReactPageProvider.isSSR`),
   * so a guard that does not declare it is not seen. Neither is `can`, which
   * is a navigation affordance and no guard: a login page hidden from
   * signed-in visitors is a public page.
   */
  protected isGuarded(route: PageRoute): boolean {
    let current: PageRoute | undefined = route;
    while (current) {
      for (const middleware of current.use ?? []) {
        if (middleware[OPTIONS]?.meta?.[MIDDLEWARE_PROTECTED] === "true") {
          return true;
        }
      }
      current = current.parent;
    }
    return false;
  }

  protected generateSitemapFromPages(pages: any[], baseUrl: string): string {
    const urls: string[] = [];
    // The path each URL was built from, for `options.lastmod`.
    const paths = new Map<string, string>();
    const normalizedBaseUrl = baseUrl.replace(/\/$/, "");

    for (const route of pages) {
      if (!this.hasParams(route)) {
        const path = route.match || "";
        const url = `${normalizedBaseUrl}${path === "" ? "/" : path}`;
        urls.push(url);
        paths.set(url, path === "" ? "/" : path);
      } else {
        // `getSitemapPages` keeps a parameterized page only for its entries.
        for (const entry of route.static?.entries ?? []) {
          const path = this.buildPathFromParams(
            route.match || "",
            entry.params || {},
          );
          // An entry naming only the page's own parameters leaves a parent's
          // `:orgId` sitting in the path. A `<loc>` with a colon token in it is
          // not a URL, so there is nothing to publish.
          if (this.containsParam(path)) {
            continue;
          }
          const url = `${normalizedBaseUrl}${path}`;
          urls.push(url);
          paths.set(url, path);
        }
      }
    }

    for (const url of this.options.urls ?? []) {
      if (/^https?:\/\//.test(url)) {
        urls.push(url);
        continue;
      }
      const path = url.startsWith("/") ? url : `/${url}`;
      urls.push(`${normalizedBaseUrl}${path}`);
      paths.set(`${normalizedBaseUrl}${path}`, path);
    }

    // Once each: two entries differing only by their query share a `<loc>`.
    const exclude = this.options.exclude;
    const listed = exclude
      ? urls.filter((url) => !exclude(paths.get(url) ?? url))
      : urls;
    return this.buildSitemapXml([...new Set(listed)], paths);
  }

  /**
   * Whether a page carries route parameters, and so cannot be listed unless
   * it enumerates its own URLs through `static.entries`.
   *
   * The path is consulted as well as the schema because `schema.params` is
   * optional: `$page({ path: "/blog/:slug" })` routes perfectly well without
   * one, and used to reach the sitemap as the literal `/blog/:slug`. Nothing
   * failed, nothing warned, and the 404 surfaced only in Search Console.
   *
   * The FULL path, not the page's own segment: a page can be entirely static
   * and still have no concrete URL, because a layout above it holds the
   * parameter. `schema` only ever describes a page's own parameters, so it
   * cannot answer this on its own.
   */
  protected hasParams(route: {
    match?: string;
    path?: string;
    schema?: any;
  }): boolean {
    if (route.schema?.params) {
      return true;
    }
    return this.containsParam(route.match ?? route.path ?? "");
  }

  /**
   * Anchored on the slash so a literal colon inside a segment ("/foo:bar")
   * stays a static URL. Route parameters are always "/:name".
   */
  protected containsParam(path: string): boolean {
    return /\/:[^/]+/.test(path);
  }

  /**
   * Same substitution rules as `ReactPageProvider.compile`: whole-token
   * match, `$&` kept literal, values percent-encoded. A sitemap `<loc>` has to
   * be a valid URL, and a slug with a space or a slash produced neither.
   */
  protected buildPathFromParams(
    pathPattern: string,
    params: Record<string, any>,
  ): string {
    const path = pathPattern.replace(/:([A-Za-z0-9_]+)/g, (match, key) =>
      Object.hasOwn(params, key)
        ? encodeURIComponent(String(params[key]))
        : match,
    );
    return path || "/";
  }

  protected buildSitemapXml(
    urls: string[],
    paths: Map<string, string> = new Map(),
  ): string {
    const built = this.dateTime.now().format("YYYY-MM-DD");
    const lastmod = this.options.lastmod;
    const urlEntries = urls
      .map((url) => {
        // The app's own date, or none: a build date beside real ones would
        // read as a change on every deploy.
        const date = lastmod ? lastmod(paths.get(url) ?? url) : built;
        const tag = date
          ? `\n    <lastmod>${this.escapeXml(date)}</lastmod>`
          : "";
        return `  <url>\n    <loc>${this.escapeXml(url)}</loc>${tag}\n  </url>`;
      })
      .join("\n");

    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlEntries}
</urlset>`;
  }

  protected escapeXml(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
}

$sitemap[KIND] = SitemapPrimitive;
