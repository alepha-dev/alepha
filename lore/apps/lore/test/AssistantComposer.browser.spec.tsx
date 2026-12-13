import { I18n, SpeechRecognitionProvider } from "@lore/core/web";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, it } from "vitest";

import AssistantComposer, {
  type AssistantComposerProps,
} from "../src/web/assistant/AssistantComposer.tsx";

/**
 * The assistant's message box (#Q5088): Lore's chat input in the panel,
 * Enter sending, Stop while a turn runs, locked while a card waits, and
 * `/clear` starting a new conversation.
 */
describe("AssistantComposer", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (props: Partial<AssistantComposerProps> = {}) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(SpeechRecognitionProvider);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const calls: string[] = [];
    render(
      <AlephaContext.Provider value={alepha}>
        <AssistantComposer
          onSend={(message) => calls.push(`send:${message}`)}
          onStop={() => calls.push("stop")}
          onClear={() => calls.push("clear")}
          {...props}
        />
      </AlephaContext.Provider>,
    );
    const input = screen.getByTestId(
      "assistant-composer-input",
    ) as HTMLTextAreaElement;
    return { input, calls };
  };

  const type = (input: HTMLTextAreaElement, text: string) =>
    fireEvent.change(input, {
      target: { value: text, selectionStart: text.length },
    });

  it("sends on Enter, and empties", async ({ expect }) => {
    const { input, calls } = await mount();
    type(input, "What is open?");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(calls).toEqual(["send:What is open?"]);
    expect(input.value).toBe("");
  });

  it("starts a new conversation on /clear, and sends nothing", async ({
    expect,
  }) => {
    const { input, calls } = await mount();
    type(input, "/");
    expect(
      screen.getByTestId("assistant-composer-commands").textContent,
    ).toContain("/clear");
    type(input, "/clear");
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(calls).toEqual(["clear"]);
    expect(input.value).toBe("");
  });

  it("stops a running turn from its button, and offers no /clear meanwhile", async ({
    expect,
  }) => {
    const { input, calls } = await mount({ busy: true });
    fireEvent.click(screen.getByTestId("assistant-composer-stop"));
    expect(calls).toEqual(["stop"]);
    // No /clear while the turn runs: its answer would land in the new one.
    type(input, "/");
    expect(screen.queryByTestId("assistant-composer-commands")).toBeNull();
  });

  it("is locked, saying why, while a confirmation card waits", async ({
    expect,
  }) => {
    const { input } = await mount({ waiting: true });
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe("Confirm or cancel the card to go on");
  });
});
