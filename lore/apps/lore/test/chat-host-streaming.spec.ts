import {
  BotController,
  BotRunner,
  ChatAssistantController,
  ChatCredentials,
  ChatHostSessions,
  ChatLive,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import type { ChatServerFrame } from "@lore/chat/schemas";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { setTestRunners } from "@lore/core/testing/machines";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Host-backed chat streaming & tool trace (#E202, #Q4894): incremental
 * stdout parsing across chunked/split frames, `mcp__lore__` prefix stripping,
 * Lore `#Q12` & host-tool detail summaries, throttled live `ChatLive` frames,
 * ignoring replayed/meta/synthetic user lines, Copilot ACP tool calls, and
 * reload parity.
 */
describe("host-backed chat streaming (#Q4894)", () => {
  let w: AutomationWorld;
  let generalRoomId: string;
  let frames: ChatServerFrame[];

  beforeEach(async () => {
    frames = [];
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-host-streaming-0123456789",
    });
    // Record live frames emitted to the room while keeping real DB behavior.
    const live = w.alepha.inject(ChatLive);
    const originalSend = live.send.bind(live);
    live.send = async (userIds, frame) => {
      frames.push(frame);
      await originalSend(userIds, frame);
    };

    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2",
          messages: true,
        },
        {
          name: "copilot",
          kind: "agent",
          found: true,
          version: "1",
          messages: true,
        },
      ],
    });
    const rooms = await w.alepha
      .inject(ChatRoomController)
      .listChatRooms.fetch(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      );
    generalRoomId = rooms.data.items.find((it) => it.name === "general")!.id;
  });

  afterEach(async () => {
    await w.stop();
  });

  const addAccount = (
    name: string,
    kind: "subscription" | "api_key" | "github_token" = "subscription",
  ) =>
    w.alepha
      .inject(AgentAccountService)
      .create(
        w.projectId,
        { name, kind, secret: "secret-token-value-1234" },
        w.owner,
      );

  const sendMessage = async (body: string) => {
    const res = await w.alepha
      .inject(ChatMessageController)
      .sendChatMessage.fetch(
        {
          params: { projectId: w.projectId, roomId: generalRoomId },
          body: { body },
        },
        { user: w.owner },
      );
    await w.alepha.inject(BotRunner).settled();
    return res.data;
  };

  const pushRaw = async (
    jobId: string,
    chunk: string,
    offset: number,
  ): Promise<number> => {
    const job = await w.repos.jobs.getById(jobId);
    const machine = await w.repos.machines.getById(job.machineId!);
    await w.alepha.inject(HostJobService).appendLog(machine, {
      type: "log",
      id: job.commandId!,
      stream: "stdout",
      offset,
      data: chunk,
    });
    await w.alepha.inject(ChatHostSessions).settled();
    return offset + Buffer.byteLength(chunk, "utf8");
  };

  it("streams Claude text deltas and tool trace (stripping mcp__lore__ and summarizing #Q/host tools), ignores replayed/meta user lines, and keeps reload parity across split frames", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    await sendMessage("@lore check auth and file a quest");

    const session = (
      await w.repos.chatSessions.findMany({
        where: { roomId: { eq: generalRoomId } },
      })
    )[0]!;
    const jobId = session.jobId!;
    const answerId = session.activeAnswerId!;
    const dt = w.alepha.inject(DateTimeProvider);

    // 1. Replayed user line + meta/synthetic events must NEVER appear as agent output.
    let offset = 0;
    const ignoredLines = [
      JSON.stringify({
        type: "user",
        message: { role: "user", content: "@lore check auth and file a quest" },
      }),
      JSON.stringify({
        type: "assistant",
        isSynthetic: true,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "SYNTHETIC_SHOULD_NOT_APPEAR" }],
        },
      }),
      JSON.stringify({
        type: "assistant",
        isMeta: true,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "META_SHOULD_NOT_APPEAR" }],
        },
      }),
    ].join("\n");
    offset = await pushRaw(jobId, `${ignoredLines}\n`, offset);
    const afterIgnored = await w.repos.chatMessages.getById(answerId);
    expect(afterIgnored.body).toBe("");
    expect(afterIgnored.agentRun?.tools).toBeUndefined();

    // 2. Tool call `Read` (host tool) + `mcp__lore__quest_create` split across frames.
    const toolUseLine = JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "tu_read",
            name: "Read",
            input: { file_path: "src/auth.ts" },
          },
          {
            type: "tool_use",
            id: "tu_quest",
            name: "mcp__lore__quest_create",
            input: { title: "Fix auth" },
          },
        ],
      },
    });
    // Split the JSON line right down the middle across two frames!
    const half = Math.floor(toolUseLine.length / 2);
    offset = await pushRaw(jobId, toolUseLine.slice(0, half), offset);
    // Partial line hasn't terminated with \n yet: nothing lost, nothing misparsed.
    expect(
      (await w.repos.chatMessages.getById(answerId)).agentRun?.tools,
    ).toBeUndefined();

    offset = await pushRaw(jobId, `${toolUseLine.slice(half)}\n`, offset);
    const afterToolStart = await w.repos.chatMessages.getById(answerId);
    expect(afterToolStart.agentRun?.tools).toMatchObject([
      {
        id: "tu_read",
        name: "Read",
        kind: "read",
        state: "running",
        summary: "src/auth.ts",
        target: "src/auth.ts",
      },
      {
        id: "tu_quest",
        name: "quest_create",
        kind: "mcp",
        state: "running",
      },
    ]);

    // 3. Tool results arrive inside a `type: "user"` event -> tools transition to done + `#Q42` summary!
    const toolResultsLine = `${JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "tu_read",
            content: "export const ok = true;",
          },
          {
            type: "tool_result",
            tool_use_id: "tu_quest",
            content: [
              {
                type: "text",
                text: JSON.stringify({ shortId: 42, title: "Fix auth" }),
              },
            ],
          },
        ],
      },
    })}\n`;
    offset = await pushRaw(jobId, toolResultsLine, offset);
    const afterToolDone = await w.repos.chatMessages.getById(answerId);
    expect(afterToolDone.agentRun?.tools).toMatchObject([
      {
        id: "tu_read",
        name: "Read",
        kind: "read",
        state: "done",
        summary: "src/auth.ts",
        target: "src/auth.ts",
        preview: "export const ok = true;",
      },
      {
        id: "tu_quest",
        name: "quest_create",
        kind: "mcp",
        state: "done",
        summary: "#Q42",
      },
    ]);

    // 4. First text delta flushes immediately over ChatLive + persists to DB (reload mid-answer sees it!).
    frames.length = 0;
    const delta1 = `${JSON.stringify({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "Checked auth " },
      },
    })}\n`;
    offset = await pushRaw(jobId, delta1, offset);
    const midReload = await w.alepha
      .inject(ChatMessageController)
      .listChatMessages.fetch(
        {
          params: { projectId: w.projectId, roomId: generalRoomId },
          query: {},
        },
        { user: w.owner },
      );
    const midAnswer = midReload.data.items.find((it) => it.id === answerId)!;
    expect(midAnswer.body).toBe("Checked auth");
    expect(midAnswer.agentRun?.status).toBe("running");
    expect(
      frames.some(
        (frame) =>
          frame.type === "message.updated" && frame.message.id === answerId,
      ),
    ).toBe(true);

    // 5. Second text delta after FLUSH_MS advances live text without dropping trailing space!
    await dt.travel([ChatHostSessions.FLUSH_MS + 50, "milliseconds"]);
    frames.length = 0;
    const delta2 = `${JSON.stringify({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "and filed #Q42." },
      },
    })}\n`;
    offset = await pushRaw(jobId, delta2, offset);
    expect((await w.repos.chatMessages.getById(answerId)).body).toBe(
      "Checked auth and filed #Q42.",
    );

    // 6. Final `result` line sets exact final text, marks status done, and reload matches streamed output.
    const resultLine = `${JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Checked auth and filed #Q42.",
    })}\n`;
    offset = await pushRaw(jobId, resultLine, offset);

    const finalReload = await w.alepha
      .inject(ChatMessageController)
      .listChatMessages.fetch(
        {
          params: { projectId: w.projectId, roomId: generalRoomId },
          query: {},
        },
        { user: w.owner },
      );
    const finalAnswer = finalReload.data.items.find(
      (it) => it.id === answerId,
    )!;
    expect(finalAnswer.body).toBe("Checked auth and filed #Q42.");
    expect(finalAnswer.agentRun).toMatchObject({
      status: "done",
      jobId,
      tools: [
        { name: "Read", state: "done", summary: "src/auth.ts" },
        { name: "quest_create", state: "done", summary: "#Q42" },
      ],
    });
    expect(finalAnswer.body).not.toContain("SYNTHETIC_SHOULD_NOT_APPEAR");
    expect(finalAnswer.body).not.toContain("META_SHOULD_NOT_APPEAR");

    // 7. Second turn on the same live job streams independently with fresh tool trace!
    await sendMessage("@lore second turn");
    const session2 = await w.repos.chatSessions.getById(session.id);
    const answer2Id = session2.activeAnswerId!;
    expect(session2.jobId).toBe(jobId);
    const turn2Lines = `${[
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Second turn streamed." },
        },
      }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Second turn streamed.",
      }),
    ].join("\n")}\n`;
    await pushRaw(jobId, turn2Lines, offset);
    const answer2 = await w.repos.chatMessages.getById(answer2Id);
    expect(answer2.body).toBe("Second turn streamed.");
    expect(answer2.agentRun?.status).toBe("done");
    expect(answer2.agentRun?.tools).toBeUndefined();
  });

  it("streams Copilot ACP tool calls and agent_message_chunk deltas while ignoring echoed prompts", async ({
    expect,
  }) => {
    const copilot = await addAccount("copilot-main", "github_token");
    await w.alepha.inject(BotController).createBot.fetch(
      {
        params: { projectId: w.projectId },
        body: { name: "Copi", agentAccount: copilot.name },
      },
      { user: w.owner },
    );

    await sendMessage("@copi inspect quests");
    const session = (
      await w.repos.chatSessions.findMany({
        where: { roomId: { eq: generalRoomId } },
      })
    )[0]!;
    const jobId = session.jobId!;
    const answerId = session.activeAnswerId!;

    let offset = 0;
    const acpLines = `${[
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: {
          sessionId: session.sessionId,
          prompt: [{ type: "text", text: "@copi inspect quests" }],
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc1",
            toolName: "mcp__lore__quest_create",
            status: "in_progress",
            rawInput: { title: "Copilot quest" },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc1",
            status: "completed",
            rawOutput: { shortId: 77 },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Created #Q77." },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        result: { stopReason: "end_turn" },
      }),
    ].join("\n")}\n`;
    offset = await pushRaw(jobId, acpLines, offset);
    expect(offset).toBeGreaterThan(0);

    const ans = await w.repos.chatMessages.getById(answerId);
    expect(ans.body).toBe("Created #Q77.");
    expect(ans.agentRun).toMatchObject({
      status: "done",
      jobId,
      tools: [{ name: "quest_create", state: "done", summary: "#Q77" }],
    });
  });

  /**
   * A turn that writes, calls, writes, calls, writes, as Claude Code
   * streams it: its `result` is the last text alone.
   */
  const narratedTurn = () => {
    const text = (value: string) => ({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: value }] },
    });
    const call = (id: string) => ({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id, name: "mcp__lore__card_show", input: {} },
        ],
      },
    });
    const done = (id: string, index: number) => ({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: JSON.stringify({ shown: true, index, message: "Shown." }),
          },
        ],
      },
    });
    const lines = (events: object[]) =>
      `${events.map((it) => JSON.stringify(it)).join("\n")}\n`;
    return {
      first: lines([text("First."), call("c1"), done("c1", 0), text("Then.")]),
      last: lines([
        call("c2"),
        done("c2", 1),
        text("Done."),
        { type: "result", subtype: "success", result: "Done." },
      ]),
    };
  };

  it("keeps a personal conversation's narration and each step's place in it, live and once done, restarted midway or not (#Q5914)", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    for (const restart of [false, true]) {
      const sent = await w.alepha
        .inject(ChatAssistantController)
        .sendAssistantMessage.run(
          { params: { projectId: w.projectId }, body: { body: "plan it" } },
          { user: w.owner },
        );
      const [session] = await w.repos.chatSessions.findMany({
        where: { roomId: { eq: sent.roomId } },
      });
      const turn = narratedTurn();
      const offset = await pushRaw(session!.jobId!, turn.first, 0);
      const live = await w.repos.chatMessages.getById(sent.answer!.id);
      expect(live.body).toBe("First.\n\nThen.");
      expect(live.agentRun?.tools).toMatchObject([
        { name: "card_show", state: "done", at: 6, cardIndex: 0 },
      ]);

      if (restart) {
        // Another replica takes the rest: nothing in its memory.
        (
          w.alepha.inject(ChatHostSessions) as unknown as {
            turns: Map<string, unknown>;
          }
        ).turns.clear();
      }
      await pushRaw(session!.jobId!, turn.last, offset);
      const done = await w.repos.chatMessages.getById(sent.answer!.id);
      expect(done.agentRun?.status).toBe("done");
      expect(done.body).toBe("First.\n\nThen.\n\nDone.");
      expect(done.agentRun?.tools?.map((it) => [it.at, it.cardIndex])).toEqual([
        [6, 0],
        [13, 1],
      ]);
    }
  });

  it("keeps every word of a turn whose replica restarts between two flushes, before and after a step (#Q5996)", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    // Paused: no 400 ms goes by, so only a turn's first text and its steps
    // are stored as they come.
    w.alepha.inject(DateTimeProvider).pause();
    const sent = await w.alepha
      .inject(ChatAssistantController)
      .sendAssistantMessage.run(
        { params: { projectId: w.projectId }, body: { body: "plan it" } },
        { user: w.owner },
      );
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: sent.roomId } },
    });
    const lines = (...events: object[]) =>
      `${events.map((it) => JSON.stringify(it)).join("\n")}\n`;
    const delta = (text: string) => ({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text },
      },
    });
    const whole = (block: object) => ({
      type: "assistant",
      message: { role: "assistant", content: [block] },
    });
    const restart = () =>
      (
        w.alepha.inject(ChatHostSessions) as unknown as {
          turns: Map<string, unknown>;
        }
      ).turns.clear();
    let offset = 0;
    const push = async (...events: object[]) => {
      offset = await pushRaw(session!.jobId!, lines(...events), offset);
      return w.repos.chatMessages.getById(sent.answer!.id);
    };

    await push({ type: "system", subtype: "init", model: "claude-sonnet-5-5" });
    // The space it ends with is no part of the stored body.
    expect((await push(delta("Looking "))).body).toBe("Looking");
    // Read, and not stored: the throttle holds it.
    expect((await push(delta("into the"))).body).toBe("Looking");
    restart();
    await push(delta(" quests."));
    const first = "Looking into the quests.";
    const called = await push(
      whole({ type: "text", text: first }),
      whole({
        type: "tool_use",
        id: "t1",
        name: "mcp__lore__quest_list",
        input: {},
      }),
    );
    expect(called.body).toBe(first);
    expect(called.agentRun?.tools).toMatchObject([{ at: first.length }]);

    await push(delta("Two are"));
    await push(delta(" open,"));
    restart();
    await push(delta(" one"));
    await push(delta(" is late."));
    restart();
    await push(
      whole({ type: "text", text: "Two are open, one is late." }),
      whole({
        type: "tool_use",
        id: "t2",
        name: "mcp__lore__quest_get",
        input: {},
      }),
    );
    const done = await push(delta("Done."), {
      type: "result",
      subtype: "success",
      result: "Done.",
    });

    const second = `${first}\n\nTwo are open, one is late.`;
    expect(done.body).toBe(`${second}\n\nDone.`);
    expect(done.agentRun?.tools?.map((it) => it.at)).toEqual([
      first.length,
      second.length,
    ]);
    expect(done.agentRun?.status).toBe("done");
    expect(done.agentRun?.logged).toBeUndefined();
  });

  it("reads again what another replica stored, not what it held before (#Q5996)", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    const sent = await w.alepha
      .inject(ChatAssistantController)
      .sendAssistantMessage.run(
        { params: { projectId: w.projectId }, body: { body: "plan it" } },
        { user: w.owner },
      );
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: sent.roomId } },
    });
    const sessions = w.alepha.inject(ChatHostSessions) as unknown as {
      turns: Map<string, unknown>;
    };
    const line = (text: string) =>
      `${JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } })}\n`;

    let offset = await pushRaw(session!.jobId!, line("One"), 0);
    const held = structuredClone(sessions.turns.get(sent.answer!.id)) as object;
    sessions.turns.clear();
    offset = await pushRaw(session!.jobId!, line(" two"), offset);
    // Back on the first replica, which never saw " two".
    sessions.turns.set(sent.answer!.id, held);
    offset = await pushRaw(session!.jobId!, line(" three"), offset);
    const answer = await w.repos.chatMessages.getById(sent.answer!.id);
    expect(answer.body).toBe("One two three");

    // Nor what a decision prepared here, before another replica read on.
    sessions.turns.set(sent.answer!.id, { ...held, logged: undefined });
    await pushRaw(session!.jobId!, line(" four"), offset);
    const last = await w.repos.chatMessages.getById(sent.answer!.id);
    expect(last.body).toBe("One two three four");
  });

  it("hides a credential the deltas cut without repeating the reply or moving a step (#Q5914)", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    const sent = await w.alepha
      .inject(ChatAssistantController)
      .sendAssistantMessage.run(
        { params: { projectId: w.projectId }, body: { body: "mint a key" } },
        { user: w.owner },
      );
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: sent.roomId } },
    });
    const secret = "sg_a-credential-long-enough-to-move-a-step-0123456789";
    await w.alepha.inject(ChatCredentials).hold(session!.sessionId!, [secret]);
    const delta = (text: string) => ({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text },
      },
    });
    const events = [
      delta(`Key: ${secret.slice(0, 20)}`),
      delta(`${secret.slice(20)}.`),
      {
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "c1", name: "quest_list", input: {} },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "c1", content: "ok" }],
        },
      },
      delta(`Keep ${secret.slice(0, 20)}`),
      delta(`${secret.slice(20)}.`),
      { type: "result", subtype: "success", result: `Keep ${secret}.` },
    ];
    await pushRaw(
      session!.jobId!,
      `${events.map((it) => JSON.stringify(it)).join("\n")}\n`,
      0,
    );
    const done = await w.repos.chatMessages.getById(sent.answer!.id);
    const first = "Key: [hidden credential].";
    expect(done.body).toBe(`${first}\n\nKeep [hidden credential].`);
    expect(done.agentRun?.tools?.map((it) => it.at)).toEqual([first.length]);
  });

  /**
   * A personal conversation's running turn, and what pushes Claude events
   * into it.
   */
  const personalTurn = async (
    body: { body?: string; attachments?: string[] } = { body: "look" },
  ) => {
    await addAccount("claude-main", "subscription");
    const sent = await w.alepha
      .inject(ChatAssistantController)
      .sendAssistantMessage.run(
        { params: { projectId: w.projectId }, body },
        { user: w.owner },
      );
    const session = (
      await w.repos.chatSessions.findMany({
        where: { roomId: { eq: sent.roomId } },
      })
    )[0]!;
    let offset = 0;
    return {
      session,
      answer: () => w.repos.chatMessages.getById(sent.answer!.id),
      push: async (...events: object[]) => {
        offset = await pushRaw(
          session.jobId!,
          `${events.map((it) => JSON.stringify(it)).join("\n")}\n`,
          offset,
        );
      },
    };
  };

  const delta = (text: string) => ({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "text_delta", text },
    },
  });

  const calling = (id: string) => ({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id, name: "quest_list", input: {} }],
    },
  });

  it("never puts a step inside a failed turn's note (#Q5914)", async ({
    expect,
  }) => {
    const turn = await personalTurn();
    await turn.push(delta("Looking"));
    await turn.push(delta(" into it now."), calling("c1"), {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      result: "boom",
    });
    const failed = await turn.answer();
    expect(failed.agentRun?.status).toBe("failed");
    const [written] = failed.body!.split("\n\n_");
    expect(failed.agentRun?.tools?.[0]?.at).toBe(written!.length);
  });

  it("starts a paragraph after a member's decision, on a replica that did not take it (#Q5914)", async ({
    expect,
  }) => {
    const turn = await personalTurn();
    const sessions = w.alepha.inject(ChatHostSessions) as unknown as {
      turns: Map<string, unknown>;
      deliverDecisionUnlocked: (...args: unknown[]) => Promise<void>;
    };
    await turn.push(delta("Let me."), calling("c1"), delta("Approve it."));
    const room = await w.repos.chatRooms.getById(turn.session.roomId);
    await sessions.deliverDecisionUnlocked(
      await w.repos.chatSessions.getById(turn.session.id),
      await turn.answer(),
      room,
      w.owner.id,
      "Denied.",
    );
    sessions.turns.clear();
    await turn.push(delta("Kept it."), {
      type: "result",
      subtype: "success",
      result: "Kept it.",
    });
    expect((await turn.answer()).body).toBe(
      "Let me.\n\nApprove it.\n\nKept it.",
    );
  });

  it("puts a step after the mark of a credential begun before it, and counts no leading blank (#Q5914)", async ({
    expect,
  }) => {
    const turn = await personalTurn();
    await w.alepha
      .inject(ChatCredentials)
      .hold(turn.session.sessionId!, ["sg_abcdefghijklmnopqrstuvwxyz"]);
    await turn.push(
      delta("\n\n\n\nKeys start with sg_abcdefghijkl"),
      calling("c1"),
    );
    const live = await turn.answer();
    expect(live.body).toBe("Keys start with [hidden credential]");
    expect(live.agentRun?.tools?.[0]?.at).toBe(live.body!.length);
  });

  const finished = (result: string) => ({
    type: "result",
    subtype: "success",
    result,
  });

  /**
   * What the sidebar and the history list, and what the open session's
   * header reads.
   */
  const titlesOf = async (roomId: string) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const list = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    const session = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId } },
      { user: w.owner },
    );
    return {
      listed: list.items.find((it) => it.id === roomId)?.title,
      header: session.title,
    };
  };

  const rename = (roomId: string, title: string | null) =>
    w.alepha.inject(ChatAssistantController).renameAssistantConversation.run(
      {
        params: { projectId: w.projectId, roomId },
        body: { title },
      },
      { user: w.owner },
    );

  it("titles a personal session from its first answer and never shows the tag (#Q5987)", async ({
    expect,
  }) => {
    const turn = await personalTurn({
      body: "hey, can you look at the login?",
    });
    const { roomId } = turn.session;
    const job = await w.repos.jobs.getById(turn.session.jobId!);
    expect(job.input.prompt).toContain("<session-title>");
    expect(await titlesOf(roomId)).toEqual({
      listed: "hey, can you look at the login?",
      header: undefined,
    });

    const dt = w.alepha.inject(DateTimeProvider);
    const pieces = [
      "The login works.",
      "\n\n<sess",
      "ion-title>Login",
      " page check</session-",
      "title>",
    ];
    for (const piece of pieces) {
      await turn.push(delta(piece));
      await dt.travel([ChatHostSessions.FLUSH_MS + 50, "milliseconds"]);
      expect((await turn.answer()).body).toBe("The login works.");
    }
    // The title is stored before the frame that ends the answer is sent, so
    // the page that reads the session again on it finds the title.
    await turn.push(finished(pieces.join("")));
    const done = await turn.answer();
    expect(done.agentRun?.status).toBe("done");
    expect(done.body).toBe("The login works.");
    expect(JSON.stringify(frames)).not.toContain("session-title");
    expect(await titlesOf(roomId)).toEqual({
      listed: "Login page check",
      header: "Login page check",
    });

    // The member's name wins, and clearing it gives the bot's back.
    expect(await rename(roomId, "Mine")).toMatchObject({ title: "Mine" });
    expect(await titlesOf(roomId)).toEqual({ listed: "Mine", header: "Mine" });
    expect(await rename(roomId, null)).toMatchObject({
      title: "Login page check",
    });
  });

  it("titles a session whose rest of the answer another replica reads, its steps in place (#Q5987)", async ({
    expect,
  }) => {
    const turn = await personalTurn();
    await turn.push(delta("Looking."), calling("c1"));
    (
      w.alepha.inject(ChatHostSessions) as unknown as {
        turns: Map<string, unknown>;
      }
    ).turns.clear();
    const last = "Found it.\n\n<session-title>Lost quest</session-title>";
    await turn.push(delta(last), calling("c2"), finished(last));
    const done = await turn.answer();
    expect(done.body).toBe("Looking.\n\nFound it.");
    expect(done.agentRun?.tools?.map((it) => it.at)).toEqual([
      "Looking.".length,
      done.body!.length,
    ]);
    expect((await titlesOf(turn.session.roomId)).listed).toBe("Lost quest");
  });

  it("titles a session opened with an image alone, from its answer when the bot gives no title (#Q5987)", async ({
    expect,
  }) => {
    const { data: image } = await w.alepha
      .inject(ChatMessageController)
      .uploadChatAttachment.fetch(
        {
          params: { projectId: w.projectId },
          body: {
            file: new File([new Uint8Array([0x89, 0x50])], "bug.png", {
              type: "image/png",
            }),
          },
        },
        { user: w.owner },
      );
    const turn = await personalTurn({ attachments: [image.id] });
    await turn.push(
      finished("## The **save** button is cut\n\nIt overflows its card."),
    );
    expect(await titlesOf(turn.session.roomId)).toEqual({
      listed: "The save button is cut",
      header: "The save button is cut",
    });
  });

  it("never replaces the title a member set during the first answer (#Q5987)", async ({
    expect,
  }) => {
    const turn = await personalTurn();
    const { roomId } = turn.session;
    await turn.push(delta("Looking."));
    await rename(roomId, "My own name");
    await turn.push(
      finished("Looking.\n\n<session-title>Bot name</session-title>"),
    );
    expect((await turn.answer()).body).toBe("Looking.");
    expect(await titlesOf(roomId)).toEqual({
      listed: "My own name",
      header: "My own name",
    });
  });

  it("asks a room's bot for no title and keeps the room without one (#Q5987)", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    await sendMessage("@lore plan it");
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: generalRoomId } },
    });
    const job = await w.repos.jobs.getById(session!.jobId!);
    expect(job.input.prompt).not.toContain("session-title");
    await pushRaw(
      session!.jobId!,
      `${JSON.stringify(finished("Planned."))}\n`,
      0,
    );
    const room = await w.repos.chatRooms.getById(generalRoomId);
    expect(room.generatedTitle).toBeUndefined();
  });

  it("keeps a room's answer its final reply alone, its steps without a place (#Q5914)", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    await sendMessage("@lore plan it");
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: generalRoomId } },
    });
    const turn = narratedTurn();
    await pushRaw(session!.jobId!, turn.first + turn.last, 0);
    const done = await w.repos.chatMessages.getById(session!.activeAnswerId!);
    expect(done.body).toBe("Done.");
    expect(done.agentRun?.tools?.map((it) => it.at)).toEqual([
      undefined,
      undefined,
    ]);
  });
});
