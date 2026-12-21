import type { ChatMessageResource } from "@lore/chat/schemas";
import { describe, expect, it } from "vitest";

import {
  collectTouchedFiles,
  formatTouchedFileDisplay,
  normalizeTouchedFilePath,
} from "./assistantTouchedFiles.ts";

const messageWithTools = (
  tools: NonNullable<NonNullable<ChatMessageResource["agentRun"]>["tools"]>,
): ChatMessageResource => ({
  id: "m1",
  roomId: "r1",
  createdAt: "2026-12-19T19:00:00Z",
  agent: "runner",
  body: "Working.",
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  agentRun: {
    status: "done",
    mentionerId: "u1",
    tools,
  },
});

describe("assistantTouchedFiles (#Q5699)", () => {
  it("filters agent-harness internal paths and non-file search targets", () => {
    const ignored = [
      "/home/bay-agent/.gemini/antigravity-cli/mcp/lore/quest_list.json",
      "/home/bay-agent/.gemini/antigravity-cli/brain/abc/.system_generated/steps/8/output.txt",
      "/home/bay-agent/.gemini/antigravity-cli/builtin/skills/run-workflow/SKILL.md",
      "/Users/dev/.claude/projects/alepha/memory.md",
      "C:\\Users\\dev\\.codex\\sessions\\run.json",
      "/home/user/.copilot/config.json",
      "/tmp/scratch-output.txt",
      "/private/tmp/run.log",
      "AssistantHarnessInspector in lore/apps/lore/src",
      "src/**/*.tsx",
      "useAction",
      "lore/apps/lore/src/",
      "https://lore.alepha.app/alepha/quests/5699",
    ];

    for (const target of ignored) {
      expect(normalizeTouchedFilePath(target), target).toBeUndefined();
    }
  });

  it("strips Bay workspace prefixes, session workspace paths, ./, and #L ranges", () => {
    expect(
      normalizeTouchedFilePath(
        "/home/bay-agent/bay-jobs/alepha/job-c7c387f3/lore/apps/lore/src/web/assistant/AssistantHarnessInspector.tsx#L97-115",
      ),
    ).toBe("lore/apps/lore/src/web/assistant/AssistantHarnessInspector.tsx");

    expect(
      normalizeTouchedFilePath(
        "C:\\Users\\bay\\bay-jobs\\alepha\\job-123\\src\\index.ts#L10",
      ),
    ).toBe("src/index.ts");

    expect(
      normalizeTouchedFilePath(
        "/srv/worktrees/my-ws/packages/app/main.ts#L1-50",
        "my-ws",
      ),
    ).toBe("packages/app/main.ts");

    // A short workspace slug matching a repo subdirectory must not strip the
    // subdirectory after stripping the Bay job workspace root.
    expect(
      normalizeTouchedFilePath(
        "/home/bay-agent/bay-jobs/alepha/job-abc/lore/apps/lore/src/App.tsx",
        "lore",
      ),
    ).toBe("lore/apps/lore/src/App.tsx");

    expect(normalizeTouchedFilePath("docs/sign in.md")).toBe("docs/sign in.md");
    expect(normalizeTouchedFilePath("./src/app.ts#L1-20")).toBe("src/app.ts");
    expect(normalizeTouchedFilePath("Dockerfile")).toBe("Dockerfile");
  });

  it("formats basename and shortened directory for narrow columns", () => {
    expect(formatTouchedFileDisplay("README.md")).toEqual({
      basename: "README.md",
    });
    expect(formatTouchedFileDisplay("src/web/App.tsx")).toEqual({
      basename: "App.tsx",
      dir: "src/web",
    });
    expect(
      formatTouchedFileDisplay(
        "lore/apps/lore/src/web/assistant/AssistantHarnessInspector.tsx",
      ),
    ).toEqual({
      basename: "AssistantHarnessInspector.tsx",
      dir: "…/web/assistant",
    });
  });

  it("deduplicates read+edit per file (preferring edit) and orders edited files before read-only files", () => {
    const files = collectTouchedFiles(
      [
        messageWithTools([
          {
            id: "s-internal",
            name: "read_file",
            state: "done",
            kind: "read",
            target:
              "/home/bay-agent/.gemini/antigravity-cli/mcp/lore/quest_get.json",
          },
          {
            id: "s-read-a1",
            name: "read_file",
            state: "done",
            kind: "read",
            target:
              "/home/bay-agent/bay-jobs/alepha/job-1/lore/src/readOnly.ts#L1-20",
          },
          {
            id: "s-read-a2",
            name: "read_file",
            state: "done",
            kind: "read",
            target:
              "/home/bay-agent/bay-jobs/alepha/job-1/lore/src/readOnly.ts#L21-40",
          },
          {
            id: "s-read-b",
            name: "read_file",
            state: "done",
            kind: "read",
            target:
              "/home/bay-agent/bay-jobs/alepha/job-1/lore/src/edited.ts#L1-10",
          },
          {
            id: "s-edit-b",
            name: "edit_file",
            state: "done",
            kind: "edit",
            target: "/home/bay-agent/bay-jobs/alepha/job-1/lore/src/edited.ts",
          },
          {
            id: "s-read-b-again",
            name: "read_file",
            state: "done",
            kind: "read",
            target:
              "/home/bay-agent/bay-jobs/alepha/job-1/lore/src/edited.ts#L10-30",
          },
        ]),
      ],
      "job-1",
    );

    expect(files).toEqual([
      {
        key: "s-edit-b",
        stepId: "s-edit-b",
        path: "lore/src/edited.ts",
        basename: "edited.ts",
        dir: "lore/src",
        kind: "edit",
      },
      {
        key: "s-read-a1",
        stepId: "s-read-a1",
        path: "lore/src/readOnly.ts",
        basename: "readOnly.ts",
        dir: "lore/src",
        kind: "read",
      },
    ]);
  });
});
