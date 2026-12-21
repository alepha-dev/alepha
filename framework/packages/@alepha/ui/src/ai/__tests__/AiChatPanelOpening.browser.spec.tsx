import { render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { TooltipProvider } from "../../core/Tooltip.tsx";
import { AiChatPanel } from "../AiChatPanel.tsx";
import type { UseAiChat } from "../useAiChat.ts";

/**
 * A stored conversation loading draws the shape of a thread, not the
 * Thinking… line a running turn shows.
 */
describe("AiChatPanel while a conversation opens", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;
  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const done = async () => ({ ok: true }) as any;
  const chatOf = (state: Partial<UseAiChat>): UseAiChat => ({
    items: [],
    streaming: "",
    loading: false,
    answering: false,
    send: done,
    approve: done,
    deny: done,
    open: done,
    start: done,
    stop: () => {},
    ...state,
  });

  const mount = async (chat: UseAiChat) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <AiChatPanel chat={chat} onClose={() => {}} />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
  };

  it("shows a skeleton thread, and no Thinking…, while a stored conversation loads", async () => {
    const view = await mount(
      chatOf({ conversationId: "c-1", loading: true, answering: false }),
    );

    expect(view.getByTestId("ai-chat-skeleton")).toBeTruthy();
    expect(view.queryByTestId("ai-chat-thinking")).toBeNull();
  });

  it("shows Thinking… and no skeleton while a turn runs", async () => {
    const view = await mount(chatOf({ loading: true, answering: true }));

    expect(view.queryByTestId("ai-chat-skeleton")).toBeNull();
    expect(view.getByTestId("ai-chat-thinking")).toBeTruthy();
  });

  it("drops the skeleton once the transcript arrives", async () => {
    const view = await mount(
      chatOf({
        conversationId: "c-1",
        items: [{ id: "m-1", role: "user", content: "hello" } as any],
      }),
    );

    expect(view.queryByTestId("ai-chat-skeleton")).toBeNull();
    expect(view.getByText("hello")).toBeTruthy();
  });
});
