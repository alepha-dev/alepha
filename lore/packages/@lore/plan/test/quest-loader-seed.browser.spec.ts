import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { HttpError } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import {
  type QuestResource,
  questResourceSchema,
} from "../src/api/schemas/questResourceSchema.ts";
import { WorkRouter } from "../src/web/app/WorkRouter.ts";

/**
 * The server: one quest, its questline and its comments, the last two
 * refused while `down` is set.
 */
class FakeQuestLinkProvider extends LinkProvider {
  public calls: string[] = [];
  public down = false;
  public quest!: QuestResource;
  public readonly line = { predecessors: [], dependents: [] };
  public readonly comments = [{ id: 1 }];

  override client(): any {
    return virtualClientFake({
      getQuestByShortId: async () => this.answer("quest", this.quest),
      getQuestLine: async () => this.around("line", this.line),
      listQuestComments: async () => this.around("comments", this.comments),
    });
  }

  protected answer<T>(name: string, value: T): T {
    this.calls.push(name);
    return value;
  }

  protected around<T>(name: string, value: T): T {
    this.answer(name, value);
    if (this.down) {
      throw new HttpError({ status: 503 }, { message: "slow" });
    }
    return value;
  }
}

type QuestLoader = (ctx: {
  params: { shortId: number };
}) => Promise<{ quest: QuestResource }>;

/**
 * The questline and the comments were read after the quest page's first
 * paint, and pushed down what was already on screen (#Q6139): the loader
 * reads them with the quest.
 */
describe("WorkRouter quest loader seed", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const setup = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeQuestLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    const router = alepha.inject(WorkRouter);
    const server = alepha.inject(FakeQuestLinkProvider);
    const cache = alepha.inject(QueryCache);
    await alepha.start();
    alepha.store.set(currentProjectAtom, projectFixture({ id: 1 }));
    server.quest = {
      ...alepha.inject(FakeProvider).generate(questResourceSchema),
      id: 70,
      shortId: 7,
      projectId: 1,
    };
    const load = () =>
      (router.projectQuest.options.loader as QuestLoader)({
        params: { shortId: 7 },
      });
    const entries = () => ({
      line: cache.get(["quest-line", 70])?.data,
      comments: cache.get(["quest-comments", 70, server.quest.updatedAt])?.data,
    });
    return { load, server, entries };
  };

  it("hands the page its questline and its comments", async ({ expect }) => {
    const { load, server, entries } = await setup();

    await load();

    expect(entries()).toEqual({
      line: server.line,
      comments: { questId: 70, rows: server.comments },
    });
  });

  it("asks for neither again while the page holds them", async ({ expect }) => {
    const { load, server } = await setup();

    await load();
    await load();

    expect(server.calls.filter((name) => name !== "quest").sort()).toEqual([
      "comments",
      "line",
    ]);
  });

  it("still renders the quest when both reads fail", async ({ expect }) => {
    const { load, server, entries } = await setup();
    server.down = true;

    const { quest } = await load();

    expect(quest.id).toBe(70);
    expect(entries()).toEqual({ line: undefined, comments: undefined });
  });
});
