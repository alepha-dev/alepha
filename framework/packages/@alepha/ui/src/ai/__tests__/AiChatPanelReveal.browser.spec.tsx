import { act, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { TooltipProvider } from "../../core/Tooltip.tsx";
import { AiChatPanel, type AiChatPanelProps } from "../AiChatPanel.tsx";
import type { AiChatItem, UseAiChat } from "../useAiChat.ts";

const TEXT = "The release is blocked by two quests that are still open. "
  .repeat(6)
  .trim();

/**
 * The streamed text of the thread flows in, through to the message it
 * becomes (#Q6132).
 */
describe("AiChatPanel's streamed text", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });
  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const done = async () => ({ ok: true }) as any;
  const user: AiChatItem = { id: "u", role: "user", content: "hi" };
  const running = (state: Partial<UseAiChat> = {}): UseAiChat => ({
    conversationId: "c-1",
    items: [user],
    streaming: "",
    loading: true,
    answering: true,
    send: done,
    approve: done,
    deny: done,
    open: done,
    start: done,
    stop: () => {},
    ...state,
  });

  const mount = async (
    first: UseAiChat,
    props: Partial<AiChatPanelProps> = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const drawn: Record<string, number> = {};
    const ui = (chat: UseAiChat) => (
      <AlephaContext.Provider value={alepha!}>
        <TooltipProvider>
          <AiChatPanel
            chat={chat}
            onClose={() => {}}
            {...props}
            renderContent={(text) => {
              drawn[text] = (drawn[text] ?? 0) + 1;
              return <p data-testid="text">{text}</p>;
            }}
          />
        </TooltipProvider>
      </AlephaContext.Provider>
    );
    const view = render(ui(first));
    return {
      view,
      drawn,
      texts: () => view.queryAllByTestId("text").map((it) => it.textContent),
      show: (chat: UseAiChat) => act(() => view.rerender(ui(chat))),
    };
  };

  it("flows in, and only the streamed text renders as it does", async () => {
    const past: AiChatItem = { id: "a", role: "assistant", content: "Before." };
    const { drawn, texts, show } = await mount(
      running({ items: [past, user] }),
    );
    show(running({ items: [past, user], streaming: TEXT }));
    expect(texts()[1]).not.toBe(TEXT);
    const before = drawn["Before."];

    await waitFor(() => expect(texts()[1]).toBe(TEXT), { timeout: 3000 });
    expect(Object.keys(drawn).length).toBeGreaterThan(10);
    expect(drawn["Before."]).toBe(before);
  });

  it("finishes in the message the text becomes, instead of jumping", async () => {
    const { view, texts, show } = await mount(running());
    show(running({ streaming: TEXT }));
    show(
      running({
        loading: false,
        answering: false,
        items: [
          user,
          { id: "a", role: "assistant", content: `${TEXT} That is all.` },
        ],
      }),
    );
    expect(view.queryByTestId("ai-chat-streaming")).toBeNull();
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).not.toContain("That is all.");

    await waitFor(() => expect(texts()[0]).toBe(`${TEXT} That is all.`), {
      timeout: 3000,
    });
  });

  it("flows in when a whole reply lands with the end of its turn (#Q6601)", async () => {
    const past: AiChatItem = { id: "a", role: "assistant", content: "Before." };
    const { texts, show } = await mount(running({ items: [past, user] }));
    show(
      running({
        loading: false,
        answering: false,
        items: [past, user, { id: "b", role: "assistant", content: TEXT }],
      }),
    );
    expect(texts()[0]).toBe("Before.");
    expect(texts()[1]).not.toBe(TEXT);

    await waitFor(() => expect(texts()[1]).toBe(TEXT), { timeout: 3000 });
  });

  it("flows in when a text lands with the tool call after it, and goes on once its message ends (#Q6601)", async () => {
    const { texts, show } = await mount(running());
    const piece: AiChatItem = {
      id: "m-text-0",
      role: "assistant",
      content: TEXT,
    };
    const tool: AiChatItem = {
      id: "m-tool-0",
      role: "tool",
      content: "",
      name: "read",
    };
    show(running({ items: [user, piece, tool] }));
    expect(texts()[0]).not.toBe(TEXT);
    await waitFor(() => expect(texts()[0]).not.toBe(""));

    // The answer ends on its steps: its text takes the message's id.
    const before = texts()[0]!;
    show(
      running({
        loading: false,
        answering: false,
        items: [user, { ...piece, id: "m" }, tool],
      }),
    );
    expect(texts()[0]!.length).toBeGreaterThanOrEqual(before.length);
    expect(texts()[0]).not.toBe(TEXT);
    await waitFor(() => expect(texts()[0]).toBe(TEXT), { timeout: 3000 });
  });

  it("flows in when the member's message is stored in the same update (#Q6601)", async () => {
    const { texts, show } = await mount(
      running({ conversationId: undefined, items: [{ ...user, id: "local" }] }),
    );
    show(
      running({ items: [user, { id: "a", role: "assistant", content: TEXT }] }),
    );

    expect(texts()[0]).not.toBe(TEXT);
  });

  it("shows at once a conversation opened, and what a lost connection brings back (#Q6601)", async () => {
    const reply = (id: string): AiChatItem => ({
      id,
      role: "assistant",
      content: `${id}: ${TEXT}`,
    });
    const idle = { loading: false, answering: false };
    const { texts, show } = await mount(running({ ...idle, items: [] }));
    show(running({ ...idle, items: [user, reply("a")] }));
    expect(texts()).toEqual([`a: ${TEXT}`]);

    show(
      running({ ...idle, items: [user, reply("a"), reply("b")], revision: 1 }),
    );
    expect(texts()).toEqual([`a: ${TEXT}`, `b: ${TEXT}`]);

    show(running({ ...idle, conversationId: "c-2", items: [reply("d")] }));
    expect(texts()).toEqual([`d: ${TEXT}`]);
  });

  it("shows at once a conversation opened while a new one's first message is being sent (#Q6601)", async () => {
    const { texts, show } = await mount(
      running({ conversationId: undefined, items: [] }),
    );
    show(
      running({ items: [user, { id: "a", role: "assistant", content: TEXT }] }),
    );

    expect(texts()).toEqual([TEXT]);
  });

  it("shows an edit at once (#Q6601)", async () => {
    const idle = { loading: false, answering: false };
    const reply: AiChatItem = { id: "a", role: "assistant", content: "Old." };
    const { texts, show } = await mount(
      running({ ...idle, items: [user, reply] }),
    );
    show(running({ ...idle, items: [user, { ...reply, content: TEXT }] }));

    expect(texts()).toEqual([TEXT]);
  });

  it("fades in a step's card that arrives, not one that was there (#Q6601)", async () => {
    const card = (id: string): AiChatItem => ({
      id,
      role: "tool",
      content: "",
      name: "card",
    });
    const { view, show } = await mount(running({ items: [user, card("t1")] }), {
      renderToolCard: () => <p>A card</p>,
    });
    show(running({ items: [user, card("t1"), card("t2")] }));

    expect(
      view
        .getAllByTestId("ai-chat-tool-card")
        .map((it) => it.classList.contains("alepha-fade-in")),
    ).toEqual([false, true]);
  });

  it("flows in when the conversation gets its id while it answers", async () => {
    const { texts, show } = await mount(running({ conversationId: undefined }));
    show(running({ streaming: TEXT }));

    expect(texts()[0]).not.toBe(TEXT);
  });

  it("shows at once what a conversation opened mid-answer already says", async () => {
    const { texts, show } = await mount(running());
    show(running({ conversationId: "c-2", streaming: TEXT }));

    expect(texts()).toEqual([TEXT]);
  });
});
