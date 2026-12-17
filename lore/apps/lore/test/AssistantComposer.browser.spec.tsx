import { ChatI18n } from "@lore/chat/web";
import { I18n, SpeechRecognitionProvider } from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import { PlanI18n } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import {
  act,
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
import { afterEach, describe, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";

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
    alepha.inject(AppI18n);
    alepha.inject(PlanI18n);
    alepha.inject(RememberI18n);
    alepha.inject(ShipI18n);
    alepha.inject(PlanRequirementsI18n);
    alepha.inject(ChatI18n);
    alepha.inject(PromptsI18n);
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

  it("attaches an image with +, shows it pending, holds Send while it uploads, and sends it with the message (#Q5160)", async ({
    expect,
  }) => {
    let finish!: () => void;
    const uploaded = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const sent: Array<{ message: string; files: string[] }> = [];
    const { input } = await mount({
      onUpload: async (file) => {
        await uploaded;
        return {
          id: "00000000-0000-4000-8000-000000000f01",
          name: file.name,
          mimeType: file.type,
          size: file.size,
          url: "/api/files/00000000-0000-4000-8000-000000000f01",
        };
      },
      onSendWithFiles: (message, files) =>
        sent.push({ message, files: files.map((it) => it.name) }),
    });
    expect(screen.getByTestId("assistant-composer-more")).toBeTruthy();

    const picker = screen.getByTestId(
      "assistant-file-input",
    ) as HTMLInputElement;
    const image = new File([new Uint8Array([137, 80, 78, 71])], "bug.png", {
      type: "image/png",
    });
    fireEvent.change(picker, { target: { files: [image] } });

    // Uploading: the tile waits, and Enter sends nothing yet.
    await waitFor(() =>
      expect(screen.getByTestId("assistant-pending-files")).toBeTruthy(),
    );
    type(input, "What is wrong here?");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual([]);

    await act(async () => {
      finish();
      await uploaded;
    });
    await waitFor(() =>
      expect(
        screen
          .getByTestId("assistant-pending-files")
          .querySelector('[title="bug.png"]'),
      ).not.toBeNull(),
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual([
      { message: "What is wrong here?", files: ["bug.png"] },
    ]);
    expect(input.value).toBe("");
    expect(screen.queryByTestId("assistant-pending-files")).toBeNull();
  });

  it("sends an image alone, with no text (#Q5160)", async ({ expect }) => {
    const sent: string[][] = [];
    const { input } = await mount({
      onUpload: async (file) => ({
        id: "00000000-0000-4000-8000-000000000f02",
        name: file.name,
        mimeType: file.type,
        size: file.size,
        url: "/api/files/00000000-0000-4000-8000-000000000f02",
      }),
      onSendWithFiles: (_message, files) =>
        sent.push(files.map((it) => it.name)),
    });
    fireEvent.change(screen.getByTestId("assistant-file-input"), {
      target: {
        files: [new File(["x"], "shot.png", { type: "image/png" })],
      },
    });
    await waitFor(() =>
      expect(
        screen
          .getByTestId("assistant-pending-files")
          .querySelector('[title="shot.png"]'),
      ).not.toBeNull(),
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual([["shot.png"]]);
  });

  it("offers no + when it cannot upload", async ({ expect }) => {
    await mount();
    expect(screen.queryByTestId("assistant-composer-more")).toBeNull();
  });
});
