import { render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { TooltipProvider } from "../../core/Tooltip.tsx";
import { AiChatPanel, type AiChatPanelProps } from "../AiChatPanel.tsx";
import type { UseAiChat } from "../useAiChat.ts";

/**
 * A control in place of the header's icon and title (`titleControl`).
 */
describe("AiChatPanel with titleControl", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (props: Partial<AiChatPanelProps>) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const done = async () => ({ ok: true }) as any;
    const chat: UseAiChat = {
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
    };
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <AiChatPanel
            chat={chat}
            onClose={() => {}}
            title="Mimi"
            icon={<span data-testid="icon" />}
            {...props}
          />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    return { view, header: view.getByTestId("ai-chat-header") };
  };

  it("draws the icon and the title without it", async ({ expect }) => {
    const { view, header } = await mount({});
    expect(view.getByTestId("icon")).toBeTruthy();
    expect(header.querySelector("h2")?.className).toContain("truncate");
    expect(
      header.querySelector('[data-slot="ai-chat-title-control"]'),
    ).toBeNull();
  });

  it("draws the control in their place and keeps the title for assistive tech", async ({
    expect,
  }) => {
    const { view, header } = await mount({
      titleControl: <button type="button">Pick</button>,
      subtitle: "A model",
    });
    expect(view.queryByTestId("icon")).toBeNull();
    const heading = view.getByRole("heading", { name: "Mimi" });
    expect(heading.className).toBe("sr-only");
    const control = view.getByRole("button", { name: "Pick" });
    expect(header.firstElementChild?.contains(control)).toBe(true);
    expect(view.getByTestId("ai-chat-subtitle").textContent).toBe("A model");
  });

  it("hands the hidden title to a shell that names itself with it", async ({
    expect,
  }) => {
    const { view } = await mount({
      titleControl: <button type="button">Pick</button>,
      renderTitle: (title, className) => (
        <strong className={className}>{title}</strong>
      ),
    });
    expect(view.getByText("Mimi").tagName).toBe("STRONG");
    expect(view.getByText("Mimi").className).toBe("sr-only");
  });
});
