import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import {
  type QuestResource,
  questResourceSchema,
} from "../src/api/schemas/questResourceSchema.ts";
import { WorkRouter } from "../src/web/app/WorkRouter.ts";

class FakeQuestLinkProvider extends LinkProvider {
  public getQuestCalls = 0;
  public quest!: QuestResource;

  override client(): any {
    return virtualClientFake({
      getQuestByShortId: async () => {
        this.getQuestCalls += 1;
        return this.quest;
      },
    });
  }
}

describe("WorkRouter quest cache", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("serves a revisited quest from QueryCache without re-fetching in the route loader (#Q4966)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeQuestLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    const router = alepha.inject(WorkRouter);
    const provider = alepha.inject(FakeQuestLinkProvider);
    await alepha.start();

    const project = projectFixture({ id: 1, slug: "acme" });
    alepha.store.set(currentProjectAtom, project);
    const generated = alepha.inject(FakeProvider).generate(questResourceSchema);
    provider.quest = {
      ...generated,
      id: 81,
      shortId: 81,
      projectId: project.id,
      title: "Cache me",
    };

    const loader = router.projectQuest.options.loader as (ctx: {
      params: { shortId: number };
    }) => Promise<{ quest: QuestResource }>;

    const first = await loader({ params: { shortId: 81 } });
    expect(first.quest.title).toBe("Cache me");
    expect(provider.getQuestCalls).toBe(1);

    // Revisit serves directly from QueryCache; QuestView handles SWR if stale.
    const second = await loader({ params: { shortId: 81 } });
    expect(second.quest.title).toBe("Cache me");
    expect(provider.getQuestCalls).toBe(1);

    // Invalidation clears the cached entry so the next visit fetches fresh.
    alepha.inject(QueryCache).invalidate(["quest", project.id]);
    const third = await loader({ params: { shortId: 81 } });
    expect(third.quest.title).toBe("Cache me");
    expect(provider.getQuestCalls).toBe(2);
  });
});
