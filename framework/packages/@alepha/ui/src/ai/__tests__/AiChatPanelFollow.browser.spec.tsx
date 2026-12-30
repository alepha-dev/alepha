import { act, fireEvent, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { TooltipProvider } from "../../core/Tooltip.tsx";
import { AiChatPanel } from "../AiChatPanel.tsx";
import type { AiChatItem, UseAiChat } from "../useAiChat.ts";

const VIEW = 200;

/**
 * A `ResizeObserver` the spec fires by hand.
 */
class SteppedResizeObserver {
  public static readonly all = new Set<SteppedResizeObserver>();
  protected readonly nodes = new Set<Element>();
  protected readonly callback: () => void;

  constructor(callback: () => void) {
    this.callback = callback;
    SteppedResizeObserver.all.add(this);
  }

  public observe(node: Element): void {
    this.nodes.add(node);
  }

  public unobserve(node: Element): void {
    this.nodes.delete(node);
  }

  public disconnect(): void {
    SteppedResizeObserver.all.delete(this);
  }

  public static resized(node: Element): void {
    for (const it of SteppedResizeObserver.all) {
      if (it.nodes.has(node)) it.callback();
    }
  }
}

/**
 * The thread stays at its end while the reader is there, whatever makes it
 * grow, and comes back to it with what the member says (#Q6598). jsdom lays
 * nothing out: the thread gets a geometry the spec moves.
 */
describe("AiChatPanel's thread", () => {
  let alepha: Alepha | undefined;
  const resizeObserver = globalThis.ResizeObserver;

  beforeAll(() => {
    setupJsdomMocks();
  });
  beforeEach(() => {
    globalThis.ResizeObserver = SteppedResizeObserver as any;
  });
  afterEach(async () => {
    globalThis.ResizeObserver = resizeObserver;
    await alepha?.stop();
    alepha = undefined;
  });

  const done = async () => ({ ok: true }) as any;
  const user = (id: string): AiChatItem => ({ id, role: "user", content: id });
  const bot = (id: string): AiChatItem => ({
    id,
    role: "assistant",
    content: `${id}.`,
  });
  const chat = (items: AiChatItem[]): UseAiChat => ({
    conversationId: "c-1",
    items,
    streaming: "",
    loading: false,
    answering: false,
    send: done,
    approve: done,
    deny: done,
    open: done,
    start: done,
    stop: () => {},
  });

  const mount = async (first: AiChatItem[], after?: ReactNode) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const ui = (items: AiChatItem[]) => (
      <AlephaContext.Provider value={alepha!}>
        <TooltipProvider>
          <AiChatPanel
            chat={chat(items)}
            onClose={() => {}}
            renderAfterItems={after}
          />
        </TooltipProvider>
      </AlephaContext.Provider>
    );
    const view = render(ui(first));
    const thread = view.getByTestId("ai-chat-thread");
    let height = 1000;
    let top = height - VIEW;
    Object.defineProperty(thread, "scrollHeight", { get: () => height });
    Object.defineProperty(thread, "clientHeight", { get: () => VIEW });
    // As a browser does it: never past the end.
    Object.defineProperty(thread, "scrollTop", {
      get: () => top,
      set: (value: number) => {
        top = Math.min(value, height - VIEW);
      },
    });
    fireEvent.scroll(thread);
    return {
      view,
      thread,
      left: () => height - top - VIEW,
      grow: (by: number) => {
        height += by;
      },
      scrollTo: (value: number) => {
        thread.scrollTop = value;
        fireEvent.scroll(thread);
      },
      resized: (testId: string) =>
        act(() => SteppedResizeObserver.resized(view.getByTestId(testId))),
      show: (items: AiChatItem[]) => act(() => view.rerender(ui(items))),
      jump: () => view.queryByTestId("ai-chat-jump-latest"),
    };
  };

  it("lands at the end when a message of the member's appears by another way than the composer", async () => {
    const it = await mount([user("a"), bot("b")]);
    it.scrollTo(100);
    expect(it.jump()).not.toBeNull();

    // A card's answer comes back on the feed.
    it.grow(80);
    it.show([user("a"), bot("b"), user("c")]);

    expect(it.left()).toBe(0);
    expect(it.jump()).toBeNull();
  });

  it("leaves a reader who scrolled up where they are when somebody else writes", async () => {
    const it = await mount([user("a"), bot("b")]);
    it.scrollTo(100);
    it.grow(80);
    it.show([user("a"), bot("b"), { ...user("c"), byOther: true }]);

    expect(it.thread.scrollTop).toBe(100);
    expect(it.jump()).not.toBeNull();
  });

  it("does not come back down when the stored message replaces the optimistic one", async () => {
    const it = await mount([user("a"), bot("b")]);
    it.show([user("a"), bot("b"), user("optimistic")]);
    it.scrollTo(100);

    it.show([user("a"), bot("b"), user("stored")]);
    it.show([user("a"), bot("b"), user("stored"), bot("d")]);

    expect(it.thread.scrollTop).toBe(100);
    expect(it.jump()).not.toBeNull();
  });

  it("stays at the end when what is there grows, or the composer does", async () => {
    const it = await mount([user("a"), bot("b")]);

    it.grow(120);
    it.resized("ai-chat-thread-inner");
    expect(it.left()).toBe(0);

    it.grow(60);
    it.resized("ai-chat-composer-band");
    expect(it.left()).toBe(0);
  });

  it("leaves a reader who scrolled up where they are when it grows", async () => {
    const it = await mount([user("a"), bot("b")]);
    it.scrollTo(300);

    it.grow(120);
    it.resized("ai-chat-thread-inner");

    expect(it.thread.scrollTop).toBe(300);
  });

  it("does not take a late scroll event for the reader leaving the end", async () => {
    const it = await mount([user("a"), bot("b")]);

    // The event of the last automatic scroll lands once more was added.
    it.grow(150);
    fireEvent.scroll(it.thread);
    expect(it.jump()).toBeNull();

    it.resized("ai-chat-thread-inner");
    expect(it.left()).toBe(0);
  });

  it("keeps a fold the reader opens where they clicked it", async () => {
    const it = await mount(
      [user("a"), bot("b")],
      <button type="button" aria-expanded="false">
        Steps
      </button>,
    );
    const before = it.thread.scrollTop;

    fireEvent.click(it.view.getByText("Steps"));
    it.grow(400);
    it.resized("ai-chat-thread-inner");

    expect(it.thread.scrollTop).toBe(before);
    expect(it.jump()).not.toBeNull();
  });
});
