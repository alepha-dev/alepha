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
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";

import AssistantComposer, {
  type AssistantComposerProps,
} from "../src/web/assistant/AssistantComposer.tsx";

/**
 * No server behind the composer: its pending-wake banner (#Q5803) reads no
 * wake.
 */
class ComposerLinks extends LinkProvider {
  override client(): any {
    return new Proxy(
      {},
      { get: () => Object.assign(async () => ({ items: [] }), {}) },
    );
  }
}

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
      .with({ provide: LinkProvider, use: ComposerLinks })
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

  it("steers a running pokeable Job session live without queueing, and shows ACP interrupt warning for copilot (#Q5598)", async ({
    expect,
  }) => {
    const sent: Array<{ message: string; files: string[] }> = [];
    const baseSession = {
      agent: "runner" as const,
      model: "claude-sonnet-4-5",
      availableModels: [],
      source: "write" as const,
      defaultSource: "write" as const,
      sourceOverride: null,
      modelOverride: null,
      skills: [],
      warm: true,
      activeStatus: "running" as const,
      jobId: "00000000-0000-4000-8000-0000000000a1",
      hostJob: {
        id: "00000000-0000-4000-8000-0000000000a1",
        status: "running" as const,
        queuedAt: "2026-12-18T10:00:00.000Z",
        pokeable: true,
        canSteer: true,
        steerPermission: "prompt:run",
      },
    };

    const { input } = await mount({
      busy: true,
      agentId: "runner",
      session: { ...baseSession, runner: "claude" },
      onSendWithFiles: (message, files) =>
        sent.push({ message, files: files.map((it) => it.name) }),
    });

    expect(screen.queryByTestId("assistant-composer-queue")).toBeNull();
    expect(screen.getByTestId("assistant-composer-send")).toBeTruthy();
    expect(screen.getByTestId("assistant-composer-stop")).toBeTruthy();
    // The message waits for the tool call: nothing to warn about (#Q5884).
    expect(screen.queryByTestId("assistant-steer-notice")).toBeNull();

    type(input, "Skip the slow migration step");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual([
      { message: "Skip the slow migration step", files: [] },
    ]);
    expect(screen.queryByTestId("assistant-queued-strip")).toBeNull();

    // Copilot (ACP) shows the interrupt warning.
    await alepha?.stop();
    alepha = undefined;
    document.body.innerHTML = "";
    await mount({
      busy: true,
      agentId: "runner",
      session: { ...baseSession, runner: "copilot" },
    });
    const acpNotice = screen.getByTestId("assistant-steer-notice");
    expect(acpNotice.getAttribute("data-semantics")).toBe("interrupts");
    expect(acpNotice.textContent).toMatch(/interrupts/i);
  });

  it("renders read-only notice on Job sessions without steer permission and enables reply-to-resume when ended (#Q5598)", async ({
    expect,
  }) => {
    const { input } = await mount({
      busy: false,
      agentId: "runner",
      onUpload: async () => undefined,
      session: {
        agent: "runner",
        runner: "claude",
        model: "claude-sonnet-4-5",
        availableModels: [],
        source: "none",
        defaultSource: "none",
        sourceOverride: null,
        modelOverride: null,
        skills: [],
        warm: false,
        activeStatus: "idle",
        hostJob: {
          id: "00000000-0000-4000-8000-0000000000a2",
          status: "succeeded",
          queuedAt: "2026-12-18T10:00:00.000Z",
          canSteer: false,
          steerPermission: "quest:update",
        },
      },
    });
    expect(input.disabled).toBe(true);
    expect(screen.queryByTestId("assistant-composer-more")).toBeNull();
    const permissionNotice = screen.getByTestId("assistant-readonly-notice");
    expect(permissionNotice.textContent).toContain("quest:update");
    expect(input.placeholder).toBe("");

    const reset = async () => {
      await alepha?.stop();
      alepha = undefined;
      document.body.innerHTML = "";
    };

    // Queued Job session: shows the queued notice once in the strip, not repeated in placeholder (#Q5666).
    await reset();
    const queuedView = await mount({
      busy: true,
      agentId: "runner",
      session: {
        agent: "runner",
        runner: "claude",
        model: "claude-sonnet-4-5",
        availableModels: [],
        source: "write",
        defaultSource: "write",
        sourceOverride: null,
        modelOverride: null,
        skills: [],
        warm: false,
        activeStatus: "running",
        hostJob: {
          id: "00000000-0000-4000-8000-0000000000a4",
          status: "queued",
          queuedAt: "2026-12-18T10:00:00.000Z",
          canSteer: true,
          steerPermission: "prompt:run",
        },
      },
    });
    expect(queuedView.input.disabled).toBe(true);
    expect(
      screen.getByTestId("assistant-readonly-notice").textContent,
    ).toContain("Waiting for the job to start");
    expect(queuedView.input.placeholder).toBe("");

    // Running non-pokeable Job session: shows the notice once in the strip, not repeated in placeholder (#Q5666).
    await reset();
    const nonPokeableView = await mount({
      busy: true,
      agentId: "runner",
      session: {
        agent: "runner",
        runner: "claude",
        model: "claude-sonnet-4-5",
        availableModels: [],
        source: "write",
        defaultSource: "write",
        sourceOverride: null,
        modelOverride: null,
        skills: [],
        warm: true,
        activeStatus: "running",
        hostJob: {
          id: "00000000-0000-4000-8000-0000000000a5",
          status: "running",
          queuedAt: "2026-12-18T10:00:00.000Z",
          pokeable: false,
          canSteer: true,
          steerPermission: "prompt:run",
        },
      },
    });
    expect(nonPokeableView.input.disabled).toBe(true);
    expect(
      screen.getByTestId("assistant-readonly-notice").textContent,
    ).toContain("does not accept mid-run messages");
    expect(nonPokeableView.input.placeholder).toBe("");

    // Ended Job session with `canSteer: true` accepts a reply to resume.
    await reset();
    const resumed: string[] = [];
    const second = await mount({
      busy: false,
      agentId: "runner",
      onSendWithFiles: (msg) => resumed.push(msg),
      session: {
        agent: "runner",
        runner: "claude",
        model: "claude-sonnet-4-5",
        availableModels: [],
        source: "none",
        defaultSource: "none",
        sourceOverride: null,
        modelOverride: null,
        skills: [],
        warm: false,
        activeStatus: "idle",
        hostJob: {
          id: "00000000-0000-4000-8000-0000000000a3",
          status: "succeeded",
          queuedAt: "2026-12-18T10:00:00.000Z",
          canSteer: true,
          steerPermission: "prompt:run",
        },
      },
    });
    expect(second.input.disabled).toBe(false);
    expect(second.input.placeholder).toMatch(/resume/i);
    type(second.input, "Also add a regression test");
    fireEvent.keyDown(second.input, { key: "Enter" });
    expect(resumed).toEqual(["Also add a regression test"]);
  });
});
