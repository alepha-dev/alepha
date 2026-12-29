import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, it } from "vitest";

import { AgentTranscript } from "../src/api/schemas/AgentTranscript.ts";

const log = (name: string) =>
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "fixtures/agent-logs", name),
    "utf8",
  );

/**
 * A job's log read as a conversation (#Q4286), fed from a recorded log of a
 * real Claude Code job (trimmed of its tool list and signatures): the
 * session, each tool call with its folded result, what the agent said, the
 * totals, the bookkeeping hidden, and nothing dropped.
 */
describe("AgentTranscript", () => {
  it("reads a Claude Code stream: the session, a tool call with its result, the reply and the totals", ({
    expect,
  }) => {
    const out = AgentTranscript.parse(log("claude-read-job.jsonl"), "claude");
    expect(out.parsed).toBe(true);
    expect(out.entries.map((it) => it.kind)).toEqual([
      "session",
      "tools",
      "text",
    ]);
    expect(out.entries[0]).toEqual({
      kind: "session",
      model: "claude-opus-5-5",
      cwd: "/home/bay-agent/bay-jobs/alepha/text",
    });
    const tools = out.entries[1];
    expect(tools?.kind === "tools" && tools.tools[0]).toMatchObject({
      name: "Bash",
      state: "done",
      detail: expect.stringContaining("git -C src rev-parse HEAD"),
      result: expect.stringContaining("FAILED"),
    });
    expect(out.entries[2]).toMatchObject({
      kind: "text",
      text: expect.stringContaining("Nothing was written to Lore."),
    });
    // The allowed rate limit is bookkeeping.
    expect(out.hidden).toBe(1);
    expect(out.totals).toEqual({
      turns: 2,
      inputTokens: 4 + 8856 + 32025,
      outputTokens: 377,
      costUsd: 0.08480900000000001,
    });
  });

  it("marks an error result, shows a rate limit that stopped the run, and counts a line it cannot read without drawing it", ({
    expect,
  }) => {
    const out = AgentTranscript.parse(
      [
        JSON.stringify({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "t1",
                name: "mcp__lore__quest_get",
                input: { shortId: 12 },
              },
            ],
          },
        }),
        JSON.stringify({
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "t1",
                content: [{ type: "text", text: "Quest not found" }],
                is_error: true,
              },
            ],
          },
        }),
        "panic: something odd",
        JSON.stringify({ type: "brand_new_event", data: 1 }),
        JSON.stringify({
          type: "rate_limit_event",
          rate_limit_info: { status: "rejected" },
        }),
        JSON.stringify({
          type: "result",
          is_error: true,
          subtype: "error_max_turns",
        }),
      ].join("\n"),
      "claude",
    );
    const [tools, limit] = out.entries;
    expect(tools?.kind === "tools" && tools.tools[0]).toMatchObject({
      name: "mcp__lore__quest_get",
      detail: "shortId: 12",
      state: "failed",
      result: "Quest not found",
    });
    // Never drawn raw (#Q4296): counted by kind, for the server to log.
    expect(out.entries.map((it) => it.kind)).toEqual(["tools", "limit"]);
    expect(out.unknown).toEqual([
      { kind: "unparsable", count: 1, sample: "panic: something odd" },
      {
        kind: "brand_new_event",
        count: 1,
        sample: JSON.stringify({ type: "brand_new_event", data: 1 }),
      },
    ]);
    expect(limit).toEqual({ kind: "limit", text: "Rate limit: rejected" });
    expect(out.totals?.error).toBe("error_max_turns");
  });

  it("names an image in a tool result instead of printing its base64, and waits for a last line still arriving (#Q4323)", ({
    expect,
  }) => {
    const base64 = "iVBORw0KGgo".repeat(2000);
    const use = JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "mcp__lore__feedback_attachment_get",
            input: { id: 7 },
          },
        ],
      },
    });
    const result = JSON.stringify({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "t1",
            content: [
              { type: "text", text: "screenshot.png" },
              {
                type: "image",
                source: {
                  type: "base64",
                  media_type: "image/png",
                  data: base64,
                },
              },
            ],
          },
        ],
      },
    });

    const whole = AgentTranscript.parse(`${use}\n${result}\n`, "claude");
    const [tools] = whole.entries;
    expect(whole.entries).toHaveLength(1);
    expect(tools?.kind === "tools" && tools.tools[0]?.result).toBe(
      "screenshot.png\n[image]",
    );

    // Read while the result's line was still being written: it is not
    // shown until it ends.
    const cut = AgentTranscript.parse(
      `${use}\n${result.slice(0, 5000)}`,
      "claude",
    );
    expect(cut.entries.map((it) => it.kind)).toEqual(["tools"]);
    expect(JSON.stringify(cut.entries)).not.toContain("iVBORw0KGgo");

    // Ended, a line that is not JSON is counted, never drawn (#Q4296).
    const ended = AgentTranscript.parse(
      `${use}\n${result.slice(0, 5000)}\n`,
      "claude",
    );
    expect(ended.entries.map((it) => it.kind)).toEqual(["tools"]);
    expect(ended.unknown).toEqual([
      { kind: "unparsable", count: 1, sample: result.slice(0, 200) },
    ]);
  });

  it("reads a line whose image body Bay replaced by a placeholder as an image, with no unknown line (#Q4455)", ({
    expect,
  }) => {
    const use = JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }],
      },
    });
    const result = JSON.stringify({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "t1",
            content: [
              {
                type: "image",
                source: {
                  type: "base64",
                  media_type: "image/png",
                  data: "[image/png, 855 KB]",
                },
              },
            ],
          },
        ],
      },
      tool_use_result: {
        type: "image",
        file: { base64: "[image/png, 855 KB]", type: "image/png" },
      },
    });
    const out = AgentTranscript.parse(`${use}\n${result}\n`, "claude");
    const [tools] = out.entries;
    expect(tools?.kind === "tools" && tools.tools[0]?.result).toBe("[image]");
    expect(out.unknown).toBeUndefined();
  });

  it("reads a log the same with or without the tool_use_result copy Bay drops before spooling (#Q4559)", ({
    expect,
  }) => {
    const use = JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "Bash",
            input: { command: "ls" },
          },
        ],
      },
    });
    const result = {
      type: "user",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "a.ts\nb.ts" },
        ],
      },
    };
    const withCopy = JSON.stringify({
      ...result,
      tool_use_result: { stdout: "a.ts\nb.ts", stderr: "", interrupted: false },
    });
    const spooled = AgentTranscript.parse(
      `${use}\n${JSON.stringify(result)}\n`,
      "claude",
    );
    expect(spooled).toEqual(
      AgentTranscript.parse(`${use}\n${withCopy}\n`, "claude"),
    );
    expect(spooled.unknown).toBeUndefined();
  });

  it("reads the messages a member sent a running job as message entries, after the prompt it replays first (#Q4456)", ({
    expect,
  }) => {
    const user = (content: unknown) =>
      JSON.stringify({ type: "user", message: { role: "user", content } });
    const log = [
      user("Triage the inbox."),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [{ type: "text", text: "Waiting on the watcher." }],
        },
      }),
      user("Wake up."),
      user([{ type: "text", text: "Read the state yourself." }]),
      // Claude Code's own user lines are no member's message.
      JSON.stringify({
        type: "user",
        isMeta: true,
        message: { role: "user", content: "Skill text." },
      }),
      "",
    ].join("\n");
    const out = AgentTranscript.parse(log, "claude");
    expect(out.entries).toEqual([
      { kind: "text", text: "Waiting on the watcher." },
      { kind: "message", text: "Wake up." },
      { kind: "message", text: "Read the state yourself." },
    ]);
    expect(out.unknown).toBeUndefined();
  });

  it("drops tool_progress heartbeats silently, and counts a repeated unknown kind once, with its first line as the sample (#Q4296)", ({
    expect,
  }) => {
    const heartbeat = (seconds: number) =>
      JSON.stringify({
        type: "tool_progress",
        tool_name: "Bash",
        elapsed_time_seconds: seconds,
        heartbeat: true,
      });
    const odd = (n: number) => JSON.stringify({ type: "odd_event", n });
    const out = AgentTranscript.parse(
      [heartbeat(30), odd(1), heartbeat(60), odd(2), "[1,2]", ""].join("\n"),
      "claude",
    );
    expect(out.entries).toEqual([]);
    expect(out.hidden).toBe(2);
    expect(out.unknown).toEqual([
      { kind: "odd_event", count: 2, sample: odd(1) },
      { kind: "not-an-object", count: 1, sample: "[1,2]" },
    ]);
  });

  it("hides Claude Code's command_lifecycle frames, a queued message's delivery, without counting them as unknown (#Q4548)", ({
    expect,
  }) => {
    const frame = (state: string) =>
      JSON.stringify({
        type: "command_lifecycle",
        command_uuid: "6f1c2d9e-0b7a-4c55-9f43-2a1d8e7b3c10",
        state,
        uuid: "0d3e6a1f-5b2c-4e8d-a7f9-1c4b2e6d8a30",
        session_id: "b1e2c3d4-0000-4000-8000-000000000001",
      });
    const user = (content: string) =>
      JSON.stringify({ type: "user", message: { role: "user", content } });
    const out = AgentTranscript.parse(
      [
        // The prompt the run replays first, then a member's message to the
        // running job, delivered between its lifecycle frames.
        user("Triage the inbox."),
        frame("queued"),
        frame("started"),
        user("Wake up."),
        frame("completed"),
        "",
      ].join("\n"),
      "claude",
    );
    expect(out.entries).toEqual([{ kind: "message", text: "Wake up." }]);
    expect(out.hidden).toBe(3);
    expect(out.unknown).toBeUndefined();
  });

  it("reads a poked Copilot ACP run: the session, the poke, the tool calls, the reply and the usage (#Q4648)", ({
    expect,
  }) => {
    // Recorded on Copilot CLI 1.0.117 (#Q4645): a `sleep 12` the poke
    // interrupted, run again, then Lore's `ping`.
    const out = AgentTranscript.parse(
      log("copilot-acp-poked.jsonl"),
      "copilot",
    );
    expect(out.parsed).toBe(true);
    expect(out.unknown).toBeUndefined();
    expect(out.entries.map((it) => it.kind)).toEqual([
      "session",
      "tools",
      "message",
      "text",
      "tools",
      "text",
    ]);
    expect(out.entries[0]).toEqual({
      kind: "session",
      cwd: "/home/bay-agent/bay-jobs/acme/triage",
    });
    const first = out.entries[1];
    expect(first?.kind === "tools" && first.tools).toEqual([
      expect.objectContaining({
        name: "sleep 12 && echo first-done",
        state: "failed",
        result: "Interrupted",
      }),
    ]);
    expect(out.entries[2]).toEqual({
      kind: "message",
      text: "Poke: when you give your final reply, end it with the word BANANA.",
    });
    expect(out.entries[3]).toEqual({
      kind: "text",
      text: "Info: Operation cancelled by user",
    });
    const again = out.entries[4];
    expect(again?.kind === "tools" && again.tools).toEqual([
      expect.objectContaining({
        name: "sleep 12 && echo first-done",
        state: "done",
        result: expect.stringContaining("first-done"),
      }),
      expect.objectContaining({
        name: "lore-ping",
        state: "done",
        result: "pong",
      }),
    ]);
    expect(out.entries[5]).toEqual({
      kind: "text",
      text: "The command returned `first-done`; Lore returned `pong`. BANANA",
    });
    expect(out.totals).toEqual({ inputTokens: 63038, outputTokens: 164 });
  });

  it("keeps a poke's cancel notice apart from the next turn's reply, and never takes Bay's own refusal for the run's error (#Q4648)", ({
    expect,
  }) => {
    const update = (text: string) =>
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        },
      });
    const out = AgentTranscript.parse(
      [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "session/prompt",
          params: { prompt: [{ type: "text", text: "Go." }] },
        }),
        update("Working"),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "session/prompt",
          params: { prompt: [{ type: "text", text: "Stop and summarise." }] },
        }),
        update("Info: Operation cancelled by user"),
        update("Summary."),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 101,
          error: {
            code: -32601,
            message:
              "bay answers no fs/read_text_file: a job runs with no person to ask",
          },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          result: {
            stopReason: "end_turn",
            usage: { inputTokens: 5, outputTokens: 1 },
          },
        }),
        "",
      ].join("\n"),
      "copilot",
    );
    expect(out.entries).toEqual([
      { kind: "text", text: "Working" },
      { kind: "message", text: "Stop and summarise." },
      { kind: "text", text: "Info: Operation cancelled by user" },
      { kind: "text", text: "Summary." },
    ]);
    expect(out.totals).toEqual({ inputTokens: 5, outputTokens: 1 });
  });

  it("keeps Copilot's Connectors warning on a line of its own, never in the reply (#Q5188)", ({
    expect,
  }) => {
    // The CLI sends it as a message chunk with no messageId; the model's
    // own text always carries one.
    const out = AgentTranscript.parse(
      log("copilot-acp-connectors.jsonl"),
      "copilot",
    );
    expect(out.unknown).toBeUndefined();
    expect(out.entries.filter((it) => it.kind === "text")).toEqual([
      {
        kind: "text",
        text: "Warning: Connected Connectors could not be loaded; existing local and self-hosted MCP servers remain available.",
      },
      { kind: "text", text: "Quest 402 is now landing." },
    ]);
    expect(
      AgentTranscript.acpNotice({
        content: {
          type: "text",
          text: "Warning: Connected Connectors could not be loaded.",
        },
        messageId: "m1",
      }),
    ).toBe(false);
  });

  it("leaves out a resumed Copilot session's replay, up to session/load's answer (#Q4649)", ({
    expect,
  }) => {
    const update = (sessionUpdate: string, text: string) =>
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: { sessionUpdate, content: { type: "text", text } },
        },
      });
    const out = AgentTranscript.parse(
      [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/load",
          params: { sessionId: "s-1", cwd: "/w/acme/triage", mcpServers: [] },
        }),
        update("user_message_chunk", "My name is Ada."),
        update("agent_message_chunk", "Hello Ada."),
        JSON.stringify({ jsonrpc: "2.0", id: 2, result: {} }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "session/prompt",
          params: { prompt: [{ type: "text", text: "What is my name?" }] },
        }),
        update("agent_message_chunk", "Ada."),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          result: {
            stopReason: "end_turn",
            usage: { inputTokens: 9, outputTokens: 2 },
          },
        }),
        "",
      ].join("\n"),
      "copilot",
    );
    expect(out.unknown).toBeUndefined();
    expect(out.entries).toEqual([
      { kind: "session", cwd: "/w/acme/triage" },
      { kind: "text", text: "Ada." },
    ]);
    expect(out.totals).toEqual({ inputTokens: 9, outputTokens: 2 });
  });

  it("reads a Copilot turn that could not run as the run's error (#Q4648)", ({
    expect,
  }) => {
    const out = AgentTranscript.parse(
      log("copilot-acp-error.jsonl"),
      "copilot",
    );
    expect(out.unknown).toBeUndefined();
    expect(out.totals).toEqual({
      error: 'Execution failed: Model "no-such-model" is not available.',
    });
  });

  it("shows every line as text for an agent CLI with no parser", ({
    expect,
  }) => {
    const out = AgentTranscript.parse(
      '{"type":"message"}\nplain\n',
      "gemini-cli",
    );
    expect(out.parsed).toBe(false);
    expect(out.entries).toEqual([
      { kind: "raw", line: '{"type":"message"}' },
      { kind: "raw", line: "plain" },
    ]);
  });

  it("reads a recorded Codex run: its model option, a steered poke and what its terminal printed (#Q6073)", ({
    expect,
  }) => {
    // Bay's own log of codex-acp 2.16.1, the model behind it a local fake.
    const text = log("codex-steer.jsonl");
    const out = AgentTranscript.parse(text, "codex");
    expect(out.unknown).toBeUndefined();
    expect(out.entries).toMatchObject([
      { kind: "session", model: "gpt-5.5" },
      {
        kind: "tools",
        tools: [{ id: "c1", state: "done", result: "SHELLRAN\n" }],
      },
      { kind: "message", text: "POKE" },
      { kind: "text", text: "Hello from fake 4" },
    ]);
    expect(out.totals).toEqual({ inputTokens: 200, outputTokens: 10 });

    // A poke the turn ended too soon to take is prompted again: shown once.
    const late = AgentTranscript.parse(
      text.replace(
        '"result":{"outcome":"injected"}}\n',
        '"result":{"outcome":"promptRequired"}}\n{"jsonrpc":"2.0","id":6,"method":"session/prompt","params":{"prompt":[{"type":"text","text":"POKE"}]}}\n',
      ),
      "codex",
    );
    expect(late.entries.filter((it) => it.kind === "message")).toEqual([
      { kind: "message", text: "POKE" },
    ]);
  });

  it("reads recorded Antigravity ACP streams: model from session/set_model, cached token folding, mid-turn poke, resume replay, zero unknown (#Q4878)", ({
    expect,
  }) => {
    const reply = AgentTranscript.parse(
      log("antigravity-reply.jsonl"),
      "antigravity",
    );
    expect(reply.parsed).toBe(true);
    expect(reply.unknown).toBeUndefined();
    expect(reply.entries).toEqual([
      {
        kind: "session",
        cwd: "/home/bay-agent/bay-jobs/acme/triage",
        model: "gemini-4-neon-low",
      },
      { kind: "text", text: "OK" },
    ]);
    // 2561 input + 8192 cachedRead = 10753; output 29 (thoughtTokens already inside).
    expect(reply.totals).toEqual({ inputTokens: 10753, outputTokens: 29 });
    expect(
      AgentTranscript.sessionModel(
        log("antigravity-reply.jsonl"),
        "antigravity",
      ),
    ).toBe("gemini-4-neon-low");

    const midturn = AgentTranscript.parse(
      log("antigravity-midturn.jsonl"),
      "antigravity",
    );
    expect(midturn.unknown).toBeUndefined();
    expect(midturn.entries.map((it) => it.kind)).toEqual([
      "session",
      "tools",
      "message",
      "text",
    ]);
    const toolEntry = midturn.entries[1];
    expect(toolEntry?.kind === "tools" && toolEntry.tools[0]).toMatchObject({
      name: "sleep 8 && echo first-done",
      state: "done",
      result: expect.stringContaining("first-done"),
    });
    expect(midturn.entries[2]).toEqual({
      kind: "message",
      text: "End your reply with the single word BANANA.",
    });
    expect(midturn.totals).toEqual({ inputTokens: 10980, outputTokens: 64 });

    const resumed = AgentTranscript.parse(
      log("antigravity-resume.jsonl"),
      "antigravity",
    );
    expect(resumed.unknown).toBeUndefined();
    expect(resumed.entries).toEqual([
      {
        kind: "session",
        cwd: "/home/bay-agent/bay-jobs/acme/triage",
        model: "gemini-4-neon-low",
      },
      { kind: "text", text: "ALBATROSS" },
    ]);
    expect(resumed.totals).toEqual({ inputTokens: 10997, outputTokens: 40 });

    // A tool interrupted at turn 1's end that finishes later with no output
    // clears the synthetic "Interrupted" result instead of keeping it on a
    // completed tool (#Q4878).
    const emptyComplete = AgentTranscript.parse(
      [
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-1",
              title: "touch done",
              status: "in_progress",
            },
          },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { stopReason: "end_turn" },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tc-1",
              status: "completed",
            },
          },
        }),
      ].join("\n"),
      "antigravity",
    );
    const tcEntry = emptyComplete.entries[0];
    expect(tcEntry?.kind === "tools" && tcEntry.tools[0]).toEqual({
      id: "tc-1",
      name: "touch done",
      kind: "other",
      input: "{}",
      state: "done",
    });
  });

  it("reads the model the agent CLI reported at its start, for a run that named none (#Q4304)", ({
    expect,
  }) => {
    const log = [
      "warming up",
      JSON.stringify({ type: "system", subtype: "init", model: "m-default" }),
      JSON.stringify({ type: "assistant", message: { content: [] } }),
    ].join("\n");
    expect(AgentTranscript.sessionModel(log, "claude")).toBe("m-default");
    expect(AgentTranscript.sessionModel(log)).toBe("m-default");
    expect(AgentTranscript.sessionModel("no init here\n", "claude")).toBe(
      undefined,
    );
    expect(AgentTranscript.sessionModel(log, "copilot")).toBe(undefined);
  });

  it("scans unknown lines asynchronously with the same result as parse for claude and acp (#Q5373)", async ({
    expect,
  }) => {
    const claudeLog = [
      JSON.stringify({ type: "system", subtype: "init", model: "opus" }),
      JSON.stringify({ type: "tool_progress", elapsed: 30 }),
      JSON.stringify({ type: "bay_progress", v: 1, run: "r", kind: "tests" }),
      JSON.stringify({ type: "mystery_event", n: 1 }),
      JSON.stringify({ type: "mystery_event", n: 2 }),
      JSON.stringify({}),
      "42",
      "not json at all",
      '{"type":"assistant","truncated',
    ].join("\n");

    let yields = 0;
    const claudeUnknown = await AgentTranscript.unknownIn(claudeLog, "claude", {
      yieldEveryBytes: 64,
      yield: async () => {
        yields += 1;
      },
    });
    expect(yields).toBeGreaterThan(1);
    expect(claudeUnknown).toEqual(
      AgentTranscript.parse(claudeLog, "claude").unknown ?? [],
    );
    expect(claudeUnknown.map((it) => it.kind)).not.toContain("bay_progress");

    const acpLog = `${[
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/load" }),
      // Unknown update during replay is hidden, never reported.
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { update: { sessionUpdate: "future_replay_kind" } },
      }),
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { update: { sessionUpdate: "agent_thought_chunk" } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { update: { sessionUpdate: "future_live_kind" } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { update: {} },
      }),
      "[1,2,3]",
      "bad line",
    ].join("\n")}\n`;

    const acpUnknown = await AgentTranscript.unknownIn(acpLog, "copilot", {
      yieldEveryBytes: 128,
    });
    expect(acpUnknown).toEqual(
      AgentTranscript.parse(acpLog, "copilot").unknown ?? [],
    );

    expect(await AgentTranscript.unknownIn(claudeLog, "unknown-cli")).toEqual(
      [],
    );

    // An arriving log (no trailing newline) with thousands of unparsable lines
    // and trailing whitespace stays O(N) and matches parse().unknown.
    const rawDump = `${"plain error line\n".repeat(2000)}partial-line\n   `;
    expect(await AgentTranscript.unknownIn(rawDump, "claude")).toEqual(
      AgentTranscript.parse(rawDump, "claude").unknown ?? [],
    );
  });

  it("records Antigravity CLI error banners (e.g. NOT_FOUND 404) on end_turn as totals.error (#Q5439)", ({
    expect,
  }) => {
    const banner = "⚠ NOT_FOUND (code 404): Requested entity was not found.";
    const acpLog = `${[
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: banner },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 8000, outputTokens: 120 },
        },
      }),
    ].join("\n")}\n`;

    const parsed = AgentTranscript.parse(acpLog, "antigravity");
    expect(parsed.totals?.error).toBe(banner);
    expect(parsed.unknown).toBeUndefined();
    expect(AgentTranscript.acpErrorBanner(banner)).toBe(banner);
    expect(
      AgentTranscript.acpErrorBanner("Fixed the 404 error banner bug."),
    ).toBeUndefined();

    // Structured error result even when stopReason is absent.
    const noStopReason = `${JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      result: { isError: true, error: "NOT_FOUND" },
    })}\n`;
    expect(AgentTranscript.parse(noStopReason, "antigravity").totals).toEqual({
      error: "NOT_FOUND",
    });
  });

  it("recognizes HostJobService.gapLine and ignores gap-split JSON fragments without hiding real unparsable lines (#Q5428)", async ({
    expect,
  }) => {
    const gap =
      "[lore] 2.6 MB left out: past its cap, the log keeps a run's start and its latest part";

    // Claude truncated log with mid-JSON cut on both sides of the gap.
    const claudeTruncated = `${[
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "before gap" }] },
      }),
      '{"type":"assistant","message":{"content":[{"type":"text","tex',
      gap,
      't":"cut"}]}}',
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "after gap" }] },
      }),
    ].join("\n")}\n`;

    const claudeParsed = AgentTranscript.parse(claudeTruncated, "claude");
    expect(claudeParsed.unknown).toBeUndefined();
    expect(claudeParsed.hidden).toBe(2);
    expect(claudeParsed.entries).toEqual([
      { kind: "text", text: "before gap" },
      { kind: "limit", text: gap },
      { kind: "text", text: "after gap" },
    ]);
    expect(await AgentTranscript.unknownIn(claudeTruncated, "claude")).toEqual(
      [],
    );

    // ACP truncated log with mid-JSON cut on both sides of the gap.
    const acpTruncated = `${[
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "first part" },
          },
        },
      }),
      '{"jsonrpc":"2.0","method":"session/update","params":{"upda',
      gap,
      'te":{"sessionUpdate":"agent_message_chunk"}}}',
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "final part" },
          },
        },
      }),
    ].join("\n")}\n`;

    const acpParsed = AgentTranscript.parse(acpTruncated, "antigravity");
    expect(acpParsed.unknown).toBeUndefined();
    expect(acpParsed.hidden).toBe(2);
    expect(acpParsed.entries).toEqual([
      { kind: "text", text: "first part" },
      { kind: "limit", text: gap },
      { kind: "text", text: "final part" },
    ]);
    expect(
      await AgentTranscript.unknownIn(acpTruncated, "antigravity"),
    ).toEqual([]);

    // Genuine unparsable lines away from the gap are still reported in both parse and unknownIn.
    const withGarbage = `${[
      "not json at start",
      claudeTruncated.trimEnd(),
      "still broken later",
    ].join("\n")}\n`;
    const parsedGarbage = AgentTranscript.parse(withGarbage, "claude");
    expect(parsedGarbage.unknown).toEqual([
      { kind: "unparsable", count: 2, sample: "not json at start" },
    ]);
    expect(await AgentTranscript.unknownIn(withGarbage, "claude")).toEqual(
      parsedGarbage.unknown,
    );

    // Resumed ACP session whose session/load reply was dropped inside the gap:
    // post-gap session/update messages must still render and unknown updates
    // must still be reported (replaying resets across the gap).
    const resumedGap = `${[
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/load",
        params: { sessionId: "s-1", cwd: "/w/acme/triage", mcpServers: [] },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "replayed before gap" },
          },
        },
      }),
      gap,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "live after gap" },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: { sessionUpdate: "future_update_after_gap" },
        },
      }),
    ].join("\n")}\n`;
    const parsedResumed = AgentTranscript.parse(resumedGap, "antigravity");
    expect(parsedResumed.entries).toEqual([
      { kind: "session", cwd: "/w/acme/triage" },
      { kind: "limit", text: gap },
      { kind: "text", text: "live after gap" },
    ]);
    expect(parsedResumed.unknown).toEqual([
      {
        kind: "future_update_after_gap",
        count: 1,
        sample:
          '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"future_update_after_gap"}}}',
      },
    ]);
    expect(await AgentTranscript.unknownIn(resumedGap, "antigravity")).toEqual(
      parsedResumed.unknown,
    );
  });
});
