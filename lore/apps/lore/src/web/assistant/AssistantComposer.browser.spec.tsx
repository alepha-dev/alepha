// @vitest-environment jsdom
import { TooltipProvider } from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import AssistantComposer, {
  type AssistantComposerProps,
} from "./AssistantComposer.tsx";

const SESSION_READ: AssistantSessionResource = {
  machineSlug: "mac-studio",
  runner: "claude",
  accountName: "claude-team",
  model: "claude-sonnet-4-6",
  defaultModel: "claude-sonnet-4-6",
  availableModels: [
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    { id: "claude-opus-4-6", label: "Claude Opus 4.6" },
  ],
  skills: [
    { name: "triage", description: "Triage incoming quests", args: [] },
    { name: "release-notes", description: "Draft release notes", args: [] },
  ],
  source: "read",
  defaultSource: "read",
  turns: 2,
  activeStatus: "idle",
  warm: true,
};

const renderComposer = (props: Partial<AssistantComposerProps> = {}) => {
  const alepha = Alepha.create();
  const sent: string[] = [];
  const cleared: number[] = [];
  const stopped: number[] = [];
  const models: Array<string | null> = [];
  const sources: Array<"none" | "write" | null> = [];
  const baseProps: AssistantComposerProps = {
    busy: false,
    waiting: false,
    onSend: (msg) => sent.push(msg),
    onStop: () => stopped.push(1),
    onClear: () => cleared.push(1),
    onSelectModel: (m) => models.push(m),
    onSelectSource: (s) => sources.push(s),
    session: SESSION_READ,
    conversationId: "room-1",
    ...props,
  };
  const utils = render(
    <AlephaContext.Provider value={alepha}>
      <TooltipProvider>
        <AssistantComposer {...baseProps} />
      </TooltipProvider>
    </AlephaContext.Provider>,
  );
  return {
    ...utils,
    alepha,
    sent,
    cleared,
    stopped,
    models,
    sources,
    baseProps,
  };
};

