import { $atom, $hook, $inject, Alepha, AlephaError, z } from "alepha";
import { $serviceWorker, AlephaReactOffline } from "alepha/react/offline";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { $sitemap, AlephaReactSitemap } from "alepha/react/sitemap";
import { $route } from "alepha/server";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { BuildPrerenderTask } from "../tasks/BuildPrerenderTask.ts";

/**
 * Exposes the protected writer, so a page can be rendered to disk without
 * driving a whole build.
 */
class TestBuildPrerenderTask extends BuildPrerenderTask {
  public testRenderFile = this.renderFile.bind(this);
}

describe("BuildPrerenderTask", () => {
  const setup = () => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    return {
      alepha,
      task: alepha.inject(TestBuildPrerenderTask),
      fs: alepha.inject(MemoryFileSystemProvider),
    };
  };

  /**
   * A page whose render answers the URL the router built, which is what
   * `ReactPageProvider.compile` produces: params through
   * `encodeURIComponent`.
   */
  const pageAt = (pathname: string) => ({
    render: async () => ({
      html: `<html>${pathname}</html>`,
      state: { url: new URL(`http://localhost${pathname}`) },
    }),
  });

  describe("the file a page is written to", () => {
    it("names a page whose param holds $ with the decoded pathname", async ({
      expect,
    }) => {
      // The slug `$sitemap` renders at `%24sitemap`. Cloudflare's asset worker
      // decodes the request path before its manifest lookup, and Bay stats
      // Go's decoded `r.URL.Path`: a file named `%24sitemap.html` was a 404 on
      // both, for every $primitive page of alepha.dev.
      const { alepha, task, fs } = setup();
      const slug = encodeURIComponent("reference-primitives-$sitemap");

      await task.testRenderFile(
        alepha,
        pageAt(`/docs/${slug}`),
        {},
        "/dist/public",
      );

      expect(
        fs.wasWritten("/dist/public/docs/reference-primitives-$sitemap.html"),
      ).toBe(true);
      expect(
        fs.wasWritten("/dist/public/docs/reference-primitives-%24sitemap.html"),
      ).toBe(false);
    });

    it("writes / as index.html", async ({ expect }) => {
      const { alepha, task, fs } = setup();

      await task.testRenderFile(alepha, pageAt("/"), {}, "/dist/public");

      expect(fs.wasWritten("/dist/public/index.html")).toBe(true);
    });

    it("leaves a plain pathname as it is", async ({ expect }) => {
      const { task } = setup();

      expect(task.fileName("/docs/guides-server-building-api")).toBe(
        "/docs/guides-server-building-api.html",
      );
    });

    it("decodes every segment the way Cloudflare does", async ({ expect }) => {
      const { task } = setup();

      expect(task.fileName("/a%20b/caf%C3%A9")).toBe("/a b/café.html");
    });

    it("keeps a malformed escape verbatim", async ({ expect }) => {
      const { task } = setup();

      expect(task.fileName("/docs/100%")).toBe("/docs/100%.html");
    });

    it("refuses a path that decodes out of the public directory", async ({
      expect,
    }) => {
      const { task } = setup();

      expect(() => task.fileName("/docs/%2E%2E/%2E%2E/etc")).toThrow(
        AlephaError,
      );
    });
  });

  describe("which $sitemap it writes", () => {
    class App {
      prerendered = $sitemap();
      live = $sitemap({ path: "/live.xml", static: false });
    }

    const build = async () => {
      const { task, fs } = setup();
      const app = Alepha.create()
        .with(AlephaReactRouter)
        .with(AlephaReactSitemap);
      app.inject(App);

      await task.run({
        alepha: app,
        root: "/project",
        hasClient: true,
        options: {},
        run: async (step: { handler: () => Promise<void> }) => step.handler(),
      } as any);

      return fs;
    };

    it("writes one by default", async ({ expect }) => {
      const fs = await build();

      expect(fs.wasWritten("/project/dist/public/sitemap.xml")).toBe(true);
    });

    it("leaves one with static: false to the server", async ({ expect }) => {
      const fs = await build();

      expect(fs.wasWritten("/project/dist/public/live.xml")).toBe(false);
    });
  });

  describe("$serviceWorker", () => {
    class App {
      offline = $serviceWorker();
    }

    const build = async (flags: Record<string, boolean> = {}) => {
      const { task, fs } = setup();
      const app = Alepha.create()
        .with(AlephaReactRouter)
        .with(AlephaReactOffline);
      app.inject(App);

      await task.run({
        alepha: app,
        root: "/project",
        hasClient: true,
        options: {},
        flags,
        run: async (step: { handler: () => Promise<void> }) => step.handler(),
      } as any);

      return fs;
    };

    it("writes the worker and its shell, both files of one primitive", async ({
      expect,
    }) => {
      const fs = await build();

      expect(fs.wasWritten("/project/dist/public/sw.js")).toBe(true);
      expect(fs.wasWritten("/project/dist/public/sw-shell.html")).toBe(true);
    });

    it("writes neither in an app shell build", async ({ expect }) => {
      const fs = await build({ shell: true });

      expect(fs.wasWritten("/project/dist/public/sw.js")).toBe(false);
      expect(fs.wasWritten("/project/dist/public/sw-shell.html")).toBe(false);
    });
  });

  describe("the state a page is rendered with", () => {
    const visitor = $atom({
      name: "test.prerender.visitor",
      schema: z.object({ name: z.text() }).optional(),
    });
    const site = $atom({
      name: "test.prerender.site",
      schema: z.object({ title: z.text() }).optional(),
    });

    const view = $atom({
      name: "test.prerender.view",
      schema: z.object({ mode: z.text() }).optional(),
      persist: "cookie",
    });

    class App {
      protected readonly alepha = $inject(Alepha);

      onConfigure = $hook({
        on: "configure",
        handler: () => {
          this.alepha.store.set(site, { title: "Acme" });
        },
      });

      protected read() {
        const name = this.alepha.store.get(visitor)?.name ?? "nobody";
        return `${this.alepha.store.get(site)?.title} greets ${name}`;
      }

      protected readAndSeed(name: string) {
        const text = this.read();
        this.alepha.store.set(visitor, { name });
        this.alepha.store.set(view, { mode: "seeded" });
        return text;
      }

      // Writes while it renders, as `useStore(atom, default)` does.
      members = $page({
        path: "/members",
        static: true,
        component: () => this.readAndSeed("ada"),
      });
      // Writes in its loader, once per entry.
      member = $page({
        path: "/members/:id",
        schema: { params: z.object({ id: z.text() }) },
        static: { entries: [{ params: { id: "1" } }, { params: { id: "2" } }] },
        loader: () => ({ text: this.readAndSeed("grace") }),
        component: (props: { text: string }) => props.text,
      });
      dashboard = $page({
        path: "/dashboard",
        static: true,
        component: () => this.read(),
      });
      first = $route({
        path: "/first.txt",
        static: true,
        handler: () => this.readAndSeed("alan"),
      });
      second = $route({
        path: "/second.txt",
        static: true,
        handler: () => this.read(),
      });
    }

    const build = async () => {
      const { task, fs } = setup();
      const app = Alepha.create().with(AlephaReactRouter);
      app.inject(App);

      await task.run({
        alepha: app,
        root: "/project",
        hasClient: true,
        options: {},
        run: async (step: { handler: () => Promise<void> }) => step.handler(),
      } as any);

      return { app, fs };
    };

    it("is what configure set, never what an earlier file wrote", async ({
      expect,
    }) => {
      const { app, fs } = await build();

      for (const file of [
        "members.html",
        "members/1.html",
        "members/2.html",
        "dashboard.html",
        "first.txt",
        "second.txt",
      ]) {
        const body = await fs.readTextFile(`/project/dist/public/${file}`);
        expect(body, file).toContain("Acme greets nobody");
      }
      expect(app.store.get(visitor)).toBeUndefined();
    });

    it("travels in the page's own file, for the browser to hydrate with", async ({
      expect,
    }) => {
      const { fs } = await build();
      const read = (file: string) =>
        fs.readTextFile(`/project/dist/public/${file}`);

      expect(await read("members.html")).toContain('"name":"ada"');
      expect(await read("dashboard.html")).not.toContain(visitor.key);
      // A preference is the visitor's: in a file, it would replace theirs.
      expect(await read("members.html")).not.toContain("seeded");
      expect(await read("members.html")).not.toContain("__ssr_private");
    });
  });

  describe("a devOnly page", () => {
    it("is not prerendered, nor any page nested under it", async ({
      expect,
    }) => {
      class StaticPages extends BuildPrerenderTask {
        public pagesOf(alepha: Alepha) {
          return this.getStaticPages({ alepha } as any).map(
            (it: any) => it.name,
          );
        }
      }

      class App {
        home = $page({ path: "/", static: true, component: () => "home" });
        styleGuide = $page({
          path: "/style-guide",
          static: true,
          devOnly: true,
          component: () => "guide",
        });
        lab = $page({ path: "/lab", devOnly: true, children: () => [this.a] });
        a = $page({ path: "/a", static: true, component: () => "a" });
        b = $page({
          path: "/b",
          static: true,
          parent: this.lab,
          component: () => "b",
        });
      }

      const alepha = Alepha.create().with(AlephaReactRouter);
      alepha.inject(App);

      expect(alepha.inject(StaticPages).pagesOf(alepha)).toEqual(["home"]);
    });
  });
});
