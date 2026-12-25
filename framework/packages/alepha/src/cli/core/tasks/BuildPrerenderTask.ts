import { dirname } from "node:path";

import { $inject, type Alepha, AlephaError } from "alepha";
import { FileSystemProvider } from "alepha/system";

import { BuildTask, type BuildTaskContext } from "./BuildTask.ts";

/**
 * Pre-render static pages and routes defined in the Alepha application.
 *
 * Two passes, both writing into `dist/public`:
 * - **pages**: every `$page` with `static: true` is rendered to an HTML file
 *   (supports parameterized routes via `static.entries`).
 * - **routes**: every `static` route primitive (a `$route({ static: true })`,
 *   a `$sitemap` unless it says `static: false`, a `$serviceWorker`) is
 *   invoked in-process and each body it renders written verbatim to `{path}`
 *   (e.g. `sitemap.xml`, `robots.txt`, `sw.js` and `sw-shell.html`).
 *
 * Both passes read the primitive registry and call a method on the already
 * created primitive instances: no provider is re-injected, so this works in
 * the build's configured-but-not-started container.
 *
 * ## ⚠️ `configure` runs, `start` never does
 *
 * A page is rendered in a container that has emitted `configure` and nothing
 * after it. Whatever a `start` or `ready` hook puts in the store is therefore
 * absent from every prerendered file, while the browser, which does run
 * `start` before hydrating, has it. When the page reads that value the two
 * trees differ and React answers #418 on every first load, with nothing at
 * build time to say so. ui.alepha.dev's theme list was set on `start`, and its
 * theme picker existed only in the browser (#Q2341).
 *
 * The rule is documented rather than papered over: emitting `start` here would
 * start the application inside the build, which listens on a port, connects
 * to databases, runs migrations and arms cron jobs, on a machine that has none
 * of them. Anything a prerendered page reads from the store is set on
 * `configure`.
 *
 * ## Every page has a store layer of its own
 *
 * All of them render in the one container, so each render, and each route's
 * body, runs in its own context, as a request does on a running server. What
 * `configure` put in the store is read through it, and what a render writes (a
 * `useStore` default, an atom set by a loader) stays out of the files written
 * after it. Without that, ui.alepha.dev's dashboard was built greeting the demo
 * user another page had seeded, and failed hydration on every load (#Q6355).
 *
 * A page's own file carries the shared atoms it wrote, for the browser to
 * hydrate with, and never the personal ones: the file is every visitor's, and
 * a seeded preference in it would overwrite the visitor's cookie.
 */
export class BuildPrerenderTask extends BuildTask {
  protected readonly fs = $inject(FileSystemProvider);

  async run(ctx: BuildTaskContext): Promise<void> {
    if (ctx.flags?.prebuilt) {
      return;
    }
    if (!ctx.hasClient) {
      return;
    }
    // An app shell renders no page: a prerendered one would run its loader
    // at build time, against an API the build may not reach.
    if (ctx.flags?.shell) {
      return;
    }

    const pages = this.getStaticPages(ctx);
    const routes = this.getStaticRoutePrimitives(ctx);
    if (pages.length === 0 && routes.length === 0) {
      return;
    }

    const distDir = ctx.options.output?.dist ?? "dist";
    const publicDir = ctx.options.output?.public ?? "public";
    const dist = this.fs.join(ctx.root, distDir, publicDir);

    await ctx.run({
      name: "pre-render",
      handler: async () => {
        // `configure` has to run before pages can be rendered; the same
        // emit is how BuildStaticTask and `gen openapi` boot the app.
        if (!ctx.alepha.isConfigured()) {
          await ctx.alepha.events.emit("configure", ctx.alepha);
        }
        if (pages.length > 0) {
          await this.prerenderFromAlepha(ctx.alepha, pages, dist);
        }
        if (routes.length > 0) {
          await this.prerenderRoutes(ctx.alepha, routes, dist);
        }
      },
    });
  }

  protected getStaticPages(ctx: BuildTaskContext): any[] {
    const pages = ctx.alepha.primitives("page") as any[];
    return pages.filter((page) => {
      const options = page.options;
      return (
        options.static && !options.children && !this.isDevOnly(page, pages)
      );
    });
  }

  /**
   * Whether a page is `devOnly`, or nested under one by `parent` or by
   * `children`: a production build prerenders neither.
   */
  protected isDevOnly(page: any, pages: any[], seen = new Set<any>()): boolean {
    if (seen.has(page)) return false;
    seen.add(page);
    if (page.options?.devOnly === true) return true;

    const parent = page.options?.parent;
    if (parent && this.isDevOnly(parent, pages, seen)) return true;

    for (const other of pages) {
      const children = other.options?.children;
      if (!children) continue;
      const list = Array.isArray(children) ? children : children();
      if (list.includes(page) && this.isDevOnly(other, pages, seen)) {
        return true;
      }
    }
    return false;
  }

