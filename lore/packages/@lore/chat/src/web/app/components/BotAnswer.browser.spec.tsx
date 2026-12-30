import type { AiChatConfirmCardProps } from "@alepha/ui/ai";
import { CardBlockViewRegistry, I18n } from "@lore/core/web";
import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import type { ComponentType } from "react";
import { afterEach, describe, it } from "vitest";

import type { ChatMessageResource } from "../../../schemas/index.ts";
import { BotUiRegistry } from "../services/BotUiRegistry.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import { ToolTrace } from "../services/toolTrace.ts";
import BotAnswer from "./BotAnswer.tsx";

const MENTIONER = crypto.randomUUID();

const paused: ChatMessageResource = {
  id: crypto.randomUUID(),
  roomId: crypto.randomUUID(),
  createdAt: "2026-11-19T12:00:00.000Z",
  agent: "lore",
  body: "I can file it.",
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  agentRun: {
    status: "paused",
    mentionerId: MENTIONER,
    tool: "quest_create",
    input: { title: "From chat" },
    tools: [
      { name: "quest_list", state: "done" },
      { name: "quest_create", state: "running" },
    ],
  },
};

/**
 * An agent's answer in a room (#E161, #Q3956): the trace of its tools, and
 * the card of the write it waits on, which only its mentioner can press.
 */
