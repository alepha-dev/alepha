import { waitFor } from "@testing-library/dom";
import { Alepha, createMiddleware, type Middleware, z } from "alepha";
import { AlephaReact } from "alepha/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  $page,
  NestedView,
  ReactRouter,
  Redirection,
} from "../index.browser.ts";

describe("$page browser tests", () => {
  let alepha: Alepha;

  beforeEach(() => {
    // Reset document state
    document.title = "";
    document.head.innerHTML = "";
    document.body.innerHTML = '<div id="root"></div>';
  });

  it("should render home page via router.push", async () => {
    class App {
      home = $page({
        path: "/",
        component: () => <div data-testid="home">Welcome Home</div>,
      });
    }

    alepha = Alepha.create().with(AlephaReact).with(App);
    await alepha.start();

    const router = alepha.inject(ReactRouter);

    await act(async () => {
      await router.push("/");
    });

    await waitFor(() => {
      const element = document.querySelector('[data-testid="home"]');
      expect(element).not.toBeNull();
      expect(element?.textContent).toBe("Welcome Home");
    });
  });

  it("router.matches() tells a page from the catch-all not-found page", async () => {
    class App {
      home = $page({ path: "/", component: () => <div>Home</div> });
      docs = $page({ path: "/docs", children: () => [this.doc] });
      // `/docs/*`: a section's content, not the app's not-found page.
      doc = $page({ path: "/*", component: () => <div>Doc</div> });
    }

    alepha = Alepha.create().with(AlephaReact).with(App);
    await alepha.start();
    const router = alepha.inject(ReactRouter);

    expect(router.matches("/")).toBe(true);
    expect(router.matches("/docs/intro?tab=a")).toBe(true);
    expect(router.matches("/nowhere")).toBe(false);
    expect(router.matches("relative")).toBe(false);
  });

  it("router.matches() refuses a path the browser reads as another origin", async () => {
    class App {
      home = $page({ path: "/", component: () => <div>Home</div> });
      // Matches any single segment, `\\other.example` included.
      project = $page({ path: "/:slug", component: () => <div>Project</div> });
    }

    alepha = Alepha.create().with(AlephaReact).with(App);
    await alepha.start();
    const router = alepha.inject(ReactRouter);

    expect(router.matches("/lore")).toBe(true);
    // Whatever matches() accepts, anchor() must take: a link built from
    // untrusted text checks the first and renders the second.
    for (const path of ["//other.example", "/\\other.example", "/\t/x"]) {
      expect(router.matches(path)).toBe(false);
    }
  });

  it("should navigate between pages", async () => {
    class App {
      home = $page({
        path: "/",
        component: () => <div data-testid="home">Home</div>,
      });

      about = $page({
        path: "/about",
        component: () => <div data-testid="about">About Us</div>,
      });
    }

    alepha = Alepha.create().with(AlephaReact).with(App);
    await alepha.start();

    const router = alepha.inject(ReactRouter);

    // Navigate to home
    await act(async () => {
      await router.push("/");
    });

    await waitFor(() => {
      expect(document.querySelector('[data-testid="home"]')).not.toBeNull();
    });

    // Navigate to about
    await act(async () => {
      await router.push("/about");
    });

    await waitFor(() => {
      expect(document.querySelector('[data-testid="about"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="about"]')?.textContent).toBe(
        "About Us",
      );
    });
  });

  describe("loader", () => {
    it("should pass loader data to component", async () => {
      class App {
        user = $page({
          path: "/user/:id",
          schema: {
            params: z.object({
              id: z.text(),
            }),
          },
          loader: ({ params }) => ({
            userId: params.id,
            userName: `User ${params.id}`,
          }),
          component: ({
            userId,
            userName,
          }: {
            userId: string;
            userName: string;
          }) => (
            <div data-testid="user">
              <span data-testid="id">{userId}</span>
              <span data-testid="name">{userName}</span>
            </div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/user/123");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="id"]')?.textContent).toBe(
          "123",
        );
        expect(
          document.querySelector('[data-testid="name"]')?.textContent,
        ).toBe("User 123");
      });
    });

    it("loads async page data", async () => {
      class App {
        async = $page({
          path: "/async",
          loader: async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            return { message: "Loaded async data" };
          },
          component: ({ message }: { message: string }) => (
            <div data-testid="async">{message}</div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await act(async () => {
        await alepha.start();
      });

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/async");
      });

      await waitFor(
        () => {
          expect(
            document.querySelector('[data-testid="async"]')?.textContent,
          ).toBe("Loaded async data");
        },
        { timeout: 3000 },
      );
    });
  });

  describe("redirect", () => {
    it("should redirect to another page", async () => {
      class App {
        home = $page({
          path: "/",
          redirect: "/dashboard",
        });

        dashboard = $page({
          path: "/dashboard",
          component: () => <div data-testid="dashboard">Dashboard</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/");
      });

      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="dashboard"]'),
        ).not.toBeNull();
        expect(
          document.querySelector('[data-testid="dashboard"]')?.textContent,
        ).toBe("Dashboard");
      });
    });
  });

  describe("errorHandler", () => {
    it("should handle errors and redirect", async () => {
      let isAuthenticated = false;

      class App {
        login = $page({
          path: "/login",
          component: () => <div data-testid="login">Login Page</div>,
        });

        protected = $page({
          path: "/protected",
          loader: () => {
            if (!isAuthenticated) {
              throw new Error("Unauthorized");
            }
            return { data: "secret" };
          },
          errorHandler: (error) => {
            if (error.message === "Unauthorized") {
              return new Redirection({ redirect: "/login" });
            }
            return undefined;
          },
          component: ({ data }: { data: string }) => (
            <div data-testid="protected">Data: {data}</div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      // Try to access protected - should redirect to login
      await act(async () => {
        await router.push("/protected");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="login"]')).not.toBeNull();
      });

      // Now authenticate
      isAuthenticated = true;

      await act(async () => {
        await router.push("/protected");
      });

      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="protected"]'),
        ).not.toBeNull();
        expect(
          document.querySelector('[data-testid="protected"]')?.textContent,
        ).toBe("Data: secret");
      });
    });

    it("should render error handler ReactNode", async () => {
      class App {
        errorPage = $page({
          path: "/error",
          loader: () => {
            throw new Error("Something went wrong");
          },
          errorHandler: (error) => (
            <div data-testid="error">Error: {error.message}</div>
          ),
          component: () => <div>Should not render</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/error");
      });

      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="error"]')?.textContent,
        ).toBe("Error: Something went wrong");
      });
    });

    it("announces the failed layer it replaced with react:layer:error", async () => {
      class App {
        errorPage = $page({
          name: "failing",
          path: "/failing",
          loader: () => {
            throw new Error("loader timed out");
          },
          errorHandler: () => <div data-testid="error">Oh no</div>,
          component: () => <div>Should not render</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      const seen: Array<{ message: string; route?: string }> = [];
      alepha.events.on("react:layer:error", (ev) => {
        seen.push({ message: ev.error.message, route: ev.route });
      });
      await alepha.start();

      await act(async () => {
        await alepha.inject(ReactRouter).push("/failing");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="error"]')).not.toBeNull();
      });
      expect(seen).toContainEqual({
        message: "loader timed out",
        route: "failing",
      });
    });
  });

  describe("parent-child hierarchy", () => {
    it("should render parent layout with nested child", async () => {
      class App {
        layout = $page({
          path: "/",
          loader: () => ({ appName: "My App" }),
          component: ({ appName }: { appName: string }) => (
            <div data-testid="layout">
              <header data-testid="header">{appName}</header>
              <NestedView />
            </div>
          ),
          children: [],
        });

        home = $page({
          path: "/",
          parent: this.layout,
          component: () => <div data-testid="home">Home Content</div>,
        });

        about = $page({
          path: "/about",
          parent: this.layout,
          component: () => <div data-testid="about">About Content</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      // Navigate to home - should show layout and home
      await act(async () => {
        await router.push("/");
      });

      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="header"]')?.textContent,
        ).toBe("My App");
        expect(document.querySelector('[data-testid="home"]')).not.toBeNull();
      });

      // Navigate to about - layout should persist
      await act(async () => {
        await router.push("/about");
      });

      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="header"]')?.textContent,
        ).toBe("My App");
        expect(document.querySelector('[data-testid="about"]')).not.toBeNull();
      });
    });

    it("should pass parent loader data to children", async () => {
      class App {
        layout = $page({
          path: "/",
          loader: () => ({ theme: "dark" }),
          component: ({ theme }: { theme: string }) => (
            <div data-testid="layout" data-theme={theme}>
              <NestedView />
            </div>
          ),
          children: [],
        });

        page = $page({
          path: "/page",
          parent: this.layout,
          loader: ({ theme }) => ({
            message: `Theme is ${theme}`,
          }),
          component: ({ message }: { message: string }) => (
            <div data-testid="page">{message}</div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/page");
      });

      await waitFor(() => {
        expect(
          document
            .querySelector('[data-testid="layout"]')
            ?.getAttribute("data-theme"),
        ).toBe("dark");
        expect(
          document.querySelector('[data-testid="page"]')?.textContent,
        ).toBe("Theme is dark");
      });
    });

    it("should handle multi-level nesting", async () => {
      class App {
        root = $page({
          path: "/",
          loader: () => ({ level: "root" }),
          component: ({ level }: { level: string }) => (
            <div data-testid="root">
              {level}
              <NestedView />
            </div>
          ),
        });

        section = $page({
          path: "/section",
          parent: this.root,
          loader: ({ level }) => ({ level: `${level} > section` }),
          component: ({ level }: { level: string }) => (
            <div data-testid="section">
              {level}
              <NestedView />
            </div>
          ),
        });

        page = $page({
          path: "/page",
          parent: this.section,
          loader: ({ level }) => ({ level: `${level} > page` }),
          component: ({ level }: { level: string }) => (
            <div data-testid="page">{level}</div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/section/page");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="root"]')).not.toBeNull();
        expect(
          document.querySelector('[data-testid="section"]'),
        ).not.toBeNull();
        expect(
          document.querySelector('[data-testid="page"]')?.textContent,
        ).toBe("root > section > page");
      });
    });
  });

  describe("onLeave hook", () => {
    it("should call onLeave when navigating away", async () => {
      const onLeaveSpy = vi.fn();

      class App {
        home = $page({
          path: "/",
          onLeave: onLeaveSpy,
          component: () => <div data-testid="home">Home</div>,
        });

        about = $page({
          path: "/about",
          component: () => <div data-testid="about">About</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      // Navigate to home
      await act(async () => {
        await router.push("/");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="home"]')).not.toBeNull();
      });

      expect(onLeaveSpy).not.toHaveBeenCalled();

      // Navigate away from home to about
      await act(async () => {
        await router.push("/about");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="about"]')).not.toBeNull();
      });

      // onLeave should have been called
      expect(onLeaveSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("onEnter hook", () => {
    it("should call onEnter when navigating to a page", async () => {
      const homeOnEnterSpy = vi.fn();
      const aboutOnEnterSpy = vi.fn();

      class App {
        home = $page({
          path: "/",
          onEnter: homeOnEnterSpy,
          component: () => <div data-testid="home">Home</div>,
        });

        about = $page({
          path: "/about",
          onEnter: aboutOnEnterSpy,
          component: () => <div data-testid="about">About</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      // Navigate to home first
      await act(async () => {
        await router.push("/");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="home"]')).not.toBeNull();
      });

      // Clear spies after initial setup to test subsequent navigation
      homeOnEnterSpy.mockClear();
      aboutOnEnterSpy.mockClear();

      // Navigate to about - onEnter should be called
      await act(async () => {
        await router.push("/about");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="about"]')).not.toBeNull();
      });

      expect(aboutOnEnterSpy).toHaveBeenCalledTimes(1);
      // Home's onEnter should not be called when leaving
      expect(homeOnEnterSpy).not.toHaveBeenCalled();
    });

    it("should call onEnter on initial navigation", async () => {
      const onEnterSpy = vi.fn();

      class App {
        home = $page({
          path: "/",
          onEnter: onEnterSpy,
          component: () => <div data-testid="home">Home</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      // Navigate to home - onEnter should be called
      await act(async () => {
        await router.push("/");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="home"]')).not.toBeNull();
      });

      expect(onEnterSpy).toHaveBeenCalledTimes(1);
    });

    it("does not fire onEnter or onLeave for a page that stays on invalidate and reload", async () => {
      const onEnter = vi.fn();
      const onLeave = vi.fn();
      let loads = 0;

      class App {
        layout = $page({
          path: "/",
          onEnter,
          onLeave,
          children: () => [this.home],
        });
        home = $page({
          path: "/",
          onEnter,
          onLeave,
          loader: () => ({ loads: ++loads }),
          component: () => <div data-testid="home">Home</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();
      const router = alepha.inject(ReactRouter);
      await act(async () => {
        await router.push("/");
      });
      expect(onEnter).toHaveBeenCalledTimes(2);
      const loaded = loads;

      await act(async () => {
        await router.invalidate();
      });
      await act(async () => {
        await router.reload();
      });

      // Both ran the loader again, for the page already on screen.
      expect(loads).toBe(loaded + 2);
      expect(onEnter).toHaveBeenCalledTimes(2);
      expect(onLeave).not.toHaveBeenCalled();
    });

    it("should not call parent onEnter when only child changes", async () => {
      const parentOnEnterSpy = vi.fn();
      const child1OnEnterSpy = vi.fn();
      const child2OnEnterSpy = vi.fn();

      class App {
        layout = $page({
          path: "/",
          onEnter: parentOnEnterSpy,
          component: () => (
            <div data-testid="layout">
              <NestedView />
            </div>
          ),
          children: [],
        });

        child1 = $page({
          path: "/child1",
          parent: this.layout,
          onEnter: child1OnEnterSpy,
          component: () => <div data-testid="child1">Child 1</div>,
        });

        child2 = $page({
          path: "/child2",
          parent: this.layout,
          onEnter: child2OnEnterSpy,
          component: () => <div data-testid="child2">Child 2</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      // Navigate to child1
      await act(async () => {
        await router.push("/child1");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="child1"]')).not.toBeNull();
      });

      expect(parentOnEnterSpy).toHaveBeenCalledTimes(1);
      expect(child1OnEnterSpy).toHaveBeenCalledTimes(1);
      expect(child2OnEnterSpy).not.toHaveBeenCalled();

      // Navigate to child2 - parent onEnter should NOT be called again
      await act(async () => {
        await router.push("/child2");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="child2"]')).not.toBeNull();
      });

      // Parent should still be 1 (not called again)
      expect(parentOnEnterSpy).toHaveBeenCalledTimes(1);
      expect(child2OnEnterSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("schema validation", () => {
    it("should validate and parse query params", async () => {
      class App {
        search = $page({
          path: "/search",
          schema: {
            query: z.object({
              q: z.text({ default: "" }),
              page: z.number().default(1),
            }),
          },
          loader: ({ query }) => ({
            searchQuery: query.q,
            currentPage: query.page,
          }),
          component: ({
            searchQuery,
            currentPage,
          }: {
            searchQuery: string;
            currentPage: number;
          }) => (
            <div data-testid="search">
              <div data-testid="query">{searchQuery}</div>
              <div data-testid="page">{currentPage}</div>
            </div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/search?q=typescript&page=2");
      });

      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="query"]')?.textContent,
        ).toBe("typescript");
        expect(
          document.querySelector('[data-testid="page"]')?.textContent,
        ).toBe("2");
      });
    });

    it("should validate params and query together", async () => {
      class App {
        userPosts = $page({
          path: "/users/:userId/posts",
          schema: {
            params: z.object({
              userId: z.text(),
            }),
            query: z.object({
              sort: z.text({ default: "recent" }),
              limit: z.number().default(10),
            }),
          },
          loader: ({ params, query }) => ({
            userId: params.userId,
            sortBy: query.sort,
            limit: query.limit,
          }),
          component: ({
            userId,
            sortBy,
            limit,
          }: {
            userId: string;
            sortBy: string;
            limit: number;
          }) => (
            <div data-testid="posts">
              <div data-testid="user">{userId}</div>
              <div data-testid="sort">{sortBy}</div>
              <div data-testid="limit">{limit}</div>
            </div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/users/john/posts?sort=popular&limit=20");
      });

      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="user"]')?.textContent,
        ).toBe("john");
        expect(
          document.querySelector('[data-testid="sort"]')?.textContent,
        ).toBe("popular");
        expect(
          document.querySelector('[data-testid="limit"]')?.textContent,
        ).toBe("20");
      });
    });

    it("should use default values for missing query params", async () => {
      class App {
        search = $page({
          path: "/search",
          schema: {
            query: z.object({
              q: z.text({ default: "default search" }),
              page: z.number().default(1),
            }),
          },
          loader: ({ query }) => ({
            searchQuery: query.q,
            currentPage: query.page,
          }),
          component: ({
            searchQuery,
            currentPage,
          }: {
            searchQuery: string;
            currentPage: number;
          }) => (
            <div data-testid="search">
              <div data-testid="query">{searchQuery}</div>
              <div data-testid="page">{currentPage}</div>
            </div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      // Navigate without query params - should use defaults
      await act(async () => {
        await router.push("/search");
      });

      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="query"]')?.textContent,
        ).toBe("default search");
        expect(
          document.querySelector('[data-testid="page"]')?.textContent,
        ).toBe("1");
      });
    });
  });

  describe("transition supersession", () => {
    it("should not commit a stale slow transition when a newer navigation already won", async () => {
      let resolvePageA: ((value: { data: string }) => void) | undefined;
      const pageARendered = vi.fn();
      const pageBRendered = vi.fn();

      class App {
        pageA = $page({
          path: "/page-a",
          loader: () =>
            new Promise<{ data: string }>((resolve) => {
              resolvePageA = resolve;
            }),
          component: ({ data }: { data: string }) => {
            pageARendered();
            return <div data-testid="page-a">A: {data}</div>;
          },
        });

        pageB = $page({
          path: "/page-b",
          component: () => {
            pageBRendered();
            return <div data-testid="page-b">B</div>;
          },
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      // Start navigating to /page-a: its loader hangs, push() will not
      // resolve until we manually resolve the loader below.
      let pushAPromise!: Promise<void>;
      await act(async () => {
        pushAPromise = router.push("/page-a");
        // Yield so the in-flight transition for /page-a actually starts and
        // reaches the awaited loader before pushB enters the race.
        await new Promise((r) => setTimeout(r, 0));
      });

      // Navigate to /page-b before /page-a finishes loading. This should
      // supersede the in-flight /page-a transition.
      await act(async () => {
        await router.push("/page-b");
      });

      // /page-b should now be the committed router state.
      expect(router.state.name).toBe("pageB");
      expect(router.state.url.pathname).toBe("/page-b");

      // Now resolve /page-a's loader: this is the race window where the
      // stale /page-a transition could overwrite /page-b.
      resolvePageA?.({ data: "loaded" });
      await act(async () => {
        await pushAPromise;
      });

      // Stale /page-a must NOT have committed.
      expect(router.state.name).toBe("pageB");
      expect(router.state.url.pathname).toBe("/page-b");
      // /page-a's component must never have been instantiated.
      expect(pageARendered).not.toHaveBeenCalled();
      await waitFor(() => expect(pageBRendered).toHaveBeenCalled());
    });

    it("keeps a navigation in flight when invalidate() is called", async () => {
      let resolvePageB: (() => void) | undefined;
      let pageBLoads = 0;
      const gate = new Promise<void>((resolve) => {
        resolvePageB = resolve;
      });

      class App {
        home = $page({
          path: "/",
          component: () => <div data-testid="home">Home</div>,
        });

        pageB = $page({
          path: "/page-b",
          loader: async () => {
            pageBLoads++;
            await gate;
          },
          component: () => <div data-testid="page-b">B</div>,
        });
      }

      // jsdom keeps the URL of the test before: boot on the home page.
      window.history.replaceState({}, "", "/");
      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();
      const router = alepha.inject(ReactRouter);
      await act(async () => {
        await router.push("/");
      });

      // The click, waiting on its loader, then a background invalidate.
      const pushed = router.push("/page-b");
      await waitFor(() => expect(pageBLoads).toBe(1));
      const invalidated = router.invalidate();
      await new Promise((r) => setTimeout(r, 0));

      resolvePageB?.();
      await act(async () => {
        await pushed;
        await invalidated;
      });

      expect(router.state.name).toBe("pageB");
      expect(window.location.pathname).toBe("/page-b");
      // The invalidation ran after it, on the page it landed on.
      expect(pageBLoads).toBe(2);
    });

    it("should not fire onEnter for a stale superseded page", async () => {
      let resolvePageA: (() => void) | undefined;
      const pageAOnEnter = vi.fn();
      const pageBOnEnter = vi.fn();

      class App {
        pageA = $page({
          path: "/page-a",
          loader: () =>
            new Promise<void>((resolve) => {
              resolvePageA = resolve;
            }),
          onEnter: pageAOnEnter,
          component: () => <div data-testid="page-a">A</div>,
        });

        pageB = $page({
          path: "/page-b",
          onEnter: pageBOnEnter,
          component: () => <div data-testid="page-b">B</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      const pushAPromise = router.push("/page-a");
      await new Promise((r) => setTimeout(r, 0));

      await act(async () => {
        await router.push("/page-b");
      });

      expect(router.state.name).toBe("pageB");
      expect(pageBOnEnter).toHaveBeenCalledTimes(1);
      expect(pageAOnEnter).not.toHaveBeenCalled();

      // Resolve the stale loader: it must remain a no-op.
      resolvePageA?.();
      await act(async () => {
        await pushAPromise;
      });

      expect(router.state.name).toBe("pageB");
      expect(pageAOnEnter).not.toHaveBeenCalled();
      expect(pageBOnEnter).toHaveBeenCalledTimes(1);
    });

    it("should not call pushState for a stale superseded transition", async () => {
      let resolvePageA: (() => void) | undefined;

      class App {
        pageA = $page({
          path: "/page-a",
          loader: () =>
            new Promise<void>((resolve) => {
              resolvePageA = resolve;
            }),
          component: () => <div data-testid="page-a">A</div>,
        });

        pageB = $page({
          path: "/page-b",
          component: () => <div data-testid="page-b">B</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      const pushAPromise = router.push("/page-a");
      await new Promise((r) => setTimeout(r, 0));

      await act(async () => {
        await router.push("/page-b");
      });
      expect(window.location.pathname).toBe("/page-b");

      resolvePageA?.();
      await act(async () => {
        await pushAPromise;
      });

      // The stale /page-a transition must not have rewritten the URL bar.
      expect(window.location.pathname).toBe("/page-b");
    });
  });

  describe("page guard middleware (use)", () => {
    it("does not render a $page whose use middleware denies access", async () => {
      // A guard that denies by returning undefined without calling next,
      // exactly how $secure short-circuits in the browser for an
      // unauthenticated user.
      const $deny = (): Middleware =>
        createMiddleware({
          name: "$deny",
          handler: () => async () => undefined,
        });

      class App {
        home = $page({
          path: "/",
          component: () => <div data-testid="home">Home</div>,
        });

        admin = $page({
          path: "/admin",
          use: [$deny()],
          component: () => <div data-testid="admin">Secret Admin</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/admin");
      });

      // Regression: client-side navigation must honour the page's `use`
      // middleware, not just SSR. The guarded component must NOT render.
      await waitFor(() => {
        expect(document.querySelector('[data-testid="admin"]')).toBeNull();
      });
    });

    it("renders a $page whose use middleware passes through", async () => {
      const $allow = (): Middleware =>
        createMiddleware({
          name: "$allow",
          handler: ({ next }) => next,
        });

      class App {
        ok = $page({
          path: "/ok",
          use: [$allow()],
          loader: () => ({ value: "data" }),
          component: ({ value }: { value: string }) => (
            <div data-testid="ok">Allowed: {value}</div>
          ),
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/ok");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="ok"]')?.textContent).toBe(
          "Allowed: data",
        );
      });
    });

    it("redirects to the login page when a guard denies an unauthenticated user", async () => {
      // No user in the store → the guard denies → the router should send the
      // user to the page named "login", carrying the blocked path.
      const $deny = (): Middleware =>
        createMiddleware({
          name: "$deny",
          handler: () => async () => undefined,
        });

      class App {
        home = $page({
          path: "/",
          component: () => <div data-testid="home">Home</div>,
        });

        login = $page({
          path: "/login",
          name: "login",
          component: () => <div data-testid="login">Login</div>,
        });

        admin = $page({
          path: "/admin",
          use: [$deny()],
          component: () => <div data-testid="admin">Secret Admin</div>,
        });
      }

      alepha = Alepha.create().with(AlephaReact).with(App);
      await alepha.start();

      const router = alepha.inject(ReactRouter);

      await act(async () => {
        await router.push("/admin");
      });

      await waitFor(() => {
        expect(document.querySelector('[data-testid="login"]')).not.toBeNull();
      });
      expect(document.querySelector('[data-testid="admin"]')).toBeNull();

      // URL synced to the login route, with the blocked path as ?redirect=.
      expect(window.location.pathname).toBe("/login");
      expect(window.location.search).toContain("redirect=");
    });
  });
});