  /**
   * The static route primitives to snapshot: `$route({ static: true })`, every
   * `$sitemap` and `$manifest` that is not `static: false`, whose default is
   * `true`, a `$robots({ static: true })`, whose default is not, and every
   * `$serviceWorker` (the worker and its shell). All expose a `prerender()`
   * answering `{ path, body }`, or several of them.
   */
  protected getStaticRoutePrimitives(ctx: BuildTaskContext): any[] {
    const routes = (ctx.alepha.primitives("route") as any[]).filter(
      (route) => route.options?.static === true,
    );
    const robots = (ctx.alepha.primitives("robots") as any[]).filter(
      (it) => it.options?.static === true,
    );
    const generated = [
      ...(ctx.alepha.primitives("sitemap") as any[]),
      ...(ctx.alepha.primitives("manifest") as any[]),
    ].filter((it) => it.options?.static !== false);
    const workers = ctx.alepha.primitives("serviceWorker") as any[];
    return [...routes, ...robots, ...generated, ...workers];
  }

  protected async prerenderFromAlepha(
    alepha: Alepha,
    pages: any[],
    dist: string,
  ): Promise<number> {
    let count = 0;

    for (const page of pages) {
      const options = page.options;
      const config = typeof options.static === "object" ? options.static : {};

      if (!options.schema?.params) {
        count += 1;
        await this.renderFile(alepha, page, {}, dist);
        continue;
      }

      if (config.entries) {
        for (const entry of config.entries) {
          count += 1;
          await this.renderFile(alepha, page, entry, dist);
        }
      }
    }

    return count;
  }

  protected async prerenderRoutes(
    alepha: Alepha,
    primitives: any[],
    dist: string,
  ): Promise<void> {
    for (const primitive of primitives) {
      const rendered = await alepha.context.run(async () =>
        primitive.prerender(),
      );
      const files: Array<{ path: string; body: string }> = Array.isArray(
        rendered,
      )
        ? rendered
        : [rendered];
      for (const { path, body } of files) {
        const filepath = this.fs.join(dist, path);
        await this.fs.mkdir(dirname(filepath));
        await this.fs.writeFile(filepath, body);
      }
    }
  }

  protected async renderFile(
    alepha: Alepha,
    page: any,
    options: any,
    dist: string,
  ): Promise<void> {
    const { html, state } = await alepha.context.run(
      async () => page.render({ html: true, ...options }),
      { "alepha.react.router.prerender": true },
    );

    const filepath = `${dist}${this.fileName(state.url.pathname)}`;

    await this.fs.mkdir(dirname(filepath));
    await this.fs.writeFile(filepath, html);
  }

  /**
   * The file a prerendered page is written to, relative to the public
   * directory: `/` is `/index.html`, and every other path is its DECODED
   * pathname with `.html` appended.
   *
   * ## ⚠️ Decoded, because every host looks the file up decoded
   *
   * `state.url.pathname` is percent-encoded: `ReactPageProvider.compile` runs
   * each param through `encodeURIComponent`, so the `$sitemap` slug is
   * `/docs/reference-primitives-%24sitemap`. Written verbatim, that became a
   * file named `...-%24sitemap.html`, and no host ever found it:
   *
   * - Cloudflare's asset worker decodes each segment of the request path
   *   (`decodePath`) before the manifest lookup, so it looked for
   *   `...-$sitemap.html` and answered the 404 page. 75 reference pages of
   *   alepha.dev were 404s the sitemap advertised, and each one hydrated the
   *   real route over the 404 shell (React #418).
   * - Bay stats `r.URL.Path`, which Go has already decoded.
   *
   * Decoding segment by segment is Cloudflare's own rule, so a path that
   * round-trips through `encodeURIComponent` lands on the name all of them
   * read. A malformed escape is kept verbatim, as Cloudflare keeps it.
   *
   * @throws {AlephaError} when a decoded segment is `.` or `..`: `%2E%2E`
   * decodes to a directory traversal, and the file would be written outside
   * the public directory.
   */
  public fileName(pathname: string): string {
    if (pathname === "/") {
      return "/index.html";
    }
    const decoded = pathname
      .split("/")
      .map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch {
          return segment;
        }
      })
      .join("/")
      .replace(/\/+/g, "/");
    if (decoded.split("/").some((it) => it === "." || it === "..")) {
      throw new AlephaError(
        `Cannot prerender "${pathname}": it decodes to "${decoded}", which leaves the public directory.`,
      );
    }
    return `${decoded}.html`;
  }
}
