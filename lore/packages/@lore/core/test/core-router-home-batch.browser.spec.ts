import { virtualClientFake } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import { CoreRouter } from "../src/web/app/CoreRouter.ts";

class FakeHomeLinkProvider extends LinkProvider {
  public order: string[] = [];
  public boardCalls = 0;
  public overviewCalls = 0;
  public resolveOverview!: () => void;

  override client(): any {
    return virtualClientFake({
      getHomeOverview: () => {
        this.overviewCalls += 1;
        this.order.push("getHomeOverview:start");
        return new Promise((resolve) => {
          this.resolveOverview = () => {
            this.order.push("getHomeOverview:done");
            resolve({
              projects: [],
              totalCount: 0,
              ownedCount: 0,
              maxProjects: 10,
              canCreate: true,
              dock: [],
            });
          };
        });
      },
      getHomeBoard: async () => {
        this.boardCalls += 1;
        this.order.push("getHomeBoard:start");
        return { assigned: [], recent: [], reviews: [] };
      },
    });
  }
}

describe("CoreRouter home batching", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("starts getHomeBoard alongside getHomeOverview in the same tick on / and reuses it in home.loader (#Q4966)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeHomeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    const router = alepha.inject(CoreRouter);
    const provider = alepha.inject(FakeHomeLinkProvider);
    await alepha.start();

    const user = { id: "u1", roles: ["user"] };
    const layoutLoader = router.layout.options.loader as (ctx: {
      user: typeof user;
      url: URL;
    }) => Promise<unknown>;
    const homeLoader = router.home.options.loader as (ctx: {
      user: typeof user;
    }) => Promise<{ board?: Promise<unknown> }>;

    const layoutPromise = layoutLoader({
      user,
      url: new URL("http://localhost/"),
    });

    // Both calls must start before `getHomeOverview` resolves so BatchCollector
    // folds them into one `/api/_batch` round trip.
    expect(provider.overviewCalls).toBe(1);
    expect(provider.boardCalls).toBe(1);
    expect(provider.order).toEqual([
      "getHomeOverview:start",
      "getHomeBoard:start",
    ]);

    provider.resolveOverview();
    await layoutPromise;

    const homeResult = await homeLoader({ user });
    await homeResult.board;
    // `home.loader` consumed the in-flight promise instead of fetching again.
    expect(provider.boardCalls).toBe(1);
  });
});
