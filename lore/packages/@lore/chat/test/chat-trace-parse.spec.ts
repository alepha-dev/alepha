import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, expect, it } from "vitest";

import {
  ChatHostSessions,
  type TurnStreamState,
} from "../src/api/services/ChatHostSessions.ts";

class TestChatHostSessions extends ChatHostSessions {
  public testParseTurnLines = this.parseTurnLines.bind(this);
}

const toEntries = (lines: string[]) =>
  lines.map((line) => ({
    line,
    bytes: Buffer.byteLength(`${line}\n`, "utf8"),
  }));

const emptyState = (): TurnStreamState => ({
  text: "",
  baseText: "",
  assistantFallback: "",
  sawStreamDelta: false,
  tools: [],
  lastTextFlushedAt: 0,
});

describe("ChatHostSessions.parseTurnLines (#Q5416)", () => {
  it("normalizes Claude stream-json steps, timing, model and context window", async () => {
    const alepha = Alepha.create();
    const dt = alepha.inject(DateTimeProvider);
    dt.pause();
    const sessions = alepha.inject(TestChatHostSessions);
    const state = emptyState();

    const startLines = [
      JSON.stringify({
        type: "system",
        subtype: "init",
        model: "claude-sonnet-4-5",
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tu_1",
              name: "Read",
              input: { file_path: "src/app.ts", offset: 1, limit: 20 },
            },
          ],
        },
      }),
    ];

    const step1 = sessions.testParseTurnLines(
      "claude",
      toEntries(startLines),
      state,
    );
    expect(step1.toolChanged).toBe(true);
    expect(step1.telemetry?.model).toBe("claude-sonnet-4-5");
    expect(state.tools).toHaveLength(1);
    expect(state.tools[0]).toMatchObject({
      id: "tu_1",
      name: "Read",
      kind: "read",
      target: "src/app.ts#L1-20",
      state: "running",
    });
    expect(state.tools[0]!.startedAt).toBeTruthy();

    await dt.travel([1500, "milliseconds"]);

    const endLines = [
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_1",
              content: "export const ok = true;\n",
            },
          ],
        },
      }),
      JSON.stringify({
        type: "result",
        result: "Done.",
        usage: {
          input_tokens: 1200,
          cache_creation_input_tokens: 300,
          cache_read_input_tokens: 500,
          output_tokens: 40,
        },
        modelUsage: {
          "claude-sonnet-4-5": { contextWindow: 200000 },
        },
      }),
    ];

    const step2 = sessions.testParseTurnLines(
      "claude",
      toEntries(endLines),
      state,
    );
    expect(step2.finished).toBe(true);
    expect(state.startedAt).toBeTruthy();
    expect(state.finishedAt).toBeTruthy();
    expect(state.tools[0]!.state).toBe("done");
    expect(state.tools[0]!.durationMs).toBe(1500);
    expect(state.tools[0]!.preview).toBe("export const ok = true;");
    expect(step2.telemetry).toEqual({
      model: "claude-sonnet-4-5",
      contextTokens: 2000,
      contextWindow: 200000,
    });
  });

  it("normalizes ACP (Copilot/Antigravity) steps, model and usage", async () => {
    const alepha = Alepha.create();
    const dt = alepha.inject(DateTimeProvider);
    dt.pause();
    const sessions = alepha.inject(TestChatHostSessions);
    const state = emptyState();

    const lines = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { models: { currentModelId: "gpt-5.4" } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "call_1",
            name: "run_command",
            kind: "execute",
            title: "ls -la",
            status: "in_progress",
            rawInput: { CommandLine: "ls -la\necho hi" },
          },
        },
      }),
    ];

    sessions.testParseTurnLines("copilot", toEntries(lines), state);
    expect(state.model).toBe("gpt-5.4");
    expect(state.tools[0]).toMatchObject({
      id: "call_1",
      kind: "shell",
      target: "ls -la",
      state: "running",
    });

    await dt.travel([800, "milliseconds"]);

    const finishLines = [
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "call_1",
            status: "completed",
            content: [
              {
                type: "content",
                content: { type: "text", text: "README.md\npackage.json\n" },
              },
            ],
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        result: {
          stopReason: "end_turn",
          usage: {
            inputTokens: 1000,
            cachedReadTokens: 400,
            outputTokens: 200,
            totalTokens: 1600,
          },
        },
      }),
    ];

    const res = sessions.testParseTurnLines(
      "copilot",
      toEntries(finishLines),
      state,
    );
    expect(res.finished).toBe(true);
    expect(state.tools[0]!.state).toBe("done");
    expect(state.tools[0]!.durationMs).toBe(800);
    expect(state.tools[0]!.preview).toBe("README.md\npackage.json");
    expect(res.telemetry).toEqual({
      model: "gpt-5.4",
      contextTokens: 1400,
    });
  });
});
