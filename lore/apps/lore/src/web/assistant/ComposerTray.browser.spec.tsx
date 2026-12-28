import type { ChatMessageResource } from "@lore/chat/schemas";
import { ChatI18n, ChatShell } from "@lore/chat/web";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  BotConsent,
  ComposerTray,
  type ComposerTrayCard,
  ComposerTrayRegistry,
  currentProjectAtom,
  I18n,
} from "@lore/core/web";
import { PlanI18n, WorkShell } from "@lore/plan/web";
import { cleanup, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getEpicByNumber: async () => ({
        id: 50,
        number: 12,
        projectId: 7,
        title: "Epic 12",
        status: "ready",
      }),
      getEpicReviews: async () => ({
        reviews: [
          {
            id: 1,
            epicId: 50,
            items: [
              {
                id: 1,
                reviewId: 1,
                epicId: 50,
                number: 1,
                kind: "question",
                title: "Which table?",
                context: "",
                suggestions: [],
                state: "open",
                createdAt: "2026-12-21T10:00:00.000Z",
                updatedAt: "2026-12-21T10:00:00.000Z",
              },
            ],
          },
        ],
        openQuestions: 1,
        openBlockers: 0,
      }),
      answerChatCard: async () => ({}) as ChatMessageResource,
    });
  }
}

/**
 * The tray above a composer with every kind of input the app registers
 * (#Q5923): a bot's card from `@lore/chat`, an epic's review from
 * `@lore/plan`. Neither package can see the other, so the app holds the spec.
 */
describe("ComposerTray with Chat's and Plan's entries", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const card: ComposerTrayCard = {
    messageId: "0193f000-0000-7000-8000-000000000001",
    cardIndex: 0,
    title: "Start it now?",
    block: { type: "actions", buttons: [{ label: "Go", posts: "Go" }] },
    botName: "Lore",
  };

  it("draws the bot's card, then the epic's review, in one tray", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(PlanI18n);
    alepha.inject(ComposerTrayRegistry);
    // Plan's first: `order` decides, not the boot order.
    alepha.inject(WorkShell);
    alepha.inject(ChatShell);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture({ id: 7 }));
    render(
      <AlephaContext.Provider value={alepha}>
        <ComposerTray
          context={{
            projectId: 7,
            projectSlug: "acme",
            roomId: "0193f000-0000-7000-8000-0000000000ff",
            epicNumbers: [12],
            cards: [card],
          }}
        />
      </AlephaContext.Provider>,
    );

    const review = await screen.findByTestId("epic-review-tray-12");
    const asked = screen.getByTestId("card-input-panel");
    const tray = screen.getByTestId("composer-tray");
    expect(tray.contains(review)).toBe(true);
    expect(tray.contains(asked)).toBe(true);
    expect(
      asked.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
