import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, expect, it } from "vitest";

import { chatMessages } from "../src/api/entities/chatMessages.ts";
import { chatMessageResourceSchema } from "../src/api/schemas/chatMessageResourceSchema.ts";
import { ChatMessageService } from "../src/api/services/ChatMessageService.ts";
import {
  ChatStreamParser,
  type TurnStreamState,
} from "../src/api/services/ChatStreamParser.ts";
import { ChatRows, ChatTestKit } from "./chatTestKit.ts";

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
    const parser = alepha.inject(ChatStreamParser);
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

    const step1 = parser.parseTurnLines("claude", toEntries(startLines), state);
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

    const step2 = parser.parseTurnLines("claude", toEntries(endLines), state);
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
    const parser = alepha.inject(ChatStreamParser);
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

    parser.parseTurnLines("copilot", toEntries(lines), state);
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

    const res = parser.parseTurnLines("copilot", toEntries(finishLines), state);
    expect(res.finished).toBe(true);
    expect(state.tools[0]!.state).toBe("done");
    expect(state.tools[0]!.durationMs).toBe(800);
    expect(state.tools[0]!.preview).toBe("README.md\npackage.json");
    expect(res.telemetry).toEqual({
      model: "gpt-5.4",
      contextTokens: 1400,
    });
  });

  it("caps >255-character multiline ACP tool titles and bounds every stored tool field (#Q5736)", () => {
    const alepha = Alepha.create();
    const dt = alepha.inject(DateTimeProvider);
    dt.pause();
    const parser = alepha.inject(ChatStreamParser);
    const state = emptyState();

    const longFirstLine = `bash -lc "${"echo hello && ".repeat(30)}"`;
    const multilineTitle = `\n  ${longFirstLine}\nsecond line of script\nthird line`;

    const lines = [
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: `call_${"a".repeat(90)}`,
            kind: "execute",
            title: multilineTitle,
            status: "in_progress",
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: `call_${"a".repeat(90)}`,
            status: "completed",
            rawOutput: "x".repeat(1500),
          },
        },
      }),
    ];

    parser.parseTurnLines("antigravity", toEntries(lines), state);
    expect(state.tools).toHaveLength(1);
    expect(state.tools[0]!.name.length).toBeLessThanOrEqual(255);
    expect(state.tools[0]!.name).not.toContain("\n");
    expect(state.tools[0]!.name.endsWith("...")).toBe(true);
    expect(state.tools[0]!.kind).toBe("shell");
    expect(state.tools[0]!.target).toBeTruthy();
    expect(state.tools[0]!.target!.length).toBeLessThanOrEqual(200);

    const stored = parser.toStoredTools([
      ...state.tools,
      {
        id: "   ",
        name: "   \n\t  ",
        state: "done",
        summary: "s".repeat(700),
        target: "t".repeat(350),
        preview: "p".repeat(1400),
        durationMs: Number.NaN,
      },
      {
        id: "id-multiline",
        name: "\n\n  git   status  \n  git diff",
        state: "failed",
        durationMs: -42.7,
      },
    ]);

    expect(stored[0]!.id!.length).toBe(64);
    expect(stored[0]!.name.length).toBe(255);
    expect(stored[0]!.target!.length).toBeLessThanOrEqual(200);
    expect(stored[0]!.preview!.length).toBe(1000);

    expect(stored[1]!.id).toBeUndefined();
    expect(stored[1]!.name).toBe("tool");
    expect(stored[1]!.summary!.length).toBe(500);
    expect(stored[1]!.target!.length).toBe(200);
    expect(stored[1]!.preview!.length).toBe(1000);
    expect(stored[1]!.durationMs).toBeUndefined();

    expect(stored[2]!.name).toBe("git status");
    expect(stored[2]!.durationMs).toBe(0);

    const now = dt.nowISOString();
    const sampleId = crypto.randomUUID();
    const roomId = crypto.randomUUID();
    const mentionerId = crypto.randomUUID();

    const entityValid = alepha.codec.validate(chatMessages.schema, {
      id: sampleId,
      createdAt: now,
      roomId,
      body: "Done",
      references: [],
      agentRun: {
        status: "done",
        mentionerId,
        startedAt: now,
        finishedAt: now,
        tools: stored,
      },
    });
    expect(entityValid.agentRun?.tools).toHaveLength(3);

    const resourceValid = alepha.codec.validate(chatMessageResourceSchema, {
      id: sampleId,
      roomId,
      createdAt: now,
      body: "Done",
      mentions: [],
      references: [],
      reactions: [],
      attachments: [],
      agentRun: {
        status: "done",
        mentionerId,
        startedAt: now,
        finishedAt: now,
        tools: stored,
      },
    });
    expect(resourceValid.agentRun?.tools).toHaveLength(3);
  });

  it("persists a chat message with >255-character ACP tool titles without SCHEMA_VALIDATION (#Q5736)", async () => {
    const kit = await ChatTestKit.boot();
    try {
      const rows = kit.alepha.inject(ChatRows);
      const parser = kit.alepha.inject(ChatStreamParser);
      const messageService = kit.alepha.inject(ChatMessageService);
      const state = emptyState();

      const room = await rows.rooms.create({
        projectId: kit.projectId,
        name: "trace-regression",
        private: false,
        createdBy: kit.owner.id,
      });
      const answer = await rows.messages.create({
        roomId: room.id,
        agent: "runner",
        body: "",
        references: [],
        agentRun: {
          status: "running",
          mentionerId: kit.owner.id,
        },
      });

      const longTitle = `Run shell script: ${"a".repeat(320)}\nsecond line`;
      parser.parseTurnLines(
        "antigravity",
        toEntries([
          JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              update: {
                sessionUpdate: "tool_call",
                toolCallId: "acp_long_1",
                kind: "execute",
                title: longTitle,
                status: "completed",
                rawOutput: "ok",
              },
            },
          }),
        ]),
        state,
      );

      const storedTools = parser.toStoredTools(state.tools);
      const updated = await rows.messages.updateById(answer.id, {
        body: "Completed",
        agentRun: {
          status: "done",
          mentionerId: kit.owner.id,
          tools: storedTools,
        },
      });

      expect(updated.agentRun?.tools).toHaveLength(1);
      expect(updated.agentRun?.tools?.[0]?.name.length).toBeLessThanOrEqual(
        255,
      );

      const [decorated] = await messageService.decorate([updated]);
      const validated = kit.alepha.codec.validate(
        chatMessageResourceSchema,
        decorated,
      );
      expect(validated.agentRun?.tools?.[0]?.name.length).toBeLessThanOrEqual(
        255,
      );
    } finally {
      await kit.stop();
    }
  });
});
