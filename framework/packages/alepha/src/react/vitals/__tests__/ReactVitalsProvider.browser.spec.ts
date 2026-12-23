import { Alepha } from "alepha";
import { AlephaReactRouter, type ReactRouterState } from "alepha/react/router";
import { describe, it } from "vitest";

import { ReactVitalsProvider } from "../index.ts";

describe("ReactVitalsProvider", () => {
  class TestProvider extends ReactVitalsProvider {
    public get current() {
      return this.path;
    }

    public navigations = 0;

    /** Count the pages the collector is told of. */
    public count() {
      if (!this.collector) throw new Error("nothing observes yet");
      this.collector.navigated = () => {
        this.navigations++;
      };
    }
  }

  const end = (alepha: Alepha, pathname: string, overlay?: string) =>
    alepha.events.emit("react:transition:end", {
      state: {
        url: new URL(`http://localhost${pathname}`),
        overlay: overlay
          ? { url: new URL(`http://localhost${overlay}`) }
          : undefined,
      } as ReactRouterState,
    });

  it("follows the router, to the overlay's URL when one is open", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const provider = alepha.inject(TestProvider);
    await alepha.start();

    await end(alepha, "/a");
    expect(provider.current).toBe("/a");

    await end(alepha, "/a", "/cards/1");
    expect(provider.current).toBe("/cards/1");
  });

  it("starts a new page's score on a navigation, not on the first page nor on a query", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const provider = alepha.inject(TestProvider);
    await alepha.start();
    provider.count();

    await end(alepha, "/a");
    await end(alepha, "/a?tab=2");
    expect(provider.navigations).toBe(0);

    await end(alepha, "/b");
    expect(provider.navigations).toBe(1);
  });

  it("is opt-in: the router does not register it", async ({ expect }) => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    await alepha.start();

    expect(alepha.has(ReactVitalsProvider)).toBe(false);
  });
});
