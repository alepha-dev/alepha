import { Alepha } from "alepha";
import { AlephaReact } from "alepha/react";
import { act } from "react";
import { beforeEach, describe, it } from "vitest";

import {
  $page,
  chunkUnreachableError,
  isChunkUnreachable,
  ReactBrowserProvider,
  ReactPageProvider,
  reactBootOptions,
} from "../index.browser.ts";

/**
 * A page provider whose network is switchable: `offline` is what the probe a
 * chunk failure runs would find.
 */
class SwitchablePageProvider extends ReactPageProvider {
  public static offline = true;

  protected override async isOffline(): Promise<boolean> {
    return SwitchablePageProvider.offline;
  }

  public chunkLoadError(error: unknown): boolean {
    return this.isChunkLoadError(error);
  }
}

/**
 * How each browser words a dynamic import that could not be fetched.
 */
const wordings = {
  chromium: new TypeError(
    "Failed to fetch dynamically imported module: https://app.test/chunk.Ab1.js",
  ),
  firefox: new TypeError(
    "error loading dynamically imported module: https://app.test/chunk.Ab1.js",
  ),
  safari: new TypeError("Importing a module script failed."),
};

const text = () => document.getElementById("root")?.textContent ?? "";
const offlineScreen = () => document.querySelector("[data-alepha-offline]");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("A chunk out of reach with no network", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    document.body.innerHTML = '<div id="root"></div>';
    sessionStorage.clear();
    SwitchablePageProvider.offline = true;
  });

  const start = async (App: new () => object) => {
    const alepha = Alepha.create()
      .with({ provide: ReactPageProvider, use: SwitchablePageProvider })
      .with(AlephaReact)
      .with(App);
    alepha.store.set(reactBootOptions, { offline: true, deadline: 1000 });
    await act(async () => {
      await alepha.start();
    });
    await act(async () => {});
    return alepha;
  };

  for (const [browser, error] of Object.entries(wordings)) {
    it(`is a chunk load error in ${browser}'s wording`, ({ expect }) => {
      const alepha = Alepha.create()
        .with({ provide: ReactPageProvider, use: SwitchablePageProvider })
        .with(AlephaReact);

      expect(alepha.inject(SwitchablePageProvider).chunkLoadError(error)).toBe(
        true,
      );
    });

    it(`ends the first transition on the offline screen, never reloading (${browser})`, async ({
      expect,
    }) => {
      class App {
        home = $page({
          path: "/",
          lazy: async () => {
            throw error;
          },
        });
      }

      await start(App);

      expect(offlineScreen()?.getAttribute("data-alepha-offline")).toBe(
        "network",
      );
      expect(sessionStorage.getItem("alepha:chunk-reload")).toBeNull();
    });
  }

  it("says unreachable in the words a network failure uses, the import's kept", ({
    expect,
  }) => {
    const error = chunkUnreachableError(wordings.safari);

    expect(error).toBeInstanceOf(TypeError);
    expect(isChunkUnreachable(error)).toBe(true);
    expect(isChunkUnreachable(wordings.safari)).toBe(false);
    expect(error.message).toMatch(/^Failed to fetch/);
    expect(error.cause).toBe(wordings.safari);
  });

  it("commits the offline screen for a later navigation, its URL kept, and retry renders the page", async ({
    expect,
  }) => {
    let reachable = false;
    class App {
      home = $page({ path: "/", component: () => <main>home page</main> });
      notes = $page({
        path: "/notes",
        lazy: async () => {
          if (!reachable) {
            throw wordings.chromium;
          }
          return { default: () => <main>notes page</main> };
        },
      });
    }
    const alepha = await start(App);
    expect(text()).toBe("home page");

    await act(async () => {
      await alepha.inject(ReactBrowserProvider).push("/notes");
    });
    await act(async () => {});

    expect(offlineScreen()?.getAttribute("data-alepha-offline")).toBe(
      "network",
    );
    expect(window.location.pathname).toBe("/notes");
    expect(sessionStorage.getItem("alepha:chunk-reload")).toBeNull();

    reachable = true;
    SwitchablePageProvider.offline = false;
    await act(async () => {
      offlineScreen()?.querySelector<HTMLButtonElement>("button")?.click();
    });
    await act(async () => {});

    expect(text()).toBe("notes page");
  });

  it("still reloads when the network answers: a deploy replaced the chunk", async ({
    expect,
  }) => {
    SwitchablePageProvider.offline = false;
    class App {
      home = $page({ path: "/", component: () => <main>home page</main> });
      notes = $page({
        path: "/notes",
        lazy: async () => {
          throw wordings.firefox;
        },
      });
    }
    const alepha = await start(App);

    await act(async () => {
      void alepha.inject(ReactBrowserProvider).push("/notes");
      await wait(50);
    });

    expect(sessionStorage.getItem("alepha:chunk-reload")).not.toBeNull();
    expect(offlineScreen()).toBeNull();
  });
});
