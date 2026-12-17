import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  bucketsOf,
  claudeUsageTimeline,
  MAX_USAGE_BUCKETS,
} from "../src/helpers/claudeTimeline.ts";
import { ClaudeResult } from "../src/runners/results.ts";

const assistant = (id: string, at: string, model: string, output: number) =>
  JSON.stringify({
    type: "assistant",
    timestamp: at,
    message: {
      id,
      model,
      usage: {
        input_tokens: 1,
        output_tokens: output,
        cache_read_input_tokens: 10,
        cache_creation_input_tokens: 2,
      },
    },
  });

describe("a Claude job's usage over time (#Q5165)", () => {
  it("reads the job's transcript and its subagents', summed per model and minute", async () => {
    const home = await mkdtemp(join(tmpdir(), "bay-timeline-"));
    try {
      const dir = "/srv/work/acme.q12";
      const project = join(home, ".claude", "projects", "-srv-work-acme-q12");
      await mkdir(join(project, "s1", "subagents"), { recursive: true });
      await writeFile(
        join(project, "s1.jsonl"),
        [
          assistant("m1", "2026-12-15T10:00:10.000Z", "claude-opus-5-5", 5),
          assistant("m1", "2026-12-15T10:00:11.000Z", "claude-opus-5-5", 5),
          assistant("m2", "2026-12-15T10:00:40.000Z", "claude-opus-5-5", 7),
          assistant("m3", "2026-12-15T10:02:00.000Z", "claude-opus-5-5", 1),
        ].join("\n"),
      );
      await writeFile(
        join(project, "s1", "subagents", "agent-a.jsonl"),
        assistant("h1", "2026-12-15T10:00:30.000Z", "claude-haiku-5-5", 3),
      );
      expect(await claudeUsageTimeline(home, dir, "s1")).toEqual([
        {
          at: "2026-12-15T10:00:00.000Z",
          model: "claude-opus-5-5",
          inputTokens: 2,
          outputTokens: 12,
          cacheReadTokens: 20,
          cacheWriteTokens: 4,
        },
        {
          at: "2026-12-15T10:00:00.000Z",
          model: "claude-haiku-5-5",
          inputTokens: 1,
          outputTokens: 3,
          cacheReadTokens: 10,
          cacheWriteTokens: 2,
        },
        {
          at: "2026-12-15T10:02:00.000Z",
          model: "claude-opus-5-5",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 10,
          cacheWriteTokens: 2,
        },
      ]);
      // Missing: nothing, and Lore keeps the time split.
      expect(await claudeUsageTimeline(home, dir, "s2")).toBeUndefined();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("widens its buckets past the cap", () => {
    const start = Date.parse("2026-12-15T00:00:00.000Z");
    const records = Array.from({ length: 2000 }, (_, i) => ({
      id: String(i),
      at: new Date(start + i * 60_000).toISOString(),
      model: "claude-opus-5-5",
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }));
    const buckets = bucketsOf(records)!;
    expect(buckets.length).toBeLessThanOrEqual(MAX_USAGE_BUCKETS);
    expect(buckets.reduce((sum, it) => sum + it.outputTokens, 0)).toBe(2000);
  });

  it("knows the session a run wrote under", () => {
    const reader = new ClaudeResult();
    reader.line('{"type":"system","subtype":"init","session_id":"abc-1"}');
    expect(reader.session).toBe("abc-1");
  });
});
