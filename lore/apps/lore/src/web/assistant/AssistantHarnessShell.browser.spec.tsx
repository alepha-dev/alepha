import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";

import AssistantHarnessShell from "./AssistantHarnessShell.tsx";
import AssistantMessageActions from "./AssistantMessageActions.tsx";

const wrap = (ui: React.ReactNode) => {
  const alepha = Alepha.create().with(AlephaReactI18n);
  return render(
    <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
  );
};

describe("Lore Bot Harness 3-pane layout (#Q5420)", () => {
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

  it("renders the 3-pane shell with top bar session strip, rail, center, and inspector toggle", () => {
    const onToggleRail = vi.fn();
    const onToggleInspector = vi.fn();
    const onCollapse = vi.fn();
    const onClose = vi.fn();

    wrap(
      <AssistantHarnessShell
        icon={<span data-testid="agent-icon" />}
        agentName="Lore"
        conversationTitle="Check CI status"
        projectTitle="Alepha"
        session={{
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
        railOpen
        inspectorOpen
        onToggleRail={onToggleRail}
        onToggleInspector={onToggleInspector}
        onCollapse={onCollapse}
        onClose={onClose}
        rail={<div data-testid="mock-rail">Rail</div>}
        center={<div data-testid="mock-center">Center</div>}
        inspector={<div data-testid="mock-inspector">Inspector</div>}
      />,
    );

    expect(
      screen.getByTestId("assistant-harness-topbar").textContent,
    ).toContain("Check CI status");
    expect(
      screen.getByTestId("assistant-harness-session-strip").textContent,
    ).toContain("vps-3 · claude · claude-sonnet-5-5 · ./src read");
    expect(screen.getByTestId("assistant-harness-rail-pane")).toBeTruthy();
    expect(screen.getByTestId("assistant-harness-inspector-pane")).toBeTruthy();

    fireEvent.click(screen.getByTestId("assistant-harness-rail-toggle"));
    expect(onToggleRail).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("assistant-harness-inspector-toggle"));
    expect(onToggleInspector).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("ai-chat-maximize"));
    expect(onCollapse).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("assistant-harness-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
