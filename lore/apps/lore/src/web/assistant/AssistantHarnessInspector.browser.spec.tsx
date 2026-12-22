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
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactElement } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { AppI18n } from "../AppI18n.ts";
import AssistantHarnessInspector from "./AssistantHarnessInspector.tsx";
import {
  readInspectorOpen,
  writeInspectorOpen,
} from "./assistantInspectorChoice.ts";

describe("AssistantHarnessInspector (#Q5421)", () => {
  let alepha: Alepha;
  const draw = (ui: ReactElement) =>
    render(ui, {
      wrapper: ({ children }) => (
        <AlephaContext.Provider value={alepha}>
          {children}
        </AlephaContext.Provider>
      ),
    });

  beforeAll(async () => {
    // The pane switch is a Segmented control, which measures itself.
    setupJsdomMocks();
    alepha = Alepha.create()
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(AppI18n);
    await alepha.start();
  });

  afterAll(() => alepha.stop());

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("derives Touched refs and files client-side and triggers scroll-to-step", () => {
    const onFocusStep = vi.fn();
    draw(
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
    // Edited files are ordered before read-only files (#Q5699).
    expect(files[0]!.getAttribute("data-kind")).toBe("edit");
    expect(files[0]!.getAttribute("data-path")).toBe("src/index.ts");
    expect(files[1]!.getAttribute("data-kind")).toBe("read");
    expect(files[1]!.getAttribute("data-path")).toBe("src/app.ts");
    fireEvent.click(files[0]!);
    expect(onFocusStep).toHaveBeenCalledWith("step-edit-2");
    fireEvent.click(files[1]!);
    expect(onFocusStep).toHaveBeenCalledWith("step-read-1");
  });

  it("filters internal harness paths, strips Bay workspace prefixes, deduplicates read+edit, and collapses long read lists (#Q5699)", () => {
    const onFocusStep = vi.fn();
    const readTools = Array.from({ length: 10 }, (_, idx) => ({
      id: `step-read-${idx + 1}`,
      name: "read_file",
      state: "done" as const,
      kind: "read" as const,
      target: `/home/bay-agent/bay-jobs/alepha/job-abc/lore/apps/lore/src/web/assistant/File${idx + 1}.tsx#L1-50`,
    }));
    draw(
      <TooltipProvider>
        <AssistantHarnessInspector
          projectSlug="alepha"
          session={{
            agent: "runner",
            model: "gemini-4-neon",
            availableModels: [],
            source: "write",
            defaultSource: "write",
            skills: [],
            workspace: "job-abc",
            warm: false,
            activeStatus: "idle",
          }}
          messages={[
            {
              id: "m1",
              roomId: "r1",
              createdAt: "2026-12-19T19:00:00Z",
              agent: "runner",
              body: "Inspected files.",
              mentions: [],
              references: [],
              reactions: [],
              attachments: [],
              agentRun: {
                status: "done",
                mentionerId: "u1",
                tools: [
                  {
                    id: "step-internal-1",
                    name: "read_file",
                    state: "done",
                    kind: "read",
                    target:
                      "/home/bay-agent/.gemini/antigravity-cli/mcp/lore/quest_list.json",
                  },
                  {
                    id: "step-internal-2",
                    name: "read_file",
                    state: "done",
                    kind: "read",
                    target:
                      "/home/bay-agent/.gemini/antigravity-cli/brain/id/.system_generated/steps/1/output.txt",
                  },
                  {
                    id: "step-grep",
                    name: "grep",
                    state: "done",
                    kind: "read",
                    target: "AssistantHarnessInspector in lore/apps/lore",
                  },
                  ...readTools,
                  {
                    id: "step-read-dup",
                    name: "read_file",
                    state: "done",
                    kind: "read",
                    target:
                      "/home/bay-agent/bay-jobs/alepha/job-abc/lore/apps/lore/src/web/assistant/File1.tsx#L51-120",
                  },
                  {
                    id: "step-edit-1",
                    name: "edit_file",
                    state: "done",
                    kind: "edit",
                    target:
                      "/home/bay-agent/bay-jobs/alepha/job-abc/lore/apps/lore/src/web/assistant/File1.tsx",
                  },
                ],
              },
            },
          ]}
          onFocusStep={onFocusStep}
          onRestartWarmSession={vi.fn()}
        />
      </TooltipProvider>,
    );

    // 1 edited file (File1.tsx) + 8 initially visible read files (File2..File9) = 9 rows.
    const initialFiles = screen.getAllByTestId("inspector-touched-file");
    expect(initialFiles).toHaveLength(9);
    expect(initialFiles[0]!.getAttribute("data-kind")).toBe("edit");
    expect(initialFiles[0]!.getAttribute("data-path")).toBe(
      "lore/apps/lore/src/web/assistant/File1.tsx",
    );
    // No native HTML title attribute; Tooltip handles full path.
    expect(initialFiles[0]!.getAttribute("title")).toBeNull();

    const basenames = screen.getAllByTestId("session-file-name");
    expect(basenames[0]!.textContent).toBe("File1.tsx");
    const dirs = screen.getAllByTestId("session-file-dir");
    expect(dirs[0]!.textContent).toBe("…/web/assistant");

    // Clicking the deduplicated edited entry scrolls to the edit step.
    fireEvent.click(initialFiles[0]!);
    expect(onFocusStep).toHaveBeenCalledWith("step-edit-1");

    // Expand remaining read-only files (1 more: File10.tsx).
    const toggle = screen.getByTestId("inspector-touched-files-toggle");
    expect(toggle.textContent).toBe("Show 1 more");
    fireEvent.click(toggle);
    expect(screen.getAllByTestId("inspector-touched-file")).toHaveLength(10);
    expect(toggle.textContent).toBe("Show fewer");
  });

  it("renders compact inline comma-separated links with InlineTypedReferences and click-to-open when projectId is provided (#Q5665)", async () => {
    const alepha = Alepha.create()
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(AppI18n);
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
    const { rerender } = draw(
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
    fireEvent.click(screen.getByRole("radio", { name: "Workspace" }));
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
    fireEvent.click(screen.getByRole("radio", { name: "Session" }));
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

  it("says which GitHub credential the job ran with, and nothing when there is none to name (#Q6032)", async () => {
    const alepha = Alepha.create()
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(AppI18n);
    await alepha.start();
    const view = (credential?: "app" | "host") => (
      <AlephaContext.Provider value={alepha}>
        <AssistantHarnessInspector
          projectSlug="acme"
          messages={[]}
          githubCredential={credential}
          onFocusStep={vi.fn()}
          onRestartWarmSession={vi.fn()}
        />
      </AlephaContext.Provider>
    );
    const { rerender } = render(view("app"));
    fireEvent.click(screen.getByRole("radio", { name: "Workspace" }));
    await waitFor(() =>
      expect(
        screen.getByTestId("inspector-workspace-credential").textContent,
      ).toBe("The GitHub App's token"),
    );
    rerender(view("host"));
    expect(
      screen.getByTestId("inspector-workspace-credential").textContent,
    ).toBe("The host's gh login");
    rerender(view());
    expect(screen.queryByTestId("inspector-workspace-credential")).toBeNull();
    await alepha.stop();
  });

  it("persists inspector open/closed preference in localStorage", () => {
    expect(readInspectorOpen()).toBe(true);
    writeInspectorOpen(false);
    expect(readInspectorOpen()).toBe(false);
    writeInspectorOpen(true);
    expect(readInspectorOpen()).toBe(true);

    // A sheet over the conversation on a phone: never open on arrival.
    const matchMedia = window.matchMedia;
    window.matchMedia = () => ({ matches: true }) as MediaQueryList;
    expect(readInspectorOpen()).toBe(false);
    window.matchMedia = matchMedia;
  });

  it("renders @alepha/ui Tooltip instead of native title on collapse and disabled restart buttons (#Q5608)", async () => {
    draw(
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

    fireEvent.click(screen.getByRole("radio", { name: "Session" }));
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

  it("opens a previewable conversation file in AttachmentLightbox and leaves another one a link (#Q5758)", async () => {
    const attachment = (id: string, name: string, mimeType: string) => ({
      id,
      name,
      mimeType,
      size: 120,
      url: `/api/files/${id}`,
    });
    const alepha = Alepha.create()
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    await alepha.start();
    draw(
      <AlephaContext.Provider value={alepha}>
        <AssistantHarnessInspector
          projectSlug="alepha"
          messages={[
            {
              id: "m1",
              roomId: "r1",
              createdAt: "2026-12-20T12:00:00Z",
              authorId: "u1",
              body: "Here are the files",
              mentions: [],
              references: [],
              reactions: [],
              attachments: [
                attachment("img1", "image.png", "image/png"),
                attachment("zip1", "bundle.zip", "application/zip"),
                attachment("img2", "second.jpg", "image/jpeg"),
              ],
            },
          ]}
          onFocusStep={vi.fn()}
          onRestartWarmSession={vi.fn()}
        />
      </AlephaContext.Provider>,
    );

    fireEvent.click(screen.getByRole("radio", { name: "Workspace" }));
    const link = (name: string) => screen.getByText(name).closest("a")!;

    // A file the lightbox cannot show keeps its default: the browser opens
    // or downloads it.
    expect(link("bundle.zip").getAttribute("href")).toBe("/api/files/zip1");
    expect(fireEvent.click(link("bundle.zip"))).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    // A middle or modified click on an image stays the link too.
    expect(fireEvent.click(link("image.png"), { ctrlKey: true })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    // A plain click opens the lightbox, its carousel over the two images.
    expect(fireEvent.click(link("image.png"))).toBe(false);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("image.png");
    expect(dialog.textContent).toContain("1 of 2");
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe(
      "/api/files/img1",
    );
    await alepha.stop();
  });
});
