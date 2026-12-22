import { Alepha } from "alepha";
import { AlephaReact, ErrorBoundary } from "alepha/react";
import { act, lazy, Suspense, useState } from "react";
import { afterEach, beforeEach, describe, it, vi } from "vitest";

import {
  $page,
  NestedView,
  ReactBrowserProvider,
  ReactChunkRecovery,
} from "../index.browser.ts";

const GUARD = "alepha:chunk-reload";

/**
 * A recovery whose network is switchable, and which records the reloads jsdom
 * cannot do.
 */
class RecordingRecovery extends ReactChunkRecovery {
  public static offline = false;
  public static left: string[] = [];

  public override async isOffline(): Promise<boolean> {
    return RecordingRecovery.offline;
  }

  protected override leave(url?: URL): void {
    RecordingRecovery.left.push(url ? url.pathname : "reload");
  }
}

const text = () => document.getElementById("root")?.textContent ?? "";

/**
 * A `React.lazy` inside a page (#Q6111): its import fails while rendering, so
 * it reaches the router's error boundary, never the page's own `lazy`.
 */
describe("A lazy component whose chunk a deployment removed", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    document.body.innerHTML = '<div id="root"></div>';
    sessionStorage.clear();
    RecordingRecovery.offline = false;
    RecordingRecovery.left = [];
    // React and the renderer both log a caught error.
    vi.stubGlobal("console", { ...console, error: () => undefined });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const stale = () =>
    lazy(async (): Promise<{ default: () => null }> => {
      throw new TypeError(
        "Failed to fetch dynamically imported module: https://app.test/chunk.Ab1.js",
      );
    });

  /**
   * A page with a button that opens a lazy menu.
   */
  const pageWith = (Menu: ReturnType<typeof stale>) => () => {
    const [open, setOpen] = useState(false);
    return (
      <main>
        home page
        <button type="button" onClick={() => setOpen(true)}>
          open
        </button>
        {open && (
          <Suspense fallback={null}>
            <Menu />
          </Suspense>
        )}
      </main>
    );
  };

  const start = async (App: new () => object) => {
    const alepha = Alepha.create()
      .with({ provide: ReactChunkRecovery, use: RecordingRecovery })
      .with(AlephaReact)
      .with(App);
    const caught: unknown[] = [];
    alepha.events.on("react:render:caught", ({ error }) => {
      caught.push(error);
    });
    await act(async () => {
      await alepha.start();
    });
    return { alepha, caught };
  };

  const open = () =>
    act(async () => {
      document.querySelector("button")?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

  class Home {
    home = $page({ path: "/", component: pageWith(stale()) });
  }

  it("reloads the page, showing no error and reporting no crash", async ({
    expect,
  }) => {
    window.history.replaceState(null, "", "/#section");
    const { caught } = await start(Home);
    expect(text()).toContain("home page");

    await open();

    expect(RecordingRecovery.left).toEqual(["reload"]);
    expect(sessionStorage.getItem(GUARD)).not.toBeNull();
    expect(text()).toBe("");
    expect(caught).toEqual([]);
  });

  it("shows the page's skeleton while the reload is on its way", async ({
    expect,
  }) => {
    class App {
      home = $page({
        path: "/",
        component: pageWith(stale()),
        loading: () => <p>skeleton</p>,
      });
    }
    await start(App);

    await open();

    expect(RecordingRecovery.left).toEqual(["reload"]);
    expect(text()).toBe("skeleton");
  });

  it("reloads before the page's error handler or a layout's own boundary answers", async ({
    expect,
  }) => {
    class App {
      layout = $page({
        path: "/",
        component: () => (
          <NestedView errorBoundary={() => <p>layout fallback</p>} />
        ),
        errorHandler: () => <p>handler</p>,
        children: () => [this.home],
      });
      home = $page({ path: "/", component: pageWith(stale()) });
    }
    await start(App);

    await open();

    expect(RecordingRecovery.left).toEqual(["reload"]);
    expect(text()).toBe("");
  });

  it("gives up right after a reload, on the ordinary error view, and reports it", async ({
    expect,
  }) => {
    sessionStorage.setItem(GUARD, String(Date.now()));
    class App {
      home = $page({
        path: "/",
        component: pageWith(stale()),
        errorHandler: (error) => <p>handled: {error.message}</p>,
      });
    }
    const { caught } = await start(App);

    await open();

    expect(RecordingRecovery.left).toEqual([]);
    expect(text()).toContain("handled: Failed to fetch dynamically");
    expect(caught).toHaveLength(1);
  });

  it("shows the offline screen with no network, and reloads on a retry once it is back", async ({
    expect,
  }) => {
    RecordingRecovery.offline = true;
    const { caught } = await start(Home);

    await open();

    const screen = () => document.querySelector("[data-alepha-offline]");
    expect(screen()?.getAttribute("data-alepha-offline")).toBe("network");
    expect(RecordingRecovery.left).toEqual([]);
    expect(sessionStorage.getItem(GUARD)).toBeNull();
    expect(caught).toEqual([]);

    const retry = () =>
      act(async () => {
        screen()?.querySelector("button")?.click();
      });
    await retry();
    expect(RecordingRecovery.left).toEqual([]);
    expect(screen()).not.toBeNull();

    RecordingRecovery.offline = false;
    await retry();
    expect(RecordingRecovery.left).toEqual(["reload"]);
  });

  it("clears with a navigation to another page", async ({ expect }) => {
    RecordingRecovery.offline = true;
    class App {
      home = $page({ path: "/", component: pageWith(stale()) });
      other = $page({ path: "/other", component: () => <p>other page</p> });
    }
    const { alepha } = await start(App);
    await open();

    await act(async () => {
      await alepha.inject(ReactBrowserProvider).push("/other");
    });

    expect(text()).toBe("other page");
  });

  it("checks the network again when the same part is opened once it is back", async ({
    expect,
  }) => {
    RecordingRecovery.offline = true;
    class App {
      home = $page({ path: "/", component: pageWith(stale()) });
      other = $page({ path: "/other", component: () => <p>other page</p> });
    }
    const { alepha } = await start(App);
    const push = (path: string) =>
      act(async () => {
        await alepha.inject(ReactBrowserProvider).push(path);
      });
    await open();
    await push("/other");
    RecordingRecovery.offline = false;
    await push("/");

    await open();

    expect(document.querySelector("[data-alepha-offline]")).toBeNull();
    expect(RecordingRecovery.left).toEqual(["reload"]);
  });

  it("shows the error view when the browser blocks the storage the loop guard needs", async ({
    expect,
  }) => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new DOMException("Access is denied", "SecurityError");
      },
    });
    class App {
      home = $page({
        path: "/",
        component: pageWith(stale()),
        errorHandler: (error) => <p>handled: {error.message}</p>,
      });
    }
    const { caught } = await start(App);

    await open();

    expect(RecordingRecovery.left).toEqual([]);
    expect(text()).toContain("handled: Failed to fetch dynamically");
    expect(caught).toHaveLength(1);
  });

  it("leaves it to an app's own boundary around the part, and reports it", async ({
    expect,
  }) => {
    const Menu = stale();
    const Guarded = lazy(async () => ({
      default: () => (
        <ErrorBoundary fallback={() => <i>menu unavailable</i>}>
          <Menu />
        </ErrorBoundary>
      ),
    }));
    class App {
      home = $page({ path: "/", component: pageWith(Guarded as never) });
    }
    const { caught } = await start(App);

    await open();

    expect(RecordingRecovery.left).toEqual([]);
    expect(text()).toContain("home page");
    expect(text()).toContain("menu unavailable");
    expect(caught).toHaveLength(1);
  });

  it("leaves any other render error to the error view", async ({ expect }) => {
    const Broken = lazy(async (): Promise<{ default: () => null }> => {
      throw new TypeError("x is undefined");
    });
    class App {
      home = $page({
        path: "/",
        component: pageWith(Broken),
        errorHandler: (error) => <p>handled: {error.message}</p>,
      });
    }
    const { caught } = await start(App);

    await open();

    expect(RecordingRecovery.left).toEqual([]);
    expect(text()).toBe("handled: x is undefined");
    expect(caught).toHaveLength(1);
  });

  it("reloads from an overlay too", async ({ expect }) => {
    const Menu = stale();
    class App {
      board = $page({ path: "/", component: () => <main>board</main> });
      card = $page({
        path: "/card",
        component: () => <p>card page</p>,
        overlay: {
          over: () => [this.board],
          component: () => (
            <Suspense fallback={null}>
              <Menu />
            </Suspense>
          ),
        },
      });
    }
    const { alepha, caught } = await start(App);

    await act(async () => {
      await alepha.inject(ReactBrowserProvider).push("/card");
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(RecordingRecovery.left).toEqual(["reload"]);
    expect(text()).toBe("board");
    expect(caught).toEqual([]);
  });
});
