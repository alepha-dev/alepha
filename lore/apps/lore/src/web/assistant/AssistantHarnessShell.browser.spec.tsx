import { TooltipProvider } from "@alepha/ui";
import { AiChatPanel, type UseAiChat } from "@alepha/ui/ai";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import AgentsWorkspace from "./AgentsWorkspace.tsx";
import AssistantAgentPicker from "./AssistantAgentPicker.tsx";
import AssistantMessageActions from "./AssistantMessageActions.tsx";

const wrap = (ui: React.ReactNode) => {
  const alepha = Alepha.create().with(AlephaReactI18n);
  return render(
    <AlephaContext.Provider value={alepha}>
      <TooltipProvider delay={0}>{ui}</TooltipProvider>
    </AlephaContext.Provider>,
  );
};

describe("Agents workspace layout (#Q5420, #Q5579)", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders Copy (raw markdown) and gates View job on jobUrl with no Fork action", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const { rerender } = wrap(
      <AssistantMessageActions
        content="**Hello** world"
        jobUrl="/alepha/jobs/job-42"
      />,
    );

    expect(screen.queryByText(/fork/i)).toBeNull();
    const viewJob = screen.getByTestId("assistant-action-view-job");
    expect(viewJob.getAttribute("href")).toBe("/alepha/jobs/job-42");

    fireEvent.click(screen.getByTestId("assistant-action-copy"));
    expect(writeText).toHaveBeenCalledWith("**Hello** world");

    const alepha = Alepha.create().with(AlephaReactI18n);
    rerender(
      <AlephaContext.Provider value={alepha}>
        <AssistantMessageActions content="No machine:read" />
      </AlephaContext.Provider>,
    );
    expect(screen.queryByTestId("assistant-action-view-job")).toBeNull();
  });

  it("draws Copy and View job as icon-only buttons named by a tooltip, then the reply's age (#Q5756)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const alepha = Alepha.create().with(AlephaReactI18n);
    alepha.inject(AppI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const twoMinutesAgo = new Date(
      new Date().getTime() - 2 * 60 * 1000,
    ).toISOString();

    render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider delay={0}>
          <AssistantMessageActions
            content="Done."
            jobUrl="/alepha/jobs/job-42"
            createdAt={twoMinutesAgo}
          />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    const copy = screen.getByTestId("assistant-action-copy");
    const viewJob = screen.getByTestId("assistant-action-view-job");
    // Icons only: the name is the aria-label, the text is the tooltip's.
    expect(copy.textContent).toBe("");
    expect(viewJob.textContent).toBe("");
    expect(copy.getAttribute("aria-label")).toBe("Copy");
    expect(viewJob.getAttribute("aria-label")).toBe("View job");
    expect(screen.getByRole("button", { name: "Copy" })).toBe(copy);
    expect(screen.getByRole("link", { name: "View job" })).toBe(viewJob);

    fireEvent.click(copy);
    await waitFor(() => {
      expect(copy.getAttribute("aria-label")).toBe("Copied");
    });
    expect(copy.querySelector(".text-success-text")).not.toBeNull();

    // The age, after the actions, with the exact date as its title.
    const time = screen.getByTestId("assistant-action-time");
    expect(time.textContent).toBe("2 minutes ago");
    expect(time.querySelector("[title]")?.getAttribute("title")).toMatch(
      /\d{4}/,
    );
    await alepha.stop();
  });

  it("renders the Folio-style workspace panes with 44px toolbar, session strip, Float button, and collapsible inspector rail without a Dialog", () => {
    const onToggleInspector = vi.fn();
    const onFloat = vi.fn();

    const { rerender } = wrap(
      <AgentsWorkspace
        title="Check CI status"
        session={{
          agent: "lore",
          machineSlug: "vps-3",
          runner: "claude",
          accountName: "Work Claude",
          model: "claude-sonnet-5-5",
          availableModels: [],
          source: "read",
          defaultSource: "read",
          skills: [],
          warm: true,
          activeStatus: "idle",
        }}
        inspectorOpen
        onToggleInspector={onToggleInspector}
        onFloat={onFloat}
        floatLabel="Float over project"
        openInspectorLabel="Show session details"
        center={<div data-testid="mock-center">Center</div>}
        inspector={<div data-testid="mock-inspector">Inspector</div>}
      />,
    );

    // No dialog and no `ai-chat-fullscreen` test id.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("ai-chat-fullscreen")).toBeNull();

    // Solid TopBar-matching background covering .lore-page-dots (#Q5638).
    expect(screen.getByTestId("agents-workspace").className).toContain(
      "bg-background",
    );

    // 44px toolbar with title and plain-text live session strip (machine · model).
    const topbar = screen.getByTestId("assistant-harness-topbar");
    expect(topbar.className).toContain("h-11");
    expect(topbar.textContent).toContain("Check CI status");
    expect(
      screen.getByTestId("assistant-harness-session-strip").textContent,
    ).toContain("vps-3 · claude-sonnet-5-5");

    expect(screen.getByTestId("assistant-harness-center")).toBeTruthy();
    expect(screen.getByTestId("assistant-harness-inspector-pane")).toBeTruthy();

    fireEvent.click(screen.getByTestId("assistant-float-button"));
    expect(onFloat).toHaveBeenCalledTimes(1);

    // Collapsed inspector leaves a 36px PaneRail on the right.
    const alepha = Alepha.create().with(AlephaReactI18n);
    rerender(
      <AlephaContext.Provider value={alepha}>
        <AgentsWorkspace
          title="Check CI status"
          inspectorOpen={false}
          onToggleInspector={onToggleInspector}
          onFloat={onFloat}
          floatLabel="Float over project"
          openInspectorLabel="Show session details"
          center={<div data-testid="mock-center">Center</div>}
          inspector={<div data-testid="mock-inspector">Inspector</div>}
        />
      </AlephaContext.Provider>,
    );

    expect(screen.queryByTestId("assistant-harness-inspector-pane")).toBeNull();
    const rail = screen.getByTestId("assistant-inspector-rail");
    expect(rail).toBeTruthy();
    fireEvent.click(rail.querySelector("button") ?? rail);
    expect(onToggleInspector).toHaveBeenCalledTimes(1);
  });

  it("uses @alepha/ui Tooltip instead of native title on AgentsWorkspace and AssistantAgentPicker icon buttons (#Q5608)", async () => {
    wrap(
      <>
        <AgentsWorkspace
          title="Tooltip check"
          inspectorOpen={false}
          isBelowLg
          onToggleInspector={vi.fn()}
          onFloat={vi.fn()}
          floatLabel="Float over project"
          openInspectorLabel="Show session details"
          center={<div>Center</div>}
          inspector={<div>Inspector</div>}
        />
        <AssistantAgentPicker
          agents={[{ id: "a1", name: "Triager" }]}
          onSelect={vi.fn()}
        />
      </>,
    );

    const floatBtn = screen.getByTestId("assistant-float-button");
    const sheetBtn = screen.getByTestId("assistant-inspector-sheet-toggle");
    const pickerBtn = screen.getByTestId("assistant-agent-picker");

    expect(floatBtn.hasAttribute("title")).toBe(false);
    expect(floatBtn.getAttribute("aria-label")).toBe("Float over project");
    expect(sheetBtn.hasAttribute("title")).toBe(false);
    expect(sheetBtn.getAttribute("aria-label")).toBe("Show session details");
    expect(pickerBtn.hasAttribute("title")).toBe(false);
    expect(pickerBtn.getAttribute("aria-label")).toBeTruthy();

    fireEvent.focus(floatBtn);
    await waitFor(() => {
      const tip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tip?.textContent).toBe("Float over project");
    });
    fireEvent.blur(floatBtn);

    fireEvent.focus(sheetBtn);
    await waitFor(() => {
      const tip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tip?.textContent).toBe("Show session details");
    });
    fireEvent.blur(sheetBtn);

    fireEvent.focus(pickerBtn);
    await waitFor(() => {
      const tip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tip?.textContent).toBeTruthy();
    });
  });

  it("renders AgentsWorkspace AiChatPanel with full-height scrollbar container, bottom spacing, and hover-only Copy button (#Q5662)", () => {
    const chat: UseAiChat = {
      conversationId: "conv-1",
      items: [
        { id: "u-1", role: "user", content: "Summarize status" },
        { id: "a-1", role: "assistant", content: "All checks green." },
      ],
      streaming: "",
      loading: false,
      answering: false,
      activity: undefined,
      pending: undefined,
      error: undefined,
      send: async () => ({ ok: true as const, value: undefined }),
      start: async () => ({ ok: true as const, value: undefined }),
      stop: () => {},
      approve: async () => ({ ok: true as const, value: undefined }),
      deny: async () => ({ ok: true as const, value: undefined }),
      open: async () => ({ ok: true as const, value: undefined }),
    };

    wrap(
      <AgentsWorkspace
        title="Check CI status"
        inspectorOpen={false}
        onToggleInspector={vi.fn()}
        onFloat={vi.fn()}
        floatLabel="Float over project"
        openInspectorLabel="Show session details"
        center={
          <AiChatPanel
            chat={chat}
            onClose={vi.fn()}
            maximized
            hideHeader
            renderMessageActions={(item) => (
              <AssistantMessageActions content={item.content} />
            )}
          />
        }
        inspector={<div>Inspector</div>}
      />,
    );

    const thread = screen.getByTestId("ai-chat-thread");
    const inner = screen.getByTestId("ai-chat-thread-inner");
    const band = screen.getByTestId("ai-chat-composer-band");
    const actions = screen.getByTestId("ai-chat-message-actions");

    expect(thread.contains(band)).toBe(true);
    expect(band.className).toContain("sticky");
    expect(band.className).toContain("bottom-0");
    expect(inner.className).toContain("pb-10");
    expect(actions.className).toContain("opacity-0");
    expect(actions.className).toContain("group-hover/message:opacity-100");
    expect(screen.getByTestId("assistant-action-copy")).toBeTruthy();
  });
});