describe("BotAnswer", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    me: string,
    card?: ComponentType<AiChatConfirmCardProps>,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    alepha.inject(BotUiRegistry).register({
      useToolLabel: () => (name, state) =>
        name === "quest_list" && state === "done" ? "Listed quests" : undefined,
      card,
    });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <BotAnswer
          message={paused}
          me={me}
          mentioner="Ada"
          deciding={false}
          onDecide={() => {}}
          part="trace"
        />
        <BotAnswer
          message={paused}
          me={me}
          mentioner="Ada"
          deciding={false}
          onDecide={() => {}}
          part="after"
        />
      </AlephaContext.Provider>,
    );
  };

  it("names the running tool, and opens on every step", async ({ expect }) => {
    await mount(MENTIONER);

    const trace = screen.getByTestId("bot-trace");
    expect(trace.textContent).toContain("quest_create");
    expect(screen.queryByTestId("ai-chat-tool-trace-steps")).toBeNull();

    fireEvent.click(screen.getByRole("button", { expanded: false }));

    const steps = screen.getByTestId("ai-chat-tool-trace-steps").textContent;
    expect(steps).toContain("Listed quests");
    expect(steps).toContain("quest_create");
  });

  it("keeps the trace one row while the run works between two tools, saying Thinking… in it (#Q5215)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    alepha.inject(BotUiRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const between: ChatMessageResource = {
      ...paused,
      body: "",
      agentRun: {
        status: "running",
        mentionerId: MENTIONER,
        tools: [{ name: "quest_list", state: "done" }],
      },
    };
    const parts = (message: ChatMessageResource) => (
      <AlephaContext.Provider value={alepha}>
        {(["trace", "after"] as const).map((part) => (
          <BotAnswer
            key={part}
            message={message}
            me={MENTIONER}
            mentioner="Ada"
            deciding={false}
            onDecide={() => {}}
            part={part}
          />
        ))}
      </AlephaContext.Provider>
    );
    const { rerender } = render(parts(between));
    expect(screen.getAllByTestId("ai-chat-tool-trace")).toHaveLength(1);
    expect(
      screen.getByTestId("ai-chat-tool-trace-activity").textContent,
    ).toContain("Thinking…");
    expect(screen.queryByTestId("bot-thinking")).toBeNull();

    // Once the answer is written, the line is the summary alone.
    rerender(
      parts({
        ...between,
        body: "Two quests.",
        agentRun: { ...between.agentRun!, status: "done" },
      }),
    );
    expect(screen.getAllByTestId("ai-chat-tool-trace")).toHaveLength(1);
    expect(screen.queryByTestId("ai-chat-tool-trace-activity")).toBeNull();
  });

  it("lets the mentioner press the card", async ({ expect }) => {
    await mount(MENTIONER);

    const buttons = screen.getByTestId("bot-card").querySelectorAll("button");
    expect(buttons.length).toBeGreaterThan(0);
    expect([...buttons].every((button) => !button.matches(":disabled"))).toBe(
      true,
    );
  });

  it("shows anyone else the card, disabled, and who decides", async ({
    expect,
  }) => {
    await mount(crypto.randomUUID());

    const card = screen.getByTestId("bot-card");
    expect(
      [...card.querySelectorAll("button")].every((button) =>
        button.matches(":disabled"),
      ),
    ).toBe(true);
    expect(card.textContent).toContain("Waiting for Ada to decide.");
  });

  it("says what a waiting card asked, and neither it nor the answer once answered (#Q6603)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    alepha.inject(BotUiRegistry);
    alepha.inject(CardBlockViewRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const buttons = {
      type: "actions",
      buttons: [{ label: "Create it", posts: "Create the epic" }],
    };
    const text = { type: "text", text: "Two quests." };
    const answer = {
      at: "2026-12-21T10:00:00.000Z",
      by: MENTIONER,
      byName: "Ada",
      value: { posts: "Create the epic" },
    };
    const room = (cards: ChatMessageResource["cards"]) => (
      <AlephaContext.Provider value={alepha}>
        <BotAnswer
          message={{
            ...paused,
            body: "Here.",
            cards,
            agentRun: { status: "done", mentionerId: MENTIONER, tools: [] },
          }}
          me={MENTIONER}
          mentioner="Ada"
          deciding={false}
          onDecide={() => {}}
          part="after"
          renderMarkdown={(markdown) => <p>{markdown}</p>}
        />
      </AlephaContext.Provider>
    );
    const { rerender } = render(
      room([
        { v: 1, title: "Create it?", blocks: [buttons] },
        { v: 1, title: "The plan", blocks: [text, buttons] },
      ]),
    );
    expect(
      screen.getAllByTestId("card-input-asked").map((it) => it.textContent),
    ).toEqual(["Asked: Create it?", "Asked: The plan"]);

    rerender(
      room([
        { v: 1, title: "Create it?", blocks: [buttons], answer },
        { v: 1, title: "The plan", blocks: [text, buttons], answer },
      ]),
    );
    expect(screen.getByTestId("bot-cards").textContent).toBe(
      "The planTwo quests.",
    );
  });

  it("draws the registered fallback card for a write with no card of its own (#Q4631)", async ({
    expect,
  }) => {
    await mount(MENTIONER, (props) => (
      <div data-testid="fallback-card">Runs {props.pending.name}</div>
    ));

    expect(screen.getByTestId("fallback-card").textContent).toBe(
      "Runs quest_create",
    );
  });

  it("shows the thinking indicator until the first text or tool step arrives (#Q4894)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    alepha.inject(BotUiRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const base: ChatMessageResource = {
      ...paused,
      body: "",
      agentRun: { status: "running", mentionerId: MENTIONER },
    };
    const { rerender } = render(
      <AlephaContext.Provider value={alepha}>
        <BotAnswer
          message={base}
          me={MENTIONER}
          mentioner="Ada"
          deciding={false}
          onDecide={() => {}}
          part="after"
        />
      </AlephaContext.Provider>,
    );
    expect(
      screen
        .getByTestId("bot-thinking")
        .querySelector("[data-testid=lore-lens]"),
    ).toBeTruthy();

    // First tool event hides the thinking indicator.
    rerender(
      <AlephaContext.Provider value={alepha}>
        <BotAnswer
          message={{
            ...base,
            agentRun: {
              status: "running",
              mentionerId: MENTIONER,
              tools: [
                { name: "Read", state: "running", summary: "src/app.ts" },
              ],
            },
          }}
          me={MENTIONER}
          mentioner="Ada"
          deciding={false}
          onDecide={() => {}}
          part="after"
        />
      </AlephaContext.Provider>,
    );
    expect(screen.queryByTestId("bot-thinking")).toBeNull();
  });

  it("renders AssistantWriteCard titled by assistantConfirmTitle by default (#Q4896)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    alepha.inject(BotUiRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <BotAnswer
          message={{
            ...paused,
            agentRun: {
              status: "paused",
              mentionerId: MENTIONER,
              tool: "quest_delete",
              input: { project: 1, shortId: 12 },
            },
          }}
          me={MENTIONER}
          mentioner="Ada"
          deciding={false}
          onDecide={() => {}}
          part="after"
        />
      </AlephaContext.Provider>,
    );

    const card = screen.getByTestId("assistant-confirm");
    expect(card.textContent).toContain("Deletes quest 12");
  });
});
