import type { StoredCard } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ChatI18n } from "../../services/ChatI18n.ts";
import CardPin from "./CardPin.tsx";

let pins: unknown[] = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listProjectDashboards: async () => ({
        dashboards: [
          { first: true, cards: 0 },
          { id: 4, name: "Ops", slug: "ops", first: false, cards: 2 },
        ],
      }),
      pinChatCard: async (request: unknown) => {
        pins.push(request);
        return {};
      },
    });
  }
}

const card: StoredCard = { v: 1, blocks: [{ type: "text", text: "Quiet." }] };

/**
 * Pin to dashboard on a bot's card (#Q5930): which dashboard, and who will
 * see the figures; nothing for a card or a member the server would refuse.
 */
describe("CardPin (#Q5930)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    pins = [];
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    shown: StoredCard = card,
    permissions = ["project:read", "project:update"],
  ) => {
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, permissions }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <CardPin
          projectId={7}
          roomId="0193f000-0000-7000-8000-0000000000ff"
          messageId="0193f000-0000-7000-8000-000000000002"
          cardIndex={1}
          card={shown}
        />
      </AlephaContext.Provider>,
    );
  };

  it("sends the message, the card's place and the dashboard, and never the card", async () => {
    await mount();
    fireEvent.click(screen.getByTestId("card-pin"));
    const boards = await screen.findAllByTestId("card-pin-dashboard");
    expect(boards.map((it) => it.textContent)).toEqual(["Dashboard", "Ops"]);
    expect(screen.getByRole("dialog").textContent).toContain(
      "Everyone who can read the project's dashboard will see these figures.",
    );
    fireEvent.click(boards[1]!);
    await waitFor(() => expect(pins).toHaveLength(1));
    expect(pins[0]).toMatchObject({
      params: {
        projectId: 7,
        roomId: "0193f000-0000-7000-8000-0000000000ff",
        messageId: "0193f000-0000-7000-8000-000000000002",
        index: 1,
      },
      body: { dashboardId: 4 },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("names no dashboard for the first, unnamed one", async () => {
    await mount();
    fireEvent.click(screen.getByTestId("card-pin"));
    fireEvent.click((await screen.findAllByTestId("card-pin-dashboard"))[0]!);
    await waitFor(() => expect(pins).toHaveLength(1));
    expect(pins[0]).toMatchObject({ body: {} });
  });

  it("is absent without project:update, on a card that asks, and on one this version cannot draw", async () => {
    const cases: Array<[StoredCard, string[]?]> = [
      [card, ["project:read"]],
      [
        {
          v: 1,
          blocks: [
            { type: "actions", buttons: [{ label: "Go", posts: "Go" }] },
          ],
        },
      ],
      [{ v: 1, blocks: [{ type: "hologram" }] }],
    ];
    for (const [shown, permissions] of cases) {
      await mount(shown, permissions);
      expect(screen.queryByTestId("card-pin")).toBeNull();
      cleanup();
      await alepha?.stop();
      alepha = undefined;
    }
  });
});
