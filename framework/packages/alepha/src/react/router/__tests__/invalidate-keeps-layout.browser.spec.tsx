import { Alepha } from "alepha";
import { AlephaReact } from "alepha/react";
import { act, useEffect, useState } from "react";
import { beforeEach, describe, it } from "vitest";

import { $page, NestedView, ReactRouter } from "../index.browser.ts";

/**
 * `router.invalidate()` re-runs the loaders and remounts nothing (#Q6158).
 *
 * The root layer used to be wrapped in `ClientOnly` for a page that is not
 * server-rendered, and left bare for one that is. A navigation between the
 * two reuses the layout's layer, so the view on screen kept the first page's
 * shape, and the next `invalidate()`, which builds every layer again, changed
 * the root's element type: the whole layout was mounted anew, its state lost.
 */
describe("router.invalidate() and the root layout", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>';
  });

  const setup = async (start: string) => {
    window.history.replaceState({}, "", start);
    const layouts = new Set<object>();
    let loads = 0;

    const Layout = () => {
      // Counts instances, not effect runs: StrictMode runs each mount effect
      // twice for one instance.
      const [instance] = useState(() => ({}));
      useEffect(() => {
        layouts.add(instance);
      }, [instance]);
      return <NestedView />;
    };

    class App {
      layout = $page({
        path: "/",
        loader: async () => {
          loads++;
          return {};
        },
        component: Layout,
      });

      home = $page({
        parent: this.layout,
        path: "/",
        ssr: true,
        component: () => <p>home</p>,
      });

      project = $page({
        parent: this.layout,
        path: "/project",
        ssr: false,
        component: () => <p>project</p>,
      });
    }

    const alepha = Alepha.create().with(AlephaReact).with(App);
    await act(async () => {
      await alepha.start();
    });
    const router = alepha.inject(ReactRouter);

    return {
      go: (url: `/${string}`) => act(() => router.push(url)),
      invalidate: () => act(() => router.invalidate()),
      mounts: () => layouts.size,
      loads: () => loads,
    };
  };

  it("keeps the layout after going from a server-rendered page to one that is not", async ({
    expect,
  }) => {
    const { go, invalidate, mounts, loads } = await setup("/");
    await go("/project");
    const before = loads();

    await invalidate();

    expect(document.body.textContent).toBe("project");
    expect(loads()).toBe(before + 1);
    expect(mounts()).toBe(1);
  });

  it("keeps the layout after going from a page that is not server-rendered to one that is", async ({
    expect,
  }) => {
    const { go, invalidate, mounts, loads } = await setup("/project");
    await go("/");
    const before = loads();

    await invalidate();

    expect(document.body.textContent).toBe("home");
    expect(loads()).toBe(before + 1);
    expect(mounts()).toBe(1);
  });
});
