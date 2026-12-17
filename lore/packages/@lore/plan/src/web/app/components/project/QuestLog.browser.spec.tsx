import { I18n } from "@lore/core/web";
import { render, screen, within } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  type QuestResource,
  questResourceSchema,
} from "../../../../api/schemas/questResourceSchema.ts";
import { currentAssignedQuestsAtom } from "../../atoms/currentAssignedQuestsAtom.ts";
import { PlanI18n } from "../../services/PlanI18n.ts";
import QuestLog from "./QuestLog.tsx";

/**
 * The routes a quest item links to.
 */
class Routes {
  quest = $page({
    name: "projectQuest",
    path: "/quests/:shortId",
    component: () => null,
  });
}

const ME = "00000000-0000-4000-8000-0000000000f1";

const quest = (
  faker: FakeProvider,
  id: number,
  started: boolean,
): QuestResource => {
  const generated = faker.generate(questResourceSchema);
  return {
    ...generated,
    id,
    shortId: id,
    projectId: 1,
    title: `Quest ${id}`,
    area: "core",
    acceptedBy: ME,
    acceptedAt: started ? "2026-12-01T10:00:00.000Z" : undefined,
    completedAt: undefined,
    shelvedAt: undefined,
    heldAt: undefined,
    draftAt: undefined,
    metadata: {
      ...generated.metadata,
      status: started ? "in_progress" : "todo",
    },
  };
};

/**
 * Assigned is not started (#Q4823): the Quest Log lists the quests you hold,
 * and the ones you have not started wait under Up next, below the rest.
 */
describe("QuestLog", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("shows an assigned todo quest under Up next, below the started ones", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const faker = alepha.inject(FakeProvider);
    alepha.store.set(currentAssignedQuestsAtom, [
      quest(faker, 1, true),
      quest(faker, 2, false),
    ]);

    render(
      <AlephaContext.Provider value={alepha}>
        <QuestLog onCollapse={() => {}} />
      </AlephaContext.Provider>,
    );

    const upNext = await screen.findByTestId("quest-log-up-next");
    expect(within(upNext).getByText("Up next")).toBeTruthy();
    expect(within(upNext).getByText("Quest 2")).toBeTruthy();
    expect(within(upNext).queryByText("Quest 1")).toBe(null);
    expect(screen.getByText("Quest 1")).toBeTruthy();
  });
});
