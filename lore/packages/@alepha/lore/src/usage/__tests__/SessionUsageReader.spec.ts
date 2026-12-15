import { describe, it } from "vitest";

import { SessionUsageReader } from "../SessionUsageReader.ts";

const lines = (...events: unknown[]) =>
  events.map((it) => JSON.stringify(it)).join("\n");

describe("SessionUsageReader", () => {
  const reader = new SessionUsageReader();

  it("reads Claude Code's transcript, one record per message, the cache apart", ({
    expect,
  }) => {
    const usage = {
      input_tokens: 2,
      cache_creation_input_tokens: 100,
      cache_read_input_tokens: 1000,
      output_tokens: 50,
    };
    const text = lines(
      { type: "user", message: { content: "hi" } },
      // One message, written over two lines with the same usage.
      {
        type: "assistant",
        timestamp: "2026-12-15T10:00:00.000Z",
        message: { id: "msg_1", model: "claude-opus-5-5", usage },
      },
      {
        type: "assistant",
        timestamp: "2026-12-15T10:00:01.000Z",
        message: { id: "msg_1", model: "claude-opus-5-5", usage },
      },
      {
        type: "assistant",
        timestamp: "2026-12-15T10:01:00.000Z",
        message: {
          id: "msg_2",
          model: "claude-haiku-5-5",
          usage: { input_tokens: 5, output_tokens: 7 },
        },
      },
      {
        type: "assistant",
        message: { id: "x", model: "<synthetic>", usage },
      },
      "{not json",
    );
    const records = reader.read("claude", text);
    expect(records.map((it) => it.id)).toEqual(["msg_1", "msg_2"]);
    expect(reader.sum(records)).toEqual([
      {
        model: "claude-opus-5-5",
        inputTokens: 2,
        outputTokens: 50,
        cacheReadTokens: 1000,
        cacheWriteTokens: 100,
        calls: 1,
      },
      {
        model: "claude-haiku-5-5",
        inputTokens: 5,
        outputTokens: 7,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        calls: 1,
      },
    ]);
  });

  it("reads Copilot's usage records, whose input counts the cache", ({
    expect,
  }) => {
    const text = lines(
      { type: "session.start", data: { context: { cwd: "/w" } } },
      {
        type: "session.usage_record",
        id: "e1",
        timestamp: "2026-12-15T10:00:00.000Z",
        data: {
          usage: {
            model: "claude-opus-5.5",
            inputTokens: 60091,
            outputTokens: 307,
            cacheReadTokens: 16005,
            cacheWriteTokens: 44082,
          },
        },
      },
    );
    expect(reader.read("copilot", text)).toEqual([
      {
        id: "e1",
        at: "2026-12-15T10:00:00.000Z",
        model: "claude-opus-5.5",
        inputTokens: 4,
        outputTokens: 307,
        cacheReadTokens: 16005,
        cacheWriteTokens: 44082,
      },
    ]);
  });

  it("reads Gemini CLI's chat file and Antigravity's steps", ({ expect }) => {
    const gemini = JSON.stringify({
      messages: [
        { type: "user", content: "hi" },
        {
          id: "g1",
          type: "gemini",
          model: "gemini-3-pro",
          timestamp: "2026-12-15T10:00:00.000Z",
          tokens: { input: 1000, output: 20, cached: 600, thoughts: 30 },
        },
      ],
    });
    expect(reader.read("gemini-cli", gemini)).toEqual([
      {
        id: "g1",
        at: "2026-12-15T10:00:00.000Z",
        model: "gemini-3-pro",
        inputTokens: 400,
        outputTokens: 50,
        cacheReadTokens: 600,
        cacheWriteTokens: 0,
      },
    ]);
    const steps = lines(
      { step_index: 0, type: "USER_INPUT" },
      {
        step_index: 1,
        created_at: "2026-12-15T10:00:00Z",
        model: "claude-opus-5-5-high",
        input_tokens: 384,
        cache_read_tokens: 23377,
        output_tokens: 234,
      },
    );
    expect(reader.read("antigravity", steps)).toEqual([
      {
        id: "1",
        at: "2026-12-15T10:00:00Z",
        model: "claude-opus-5-5-high",
        inputTokens: 384,
        outputTokens: 234,
        cacheReadTokens: 23377,
        cacheWriteTokens: 0,
      },
    ]);
  });

  it("counts after the high-water mark and since a time, never twice", ({
    expect,
  }) => {
    const record = (id: string, at: string) => ({
      id,
      at,
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    const records = [
      record("a", "2026-12-15T09:00:00.000Z"),
      record("b", "2026-12-15T10:00:00.000Z"),
      record("c", "2026-12-15T11:00:00.000Z"),
    ];
    expect(
      reader
        .window(records, { since: "2026-12-15T09:30:00.000Z" })
        .map((it) => it.id),
    ).toEqual(["b", "c"]);
    expect(
      reader.window(records, { after: { id: "b" } }).map((it) => it.id),
    ).toEqual(["c"]);
    // A mark the log no longer holds: its time still bounds the count.
    expect(
      reader
        .window(records, {
          after: { id: "gone", at: "2026-12-15T10:00:00.000Z" },
        })
        .map((it) => it.id),
    ).toEqual(["c"]);
  });
});
