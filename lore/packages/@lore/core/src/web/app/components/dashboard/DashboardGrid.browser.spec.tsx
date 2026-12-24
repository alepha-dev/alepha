import { cleanup, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { DashboardCardResource } from "../../../../api/schemas/dashboardCardResourceSchema.ts";
import type { DashboardCardValue } from "../../../../api/schemas/dashboardCardValueSchema.ts";
import { I18n } from "../../services/I18n.ts";
import DashboardGrid from "./DashboardGrid.tsx";

const noop = () => {};

const cardOf = (id: number, section?: string): DashboardCardResource => ({
  id,
  metric: `metric${id}`,
  scope: { kind: "projects", projectIds: [1] },
  filters: {},
  size: 1,
  height: 1,
  position: id,
  ...(section ? { section } : {}),
});

const valueOf = (cardId: number): DashboardCardValue => ({
  cardId,
  ok: true,
  value: cardId,
  detail: {},
  scopeNames: [],
});

/**
 * On a phone a tile shows once those above it have their value (#Q6323), so
 * none is on screen under one that grows. In classes, since jsdom lays
 * nothing out: `dashboard-phone-load.spec.ts` measures it in a browser.
 */
describe("DashboardGrid on a phone", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (cards: DashboardCardResource[], resolved?: number[]) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <DashboardGrid
          cards={cards}
          values={resolved?.map(valueOf)}
          metrics={new Map()}
          boardProjectId={1}
          onReorder={noop}
          onAdd={noop}
          onChangeScope={noop}
          onDuplicate={noop}
          onRemove={noop}
        />
      </AlephaContext.Provider>,
    );
    const shown = (testId: string) =>
      screen
        .queryAllByTestId(testId)
        .map((it) => !it.classList.contains("max-sm:hidden"));
    return {
      tiles: shown("dashboard-card"),
      sections: shown("dashboard-section"),
      waiting: screen.queryAllByTestId("dashboard-waiting-tile").length,
    };
  };

  it("shows the first tile alone before any value", async ({ expect }) => {
    expect(await mount([1, 2, 3].map((id) => cardOf(id)))).toEqual({
      tiles: [true, false, false],
      sections: [true],
      waiting: 2,
    });
  });

  it("holds a tile that has its value under one that has not", async ({
    expect,
  }) => {
    expect(
      await mount(
        [1, 2, 3].map((id) => cardOf(id)),
        [1, 3],
      ),
    ).toEqual({
      tiles: [true, true, false],
      sections: [true],
      waiting: 1,
    });
  });

  it("holds the sections under the tile it waits for, their heading included", async ({
    expect,
  }) => {
    const cards = [cardOf(1, "Plan"), cardOf(2, "Plan"), cardOf(3, "Ship")];
    expect(await mount(cards, [1])).toEqual({
      tiles: [true, true, false],
      sections: [true, false],
      waiting: 1,
    });
  });

  it("shows every tile once they all have their value", async ({ expect }) => {
    expect(
      await mount(
        [1, 2].map((id) => cardOf(id)),
        [1, 2],
      ),
    ).toEqual({
      tiles: [true, true],
      sections: [true],
      waiting: 0,
    });
  });
});
