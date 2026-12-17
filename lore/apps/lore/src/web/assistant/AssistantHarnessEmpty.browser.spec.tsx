// @vitest-environment jsdom
import { TooltipProvider } from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import AssistantComposer from "./AssistantComposer.tsx";
import AssistantHarnessEmpty from "./AssistantHarnessEmpty.tsx";
import AssistantWelcome from "./AssistantWelcome.tsx";

const BASE_SESSION: AssistantSessionResource = {
  machineSlug: "mac-studio",
  runner: "claude",
  accountName: "claude-team",
  model: "claude-sonnet-4-6",
  defaultModel: "claude-sonnet-4-6",
  availableModels: [{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" }],
  skills: [
    { name: "triage", description: "Triage incoming quests", args: [] },
    { name: "review-pr", description: "Review an open PR", args: [] },
  ],
  source: "read",
  defaultSource: "read",
  warm: false,
  activeStatus: "idle",
};

describe("AssistantHarnessEmpty (#Q5423)", () => {
  it("renders Bay session summary, skills, route starters, and codebase card for @lore when source is read (capped at 6)", () => {
    const filled: string[] = [];
    render(
      <AssistantHarnessEmpty
        portrait={<span data-testid="portrait">P</span>}
        name="Lore"
        session={BASE_SESSION}
        effectiveSource="read"
        routeStarters={[
          "What's open?",
          "Summarize this epic",
          "File a new quest",
        ]}
        onFillDraft={(text) => filled.push(text)}
      />,
    );

    expect(
      screen.getByTestId("assistant-harness-empty-summary").textContent,
    ).toBe("Backed by claude on mac-studio · read-only ./src");

    const grid = screen.getByTestId("assistant-harness-starters");
    expect(grid.querySelectorAll("button")).toHaveLength(6);
    expect(grid.textContent).toContain("/triage");
    expect(grid.textContent).toContain("/review-pr");
    expect(grid.textContent).toContain("What's open?");
    expect(grid.textContent).toContain("Explore the codebase");

    fireEvent.click(screen.getAllByTestId("assistant-starter-skill")[0]!);
    expect(filled).toEqual(["/triage "]);
  });

  it("renders skills and hides the codebase card for a project agent when effective source is none", () => {
    render(
      <AssistantHarnessEmpty
        portrait={<span data-testid="portrait">A</span>}
        name="Release Bot"
        session={{
          ...BASE_SESSION,
          runner: "antigravity",
          machineSlug: "build-box",
          source: "none",
          defaultSource: "none",
        }}
        effectiveSource="none"
        routeStarters={[]}
        onFillDraft={() => {}}
      />,
    );

    expect(
      screen.getByTestId("assistant-harness-empty-summary").textContent,
    ).toBe("Backed by antigravity on build-box · no ./src");
    expect(screen.getAllByTestId("assistant-starter-skill")).toHaveLength(2);
    expect(screen.queryByTestId("assistant-starter-codebase")).toBeNull();
  });

  it("fills AssistantComposer without sending when a starter card is clicked", () => {
    const alepha = Alepha.create();
    const sent: string[] = [];

    const Harness = () => {
      const [draftFill, setDraftFill] = useState<
        { id: number; text: string } | undefined
      >();
      return (
        <AlephaContext.Provider value={alepha}>
          <TooltipProvider>
            <AssistantHarnessEmpty
              portrait={<span>L</span>}
              name="Lore"
              session={BASE_SESSION}
              effectiveSource="read"
              routeStarters={["What's open?"]}
              onFillDraft={(text) =>
                setDraftFill((prev) => ({ id: (prev?.id ?? 0) + 1, text }))
              }
            />
            <AssistantComposer
              busy={false}
              onSend={(msg) => sent.push(msg)}
              onClear={() => {}}
              session={BASE_SESSION}
              draftFill={draftFill}
            />
          </TooltipProvider>
        </AlephaContext.Provider>
      );
    };

    render(<Harness />);
    fireEvent.click(screen.getAllByTestId("assistant-starter-skill")[0]!);

    const input = screen.getByTestId(
      "assistant-composer-input",
    ) as HTMLTextAreaElement;
    expect(input.value).toBe("/triage ");
    expect(sent).toHaveLength(0);
  });

  it("leaves the float AssistantWelcome unchanged", () => {
    render(
      <AssistantWelcome
        testId="assistant-lore-welcome"
        portrait={<span>L</span>}
        name="Lore"
        message="Ask Lore anything about this project."
      />,
    );
    expect(screen.getByTestId("assistant-lore-welcome").textContent).toContain(
      "Ask Lore anything about this project.",
    );
    expect(screen.queryByTestId("assistant-harness-starters")).toBeNull();
  });
});
