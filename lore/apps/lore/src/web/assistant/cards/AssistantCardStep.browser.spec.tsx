import { ChatI18n } from "@lore/chat/web";
import type { StoredCard } from "@lore/core/schemas";
import { virtualClientFake } from "@lore/core/testing";
import {
  BotConsent,
  CardBlockViewRegistry,
  ElementReferenceRegistry,
  I18n,
} from "@lore/core/web";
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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import {
  AssistantCards,
  type AssistantCardStepPayload,
} from "./AssistantCards.ts";
import AssistantCardStep from "./AssistantCardStep.tsx";

let answers: Array<{ params: unknown; body: unknown }> = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      answerChatCard: async (request: { params: unknown; body: unknown }) => {
        answers.push(request);
        return {};
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

const payload = (
  card: AssistantCardStepPayload["loreCard"]["card"],
  input?: boolean,
): AssistantCardStepPayload => ({
  loreCard: {
    messageId: "0193f000-0000-7000-8000-000000000002",
    roomId: "0193f000-0000-7000-8000-0000000000aa",
    index: 1,
    card,
    ...(input ? { input } : {}),
  },
});

/**
 * A bot's card in the floating assistant and an Agents session (#E249,
 * #Q5879): drawn under its `card_show` step, its input as an entry of its own
 * at the end of the answer (#Q5914), answered through the room's endpoint.
 */
describe("AssistantCardStep (#Q5879)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    answers = [];
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (step: AssistantCardStepPayload) => {
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(StubRoutes);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(CardBlockViewRegistry);
    alepha.inject(ElementReferenceRegistry);
    alepha.inject(AppI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <AssistantCardStep
          payload={step}
          projectId={7}
          projectSlug="acme"
          botName="Lore"
        />
      </AlephaContext.Provider>,
    );
  };

  it("draws a display card under its step, with no input", async () => {
    await mount(
      payload({
        v: 1,
        title: "Where Acme stands",
        blocks: [
          {
            type: "stat",
            label: "Open quests",
            value: 6,
            source: { tool: "quest_list" },
          },
        ],
      }),
    );
    expect(screen.getByTestId("bot-answer-card").textContent).toContain(
      "Open quests",
    );
    expect(screen.queryByTestId("card-input-panel")).toBeNull();
  });

  it("answers an input card by click through the room's endpoint", async () => {
    await mount(
      payload(
        {
          v: 1,
          title: "Create the epic?",
          blocks: [
            {
              type: "actions",
              buttons: [
                { label: "Create it", posts: "Create the epic" },
                { label: "Not now", posts: "Not now" },
              ],
            },
          ],
        },
        true,
      ),
    );
    // The question once, on the panel that takes the answer (#Q5914).
    expect(screen.getAllByText(/Create the epic\?/)).toHaveLength(1);
    // No note of it either, nor a card around the note (#Q5988).
    expect(screen.queryByTestId("card-input-asked")).toBeNull();
    expect(screen.queryByTestId("bot-answer-card")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create it" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toMatchObject({
      params: {
        projectId: 7,
        roomId: "0193f000-0000-7000-8000-0000000000aa",
        messageId: "0193f000-0000-7000-8000-000000000002",
        index: 1,
      },
      body: { posts: "Create the epic" },
    });
  });

  it("draws the other blocks of a card that asks, without its question (#Q5988)", async ({
    expect,
  }) => {
    const card = AssistantCards.shown(
      {
        v: 1,
        title: "Two ways to do it",
        blocks: [
          {
            type: "stat",
            label: "Open quests",
            value: 6,
            source: { tool: "quest_list" },
          },
          {
            type: "actions",
            buttons: [{ label: "Create it", posts: "Create the epic" }],
          },
        ],
      },
      true,
    );
    await mount(payload(card!));
    expect(screen.getByTestId("bot-answer-card").textContent).toContain(
      "Open quests",
    );
    expect(screen.queryByTestId("card-input-asked")).toBeNull();
    expect(screen.queryByTestId("card-input-panel")).toBeNull();
  });

  it.for([
    {
      kind: "actions",
      input: {
        type: "actions" as const,
        buttons: [{ label: "Create it", posts: "Create the epic" }],
      },
      value: { posts: "Create the epic" },
    },
    {
      kind: "choice",
      input: {
        type: "choice" as const,
        label: "Colour",
        options: [{ label: "Blue" }, { label: "Green" }],
      },
      value: { choice: ["Blue"] },
    },
    {
      kind: "field",
      input: { type: "field" as const, name: "name", label: "Name" },
      value: { values: { name: "Ada" } },
    },
    {
      kind: "form",
      input: {
        type: "form" as const,
        fields: [{ name: "name", label: "Name", type: "text" }],
      },
      value: { values: { name: "Ada" } },
    },
  ])(
    "keeps the title and the other blocks of an answered card, never its $kind nor the answer (#Q6603)",
    async ({ input, value }, { expect }) => {
      const answer = {
        at: "2026-12-21T10:00:00.000Z",
        by: "0193f000-0000-7000-8000-0000000000bb",
        byName: "Ada Lovelace",
        value,
      } as unknown as StoredCard["answer"];
      await mount(
        payload({
          v: 1,
          title: "Two ways to do it",
          blocks: [{ type: "text", text: "Both are cheap." }, input],
          answer,
        }),
      );
      expect(screen.getByTestId("bot-answer-card").textContent).toBe(
        "Two ways to do itBoth are cheap.",
      );
      cleanup();
      await alepha?.stop();

      await mount(
        payload({ v: 1, title: "Which one?", blocks: [input], answer }),
      );
      expect(screen.queryByTestId("bot-answer-card")).toBeNull();
      expect(document.body.textContent).not.toContain("Ada");
      expect(document.body.textContent).not.toContain("Which one?");
    },
  );
});
