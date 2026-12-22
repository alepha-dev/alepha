import { act, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { TooltipProvider } from "../../core/Tooltip.tsx";
import { AiChatPanel } from "../AiChatPanel.tsx";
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

  const mount = async (first: UseAiChat) => {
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

    await waitFor(() => expect(texts()[0]).toBe(`${TEXT} That is all.`));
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
