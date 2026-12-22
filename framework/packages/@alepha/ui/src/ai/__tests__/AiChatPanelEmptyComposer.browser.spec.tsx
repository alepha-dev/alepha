import { act, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { TooltipProvider } from "../../core/Tooltip.tsx";
import { AiChatPanel, type AiChatPanelProps } from "../AiChatPanel.tsx";
import type { UseAiChat } from "../useAiChat.ts";

/**
 * A new conversation's composer in the middle of the thread
 * (`emptyComposer`), and its glide to the bottom.
 */
describe("AiChatPanel with emptyComposer", () => {
  let alepha: Alepha | undefined;
  let glides: Keyframe[][];
  let reduced: boolean;
  const matchMedia = window.matchMedia;

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    glides = [];
    reduced = false;
    window.matchMedia = ((query: string) => ({
      matches: reduced && query.includes("reduced-motion"),
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as never;
    HTMLElement.prototype.animate = function (keyframes: unknown) {
      if (this.dataset.testid === "ai-chat-composer-band") {
        glides.push(keyframes as Keyframe[]);
      }
      return {} as Animation;
    };
    // jsdom lays nothing out: the band stands where its place says.
    HTMLElement.prototype.getBoundingClientRect = function () {
      return { top: this.dataset.centered ? 300 : 700 } as DOMRect;
    };
  });

  afterEach(async () => {
    window.matchMedia = matchMedia;
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    delete (HTMLElement.prototype as Partial<HTMLElement>)
      .getBoundingClientRect;
    await alepha?.stop();
    alepha = undefined;
  });

  const done = async () => ({ ok: true }) as any;
  const chatOf = (state: Partial<UseAiChat> = {}): UseAiChat => ({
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
  const sent = chatOf({
    loading: true,
    answering: true,
    items: [{ id: "m-1", role: "user", content: "hi" } as never],
  });

  const mount = async (props: Partial<AiChatPanelProps> = {}) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const ui = (chat: UseAiChat) => (
      <AlephaContext.Provider value={alepha!}>
        <TooltipProvider>
          <AiChatPanel
            chat={chat}
            onClose={() => {}}
            emptyComposer
            emptyHero={<h2>What next?</h2>}
            emptyFooter={<span>Try this</span>}
            {...props}
          />
        </TooltipProvider>
      </AlephaContext.Provider>
    );
    const view = render(ui(chatOf()));
    return {
      view,
      band: () => view.getByTestId("ai-chat-composer-band"),
      show: (chat: UseAiChat) => act(() => view.rerender(ui(chat))),
    };
  };

  it("draws the hero, the composer and the footer as one block, then glides the same composer down", async () => {
    const { view, band, show } = await mount();
    expect(band().dataset.centered).toBe("true");
    expect(band().className).not.toContain("sticky");
    const text = view.getByTestId("ai-chat-thread").textContent!;
    expect(text.indexOf("What next?")).toBeLessThan(text.indexOf("Try this"));
    const box = view.getByRole("textbox");
    box.focus();

    show(sent);
    expect(view.getByRole("textbox")).toBe(box);
    expect(document.activeElement).toBe(box);
    expect(band().dataset.centered).toBeUndefined();
    expect(band().className).toContain("sticky");
    expect(view.queryByText("Try this")).toBeNull();
    expect(glides).toEqual([
      [{ transform: "translateY(-400px)" }, { transform: "none" }],
    ]);
  });

  it("moves at once under reduced motion", async () => {
    reduced = true;
    const { band, show } = await mount();
    show(sent);
    expect(band().className).toContain("sticky");
    expect(glides).toEqual([]);
  });

  it("does not glide when a stored conversation opens instead", async () => {
    const { band, show } = await mount();
    show(chatOf({ conversationId: "c-1", loading: true }));
    expect(band().dataset.centered).toBeUndefined();
    show(chatOf({ conversationId: "c-1", items: sent.items }));
    expect(glides).toEqual([]);
  });

  it("keeps the composer at the bottom by default", async () => {
    const { view, band } = await mount({ emptyComposer: false });
    expect(band().className).toContain("sticky");
    expect(view.queryByText("Try this")).toBeNull();
  });
});
