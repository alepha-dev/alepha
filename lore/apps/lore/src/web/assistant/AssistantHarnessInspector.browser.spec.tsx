import { TooltipProvider } from "@alepha/ui";
import { ElementReferenceRegistry } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactRouter } from "alepha/react/router";
import { afterEach, describe, expect, it, vi } from "vitest";

import AssistantHarnessInspector from "./AssistantHarnessInspector.tsx";
import {
  readInspectorOpen,
  writeInspectorOpen,
} from "./assistantInspectorChoice.ts";

describe("AssistantHarnessInspector (#Q5421)", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("derives Touched refs and files client-side and triggers scroll-to-step", () => {
    const onFocusStep = vi.fn();
    render(
      <AssistantHarnessInspector
        projectSlug="alepha"
        messages={[
          {
            id: "m1",
            roomId: "r1",
            createdAt: "2026-12-17T12:00:00Z",
            authorId: "u1",
            body: "Check #Q5421 and #F1611",
            mentions: [],
            references: ["Q5421", "F1611"],
            reactions: [],
            attachments: [
              {
                id: "att1",
                name: "spec.md",
                mimeType: "text/markdown",
                size: 120,
                url: "/api/files/att1",
              },
            ],
          },
          {
            id: "m2",
            roomId: "r1",
            createdAt: "2026-12-17T12:00:05Z",
            agent: "lore",
            body: "Looked at the files.",
            mentions: [],
            references: [],
            reactions: [],
            attachments: [],
            agentRun: {
              status: "done",
              mentionerId: "u1",
              tools: [
                {
                  id: "step-read-1",
                  name: "Read",
                  state: "done",
                  kind: "read",
                  target: "src/app.ts#L1-20",
                },
                {
                  id: "step-edit-2",
                  name: "Edit",
                  state: "done",
                  kind: "edit",
                  target: "src/index.ts",
                },
              ],
            },
          },
        ]}
        onFocusStep={onFocusStep}
        onRestartWarmSession={vi.fn()}
      />,
    );

    const container = screen.getByTestId("inspector-touched-refs");
    expect(container.textContent).toBe("#Q5421, #F1611");
    expect(container.querySelector("ul")).toBeNull();

    const refs = screen.getAllByTestId("inspector-touched-ref");
    expect(refs.map((el) => el.getAttribute("href"))).toEqual([
      "/alepha/quests/5421",
      "/alepha/folios/1611",
    ]);
    expect(refs[0]!.className).toContain("text-link");

    const files = screen.getAllByTestId("inspector-touched-file");
    expect(files).toHaveLength(2);
    fireEvent.click(files[0]!);
    expect(onFocusStep).toHaveBeenCalledWith("step-read-1");
  });

  it("renders compact inline comma-separated links with InlineTypedReferences and click-to-open when projectId is provided (#Q5665)", async () => {
    const alepha = Alepha.create().with(AlephaReact).with(AlephaReactRouter);
    const registry = alepha.inject(ElementReferenceRegistry);
    registry.register({
      kind: "quest",
      order: 0,
      brokenKey: "folios.wikilink.broken.questNotFound",
      href: (slug, ref) => `/${slug}/quests/${ref.number}`,
      match: (path, slug) =>
        new RegExp(`^/${slug}/quests/(\\d+)$`).exec(path)?.[1],
      preview: () => null,
      useReferences: () => ({
        refs: [
          { number: 5636, title: "Fix WebSocket close codes" },
          { number: 5637, title: "Make breadcrumbs inert" },
        ],
      }),
    });
    await alepha.start();

    const opened: string[] = [];
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <AssistantHarnessInspector
            projectId={1}
            projectSlug="alepha"
            messages={[
              {
                id: "m1",
                roomId: "r1",
                createdAt: "2026-12-19T00:00:00Z",
                authorId: "u1",
                body: "Done #Q5636 and #Q5637",
                mentions: [],
                references: ["Q5636", "Q5637"],
                reactions: [],
                attachments: [],
              },
            ]}
            onFocusStep={vi.fn<() => void>()}
            onRestartWarmSession={vi.fn<() => void>()}
            onOpenReference={(href) => {
              opened.push(href);
              return true;
            }}
          />
        </AlephaContext.Provider>,
      );

      const container = screen.getByTestId("inspector-touched-refs");
      expect(container.textContent).toBe("#Q5636, #Q5637");
      expect(container.querySelector("ul")).toBeNull();

      const links = screen.getAllByTestId("inspector-touched-ref");
      expect(links.map((el) => el.getAttribute("href"))).toEqual([
        "/alepha/quests/5636",
        "/alepha/quests/5637",
      ]);

      fireEvent.click(links[0]!);
      expect(opened).toEqual(["/alepha/quests/5636"]);
    } finally {
      await alepha.stop();
    }
  });

  it("renders Workspace and Session tabs via PaneTabs, collapse button, host-login account, context meter, and machine:read gating", () => {
    const onRestart = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <AssistantHarnessInspector
        projectSlug="alepha"
        messages={[]}
        session={{
          machineSlug: "vps-3",
          runner: "antigravity",
          model: "gemini-4-neon",
          availableModels: [],
          source: "read",
          defaultSource: "read",
          skills: [],
          workspace: "chat-abc",
          ref: "main",
          commit: "a".repeat(40),
          warm: true,
          contextTokens: 12000,
          turns: 3,
          lastTurnMs: 4200,
          activeStatus: "idle",
        }}
        onFocusStep={vi.fn()}
        onRestartWarmSession={onRestart}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByTestId("assistant-inspector-collapse"));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Workspace tab
    fireEvent.click(screen.getByRole("tab", { name: "Workspace" }));
    expect(screen.getByTestId("inspector-workspace-name").textContent).toBe(
      "chat-abc",
    );
    expect(screen.getByTestId("inspector-workspace-ref").textContent).toBe(
      "main",
    );
    expect(screen.getByTestId("inspector-workspace-commit").textContent).toBe(
      "aaaaaaa",
    );

    // Session tab: host-login account, no contextWindow -> no meter, no jobId -> no link
    fireEvent.click(screen.getByRole("tab", { name: "Session" }));
    expect(screen.getByTestId("inspector-session-account").textContent).toBe(
      "signed in on the host",
    );
    expect(
      screen.getByTestId("inspector-session-context").textContent,
    ).toContain("tokens");
    expect(screen.queryByTestId("inspector-session-context-meter")).toBeNull();
    expect(screen.queryByTestId("inspector-session-job-link")).toBeNull();

    const restartBtn = screen.getByTestId(
      "inspector-restart-warm",
    ) as HTMLButtonElement;
    expect(restartBtn.disabled).toBe(false);
    fireEvent.click(restartBtn);
    expect(onRestart).toHaveBeenCalledTimes(1);

    // With contextWindow, jobId, and activeStatus=running -> meter + link + disabled restart
    rerender(
      <AssistantHarnessInspector
        projectSlug="alepha"
        messages={[]}
        session={{
          machineSlug: "vps-3",
          runner: "claude",
          accountName: "Work Claude",
          model: "claude-sonnet-5-5",
          modelOverride: "claude-sonnet-5-5",
          availableModels: [],
          source: "none",
          defaultSource: "read",
          sourceOverride: "none",
          skills: [],
          warm: true,
          contextTokens: 50000,
          contextWindow: 200000,
          jobId: "job-99",
          activeStatus: "running",
        }}
        onFocusStep={vi.fn()}
        onRestartWarmSession={onRestart}
      />,
    );
    expect(screen.getByTestId("inspector-session-context-meter")).toBeTruthy();
    expect(screen.queryByTestId("inspector-session-job-link")).toBeNull();
    expect(
      (screen.getByTestId("inspector-restart-warm") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("persists inspector open/closed preference in localStorage", () => {
    expect(readInspectorOpen()).toBe(true);
    writeInspectorOpen(false);
    expect(readInspectorOpen()).toBe(false);
    writeInspectorOpen(true);
    expect(readInspectorOpen()).toBe(true);
  });

  it("renders @alepha/ui Tooltip instead of native title on collapse and disabled restart buttons (#Q5608)", async () => {
    render(
      <TooltipProvider delay={0}>
        <AssistantHarnessInspector
          projectSlug="alepha"
          messages={[]}
          session={{
            machineSlug: "vps-3",
            runner: "claude",
            model: "claude-sonnet-4-6",
            availableModels: [],
            source: "read",
            defaultSource: "read",
            skills: [],
            warm: true,
            activeStatus: "running",
          }}
          onFocusStep={vi.fn()}
          onRestartWarmSession={vi.fn()}
          onClose={vi.fn()}
          closeLabel="Close session details"
        />
      </TooltipProvider>,
    );

    const collapseBtn = screen.getByTestId("assistant-inspector-collapse");
    expect(collapseBtn.hasAttribute("title")).toBe(false);
    expect(collapseBtn.getAttribute("aria-label")).toBe(
      "Close session details",
    );

    fireEvent.focus(collapseBtn);
    await waitFor(() => {
      const tip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tip?.textContent).toBe("Close session details");
    });
    fireEvent.blur(collapseBtn);

    fireEvent.click(screen.getByRole("tab", { name: "Session" }));
    const restartBtn = screen.getByTestId(
      "inspector-restart-warm",
    ) as HTMLButtonElement;
    expect(restartBtn.disabled).toBe(true);
    expect(restartBtn.hasAttribute("title")).toBe(false);

    const restartTrigger = screen.getByTestId(
      "inspector-restart-warm-tooltip-trigger",
    );
    fireEvent.pointerMove(restartTrigger);
    fireEvent.mouseEnter(restartTrigger);
    await waitFor(() => {
      const tip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tip?.textContent).toBe(
        "Wait for the active turn or confirmation to finish before restarting.",
      );
    });
  });
});
