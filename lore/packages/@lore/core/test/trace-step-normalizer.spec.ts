import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { AgentTranscript } from "../src/api/schemas/AgentTranscript.ts";
import {
  applyTracePreviewBudget,
  buildTracePreview,
  classifyTraceStep,
  extractTraceTarget,
  normalizeTraceStep,
  TRACE_STEP_MESSAGE_PREVIEW_BUDGET,
  TRACE_STEP_PREVIEW_MAX,
  TRACE_STEP_TARGET_MAX,
} from "../src/api/schemas/traceStepNormalizer.ts";
import { machineAckFrameSchema } from "../src/machine/schemas/machineFrameSchemas.ts";

describe("traceStepNormalizer (#Q5416)", () => {
  it("classifies Claude Code tools per #F1611", () => {
    for (const name of ["Read", "Glob", "Grep", "LS"]) {
      expect(classifyTraceStep({ format: "claude", name })).toBe("read");
    }
    for (const name of ["Bash", "BashOutput", "KillShell"]) {
      expect(classifyTraceStep({ format: "claude", name })).toBe("shell");
    }
    for (const name of ["Edit", "MultiEdit", "Write", "NotebookEdit"]) {
      expect(classifyTraceStep({ format: "claude", name })).toBe("edit");
    }
    expect(
      classifyTraceStep({ format: "claude", name: "mcp__lore__quest_get" }),
    ).toBe("mcp");
    for (const name of ["Task", "WebFetch", "WebSearch", "TodoWrite"]) {
      expect(classifyTraceStep({ format: "claude", name })).toBe("other");
    }
  });

  it("classifies ACP tools per #F1611", () => {
    expect(
      classifyTraceStep({ format: "acp", name: "view", acpKind: "read" }),
    ).toBe("read");
    expect(
      classifyTraceStep({ format: "acp", name: "grep", acpKind: "search" }),
    ).toBe("read");
    expect(
      classifyTraceStep({
        format: "acp",
        name: "run_command",
        acpKind: "execute",
      }),
    ).toBe("shell");
    for (const acpKind of ["edit", "delete", "move"]) {
      expect(classifyTraceStep({ format: "acp", name: "patch", acpKind })).toBe(
        "edit",
      );
    }
    expect(
      classifyTraceStep({
        format: "acp",
        name: "lore quest get",
        acpKind: "other",
      }),
    ).toBe("mcp");
    expect(
      classifyTraceStep({
        format: "acp",
        name: "mcp__lore__folio_get",
        acpKind: "other",
      }),
    ).toBe("mcp");
    expect(
      classifyTraceStep({ format: "acp", name: "fetch", acpKind: "fetch" }),
    ).toBe("other");
    expect(
      classifyTraceStep({ format: "acp", name: "think", acpKind: "think" }),
    ).toBe("other");
  });

  it("extracts targets with line ranges, first shell line, and MCP server.tool", () => {
    expect(
      extractTraceTarget({
        kind: "read",
        name: "Read",
        input: { file_path: "src/index.ts", offset: 10, limit: 25 },
      }),
    ).toBe("src/index.ts#L10-34");

    expect(
      extractTraceTarget({
        kind: "read",
        name: "view",
        input: { path: "src/app.ts", start_line: 5, end_line: 20 },
      }),
    ).toBe("src/app.ts#L5-20");

    expect(
      extractTraceTarget({
        kind: "shell",
        name: "Bash",
        input: { command: "git status --short\necho done" },
      }),
    ).toBe("git status --short");

    expect(
      extractTraceTarget({
        kind: "mcp",
        name: "mcp__lore__quest_get",
        input: { shortId: 5416 },
      }),
    ).toBe("lore.quest_get shortId: 5416");

    const longPath = `src/${"a".repeat(250)}.ts`;
    const capped = extractTraceTarget({
      kind: "read",
      name: "Read",
      input: { file_path: longPath },
    });
    expect(capped?.length).toBeLessThanOrEqual(TRACE_STEP_TARGET_MAX);
  });

  it("truncates read previews from head, shell previews from tail, and represents images as [image]", () => {
    const longRead = `HEAD_${"x".repeat(1200)}_TAIL`;
    const readPreview = buildTracePreview("read", longRead);
    expect(readPreview.preview?.startsWith("HEAD_")).toBe(true);
    expect(readPreview.preview?.length).toBe(TRACE_STEP_PREVIEW_MAX);
    expect(readPreview.previewTruncated).toBe(true);

    const longShell = `START_${"y".repeat(1200)}_EXIT0`;
    const shellPreview = buildTracePreview("shell", longShell);
    expect(shellPreview.preview?.endsWith("_EXIT0")).toBe(true);
    expect(shellPreview.preview?.length).toBe(TRACE_STEP_PREVIEW_MAX);
    expect(shellPreview.previewTruncated).toBe(true);

    const imgPreview = buildTracePreview("read", [
      { type: "image", source: { data: "base64..." } },
    ]);
    expect(imgPreview.preview).toBe("[image]");
    expect(imgPreview.previewTruncated).toBeUndefined();
  });

  it("enforces the 16 KB per-message preview budget", () => {
    const chunk = "a".repeat(1000);
    const steps = Array.from({ length: 20 }, (_, i) => ({
      id: `s-${i}`,
      preview: chunk,
      previewTruncated: true,
    }));
    const budgeted = applyTracePreviewBudget(
      steps,
      TRACE_STEP_MESSAGE_PREVIEW_BUDGET,
    );
    const withPreview = budgeted.filter((s) => s.preview !== undefined);
    const withoutPreview = budgeted.filter((s) => s.preview === undefined);
    expect(withPreview.length).toBe(16);
    expect(withoutPreview.length).toBe(4);
    for (const dropped of withoutPreview) {
      expect(dropped.previewTruncated).toBeUndefined();
    }
  });

  it("normalizes steps consistently with AgentTranscript on recorded ACP logs", () => {
    const fixture = readFileSync(
      resolve(__dirname, "fixtures/agent-logs/copilot-acp-connectors.jsonl"),
      "utf8",
    );
    const parsed = AgentTranscript.parse(fixture, "copilot");
    const toolEntries = parsed.entries.filter((e) => e.kind === "tools");
    expect(toolEntries.length).toBeGreaterThan(0);
    const firstTool = toolEntries[0]!.tools[0]!;
    expect(firstTool.kind).toBe("mcp");

    const normalized = normalizeTraceStep({
      format: "acp",
      name: "lore quest get",
      acpKind: "other",
      input: { project_name: "acme", shortId: 402 },
      result: '{"shortId":402,"status":"in_progress"}',
    });
    expect(normalized.kind).toBe(firstTool.kind);
    expect(normalized.target).toBe("lore.quest_get project_name: acme");
    expect(normalized.preview).toContain('"shortId":402');
  });

  it("accepts running MachineAckFrame with and without commit/ref (backward compatible)", () => {
    const sha = "a".repeat(40);
    const withCommit = machineAckFrameSchema.parse({
      type: "ack",
      id: "0193a9c2-6c55-7000-8000-0000000000c1",
      status: "running",
      step: "running",
      commit: sha,
      ref: "main",
    });
    expect(withCommit.commit).toBe(sha);
    expect(withCommit.ref).toBe("main");

    const olderBay = machineAckFrameSchema.parse({
      type: "ack",
      id: "0193a9c2-6c55-7000-8000-0000000000c1",
      status: "running",
      step: "running",
    });
    expect(olderBay.commit).toBeUndefined();
    expect(olderBay.ref).toBeUndefined();
  });
});