describe("AssistantComposer (#Q5422)", () => {
  it("lists /clear and project chat skills, inserting /<name> for skills and hiding /clear while busy", () => {
    const { rerender, alepha, cleared, baseProps } = renderComposer();
    const input = screen.getByTestId(
      "assistant-composer-input",
    ) as HTMLTextAreaElement;

    fireEvent.change(input, { target: { value: "/" } });
    const list = screen.getByTestId("assistant-composer-commands");
    expect(list.textContent).toContain("/clear");
    expect(list.textContent).toContain("/triage");
    expect(list.textContent).toContain("/release-notes");

    // Pick a skill: inserts `/triage ` without clearing or calling onClear.
    fireEvent.mouseDown(list.querySelector('[data-command="triage"]')!);
    expect(input.value).toBe("/triage ");
    expect(cleared).toHaveLength(0);

    // Pick /clear: runs onClear and empties input.
    fireEvent.change(input, { target: { value: "/cl" } });
    fireEvent.mouseDown(
      screen
        .getByTestId("assistant-composer-commands")
        .querySelector('[data-command="clear"]')!,
    );
    expect(input.value).toBe("");
    expect(cleared).toHaveLength(1);

    // While busy: /clear is hidden, skills remain available for queued follow-ups.
    rerender(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <AssistantComposer {...baseProps} busy={true} />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    fireEvent.change(input, { target: { value: "/" } });
    const busyList = screen.getByTestId("assistant-composer-commands");
    expect(busyList.textContent).not.toContain("/clear");
    expect(busyList.textContent).toContain("/triage");
  });

  it("opens # reference picker, inserts #E223 and highlights it inline", async () => {
    const queries: string[] = [];
    renderComposer({
      onSearchReferences: async (query) => {
        queries.push(query);
        return [
          { ref: "E223", kind: "epic", title: "Lore Bot Harness" },
          { ref: "Q5422", kind: "quest", title: "Harness composer" },
        ];
      },
    });
    const input = screen.getByTestId(
      "assistant-composer-input",
    ) as HTMLTextAreaElement;

    fireEvent.change(input, {
      target: { value: "Check #223", selectionStart: 10 },
    });

    await waitFor(() => {
      expect(screen.getByTestId("assistant-composer-references")).toBeTruthy();
    });
    expect(queries).toContain("223");

    const refList = screen.getByTestId("assistant-composer-references");
    fireEvent.mouseDown(refList.querySelector('[data-ref="E223"]')!);
    expect(input.value).toBe("Check #E223 ");

    const marks = screen.getAllByTestId("chat-composer-reference");
    expect(marks.map((m) => m.textContent)).toEqual(["#E223"]);
  });

  it("toggles ./src read <-> none when base is read, locks when base is none, and disables pills while busy or paused", () => {
    const { rerender, alepha, sources, baseProps } = renderComposer();

    const sourcePill = screen.getByTestId("assistant-pill-source");
    expect(sourcePill.textContent).toContain("./src: read");
    expect((sourcePill as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(sourcePill);
    expect(sources).toEqual(["none"]);

    // Base source = none: read-only, cannot widen.
    rerender(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <AssistantComposer
            {...baseProps}
            session={{
              ...SESSION_READ,
              defaultSource: "none",
              source: "none",
            }}
          />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    expect(
      (screen.getByTestId("assistant-pill-source") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByTestId("assistant-pill-source").textContent).toContain(
      "./src: none",
    );

    // Busy: both model and source pills are disabled.
    rerender(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <AssistantComposer {...baseProps} busy={true} />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    expect(
      (screen.getByTestId("assistant-pill-model") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId("assistant-pill-source") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("offers read-write before the first message, disabled with the reason without the rights, and locks it after (#Q6477)", async () => {
    const { unmount, sources } = renderComposer({
      conversationId: undefined,
      canWrite: true,
    });
    fireEvent.click(screen.getByTestId("assistant-pill-source"));
    const write = await screen.findByTestId("assistant-pill-source-write");
    expect(screen.getByTestId("assistant-pill-source-read")).toBeTruthy();
    expect(screen.getByTestId("assistant-pill-source-none")).toBeTruthy();
    expect(write.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(write);
    expect(sources).toEqual(["write"]);
    unmount();

    const denied = renderComposer({ conversationId: undefined });
    fireEvent.click(screen.getByTestId("assistant-pill-source"));
    const off = await screen.findByTestId("assistant-pill-source-write");
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect(off.textContent).toContain("assistant.source.write.denied");
    fireEvent.click(off);
    expect(denied.sources).toEqual([]);
    denied.unmount();

    const kept = renderComposer({
      canWrite: true,
      session: { ...SESSION_READ, source: "write", sourceOverride: "write" },
    });
    const pill = screen.getByTestId(
      "assistant-pill-source",
    ) as HTMLButtonElement;
    expect(pill.textContent).toContain("./src: read-write");
    expect(pill.disabled).toBe(true);
    kept.unmount();

    // A bot that reads no code has nothing to pick.
    renderComposer({
      conversationId: undefined,
      canWrite: true,
      session: { ...SESSION_READ, source: "none", defaultSource: "none" },
    });
    expect(
      (screen.getByTestId("assistant-pill-source") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("says what a session that writes has not pushed, and nothing while a turn runs (#Q6492)", () => {
    const session: AssistantSessionResource = {
      ...SESSION_READ,
      source: "write",
      sourceOverride: "write",
      kept: [
        {
          state: "kept",
          here: true,
          machine: "builder",
          commits: 2,
          changes: 1,
          deletesAt: "2026-12-30T10:00:00.000Z",
        },
        { state: "forever", here: false, machine: "old-host", commits: 1 },
        { state: "deleted", here: true, deletesAt: "2026-12-01T10:00:00.000Z" },
      ],
    };
    const { rerender, alepha, baseProps } = renderComposer({ session });
    const rows = screen.getAllByTestId("assistant-kept-work");
    expect(rows.map((it) => it.getAttribute("data-state"))).toEqual([
      "kept",
      "forever",
      "deleted",
    ]);
    expect(rows[0]!.textContent).toContain("assistant.kept.commits.many");
    expect(rows[0]!.textContent).toContain("assistant.kept.changes.one");
    expect(rows[0]!.textContent).toContain("assistant.kept.until");
    expect(rows[0]!.textContent).not.toContain("assistant.kept.elsewhere");
    expect(rows[0]!.textContent).toContain("assistant.kept.push");
    expect(rows[1]!.textContent).toContain("assistant.kept.elsewhere");
    // The session no longer works there.
    expect(rows[1]!.textContent).not.toContain("assistant.kept.push");
    expect(rows[2]!.textContent).toContain("assistant.kept.deleted");
    rerender(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <AssistantComposer {...baseProps} session={session} busy={true} />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    expect(screen.queryByTestId("assistant-kept-work")).toBeNull();
  });

  it("queues one follow-up while busy, supports Edit/Cancel, auto-sends on natural finish, holds on paused, and skips after Stop", () => {
    const alepha = Alepha.create();
    const sent: string[] = [];
    const stopped: number[] = [];

    const Harness = () => {
      const [busy, setBusy] = useState(true);
      const [waiting, setWaiting] = useState(false);
      return (
        <AlephaContext.Provider value={alepha}>
          <TooltipProvider>
            <button
              type="button"
              data-testid="finish-turn"
              onClick={() => setBusy(false)}
            />
            <button
              type="button"
              data-testid="start-turn"
              onClick={() => setBusy(true)}
            />
            <button
              type="button"
              data-testid="pause-turn"
              onClick={() => {
                setWaiting(true);
                setBusy(false);
              }}
            />
            <AssistantComposer
              busy={busy}
              waiting={waiting}
              onSend={(msg) => sent.push(msg)}
              onStop={() => {
                stopped.push(1);
                setBusy(false);
              }}
              onClear={() => {}}
              session={SESSION_READ}
              conversationId="room-1"
            />
          </TooltipProvider>
        </AlephaContext.Provider>
      );
    };

    render(<Harness />);
    const input = screen.getByTestId(
      "assistant-composer-input",
    ) as HTMLTextAreaElement;

    // Queue via Enter while busy.
    fireEvent.change(input, { target: { value: "Follow-up question" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("");
    expect(screen.getByTestId("assistant-queued-strip").textContent).toContain(
      "Follow-up question",
    );

    // Edit puts it back in the textarea.
    fireEvent.click(screen.getByTestId("assistant-queued-edit"));
    expect(input.value).toBe("Follow-up question");
    expect(screen.queryByTestId("assistant-queued-strip")).toBeNull();

    // Queue again and finish turn naturally -> auto-sends.
    fireEvent.click(screen.getByTestId("assistant-composer-queue"));
    expect(screen.getByTestId("assistant-queued-strip")).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByTestId("finish-turn"));
    });
    expect(sent).toEqual(["Follow-up question"]);
    expect(screen.queryByTestId("assistant-queued-strip")).toBeNull();

    // Start a new turn, queue another message, then click Stop -> MUST NOT auto-send.
    act(() => {
      fireEvent.click(screen.getByTestId("start-turn"));
    });
    fireEvent.change(input, { target: { value: "Do not auto-send" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("assistant-queued-strip")).toBeTruthy();

    act(() => {
      fireEvent.click(screen.getByTestId("assistant-composer-stop"));
    });
    expect(stopped).toHaveLength(1);
    expect(sent).toEqual(["Follow-up question"]);
    // Still held in strip so user can edit or cancel.
    expect(screen.getByTestId("assistant-queued-strip")).toBeTruthy();
    fireEvent.click(screen.getByTestId("assistant-queued-cancel"));
    expect(screen.queryByTestId("assistant-queued-strip")).toBeNull();

    // Start a new turn, queue a message, then pause on confirmation -> MUST NOT auto-send.
    act(() => {
      fireEvent.click(screen.getByTestId("start-turn"));
    });
    fireEvent.change(input, { target: { value: "Hold while paused" } });
    fireEvent.keyDown(input, { key: "Enter" });
    act(() => {
      fireEvent.click(screen.getByTestId("pause-turn"));
    });
    expect(sent).toEqual(["Follow-up question"]);
    expect(screen.getByTestId("assistant-queued-strip")).toBeTruthy();
  });

  it("keeps a queued message while the bot cannot answer, and sends it once it can", ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const sent: string[] = [];
    const tree = (busy: boolean, reason?: string) => (
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <AssistantComposer
            busy={busy}
            waiting={false}
            onSend={(message) => sent.push(message)}
            onStop={() => {}}
            onClear={() => {}}
            session={SESSION_READ}
            conversationId="room-1"
            {...(reason
              ? { unavailable: { code: "host_offline", reason } }
              : {})}
          />
        </TooltipProvider>
      </AlephaContext.Provider>
    );
    const view = render(tree(true));
    const input = screen.getByTestId("assistant-composer-input");
    fireEvent.change(input, { target: { value: "And then?" } });
    fireEvent.keyDown(input, { key: "Enter" });

    view.rerender(tree(false, "The machine is offline."));
    expect(sent).toEqual([]);
    expect(screen.getByTestId("assistant-queued-strip")).toBeTruthy();

    view.rerender(tree(false));
    expect(sent).toEqual(["And then?"]);
    expect(screen.queryByTestId("assistant-queued-strip")).toBeNull();
  });

  it("drops a message queued in a chat with no id yet when another new session starts", ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const tree = (draftSeq: number) => (
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <AssistantComposer
            busy
            waiting={false}
            onSend={() => {}}
            onStop={() => {}}
            onClear={() => {}}
            session={SESSION_READ}
            conversationId={undefined}
            draftSeq={draftSeq}
          />
        </TooltipProvider>
      </AlephaContext.Provider>
    );
    const view = render(tree(0));
    const input = screen.getByTestId("assistant-composer-input");
    fireEvent.change(input, { target: { value: "For the first chat" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("assistant-queued-strip")).toBeTruthy();
    view.rerender(tree(1));
    expect(screen.queryByTestId("assistant-queued-strip")).toBeNull();
  });

  it("warns when steering interrupts the running tool call, and says nothing when the message waits for it (#Q5884)", () => {
    const running = (runner: string): AssistantSessionResource => ({
      ...SESSION_READ,
      runner,
      hostJob: {
        id: "11111111-1111-4111-8111-111111111111",
        status: "running",
        queuedAt: "2026-12-21T10:00:00.000Z",
        pokeable: true,
        canSteer: true,
      },
    });

    const interrupting = renderComposer({
      busy: true,
      session: running("copilot"),
    });
    expect(screen.getByTestId("assistant-steer-notice").dataset.semantics).toBe(
      "interrupts",
    );
    interrupting.unmount();

    renderComposer({ busy: true, session: running("claude") });
    expect(screen.getByTestId("assistant-composer-input")).toBeTruthy();
    expect(screen.queryByTestId("assistant-steer-notice")).toBeNull();
  });
});
