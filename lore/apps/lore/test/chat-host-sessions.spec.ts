import {
  BotController,
  BotRunner,
  ChatAssistantController,
  ChatHostSessions,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobController,
  HostJobService,
  ProjectCapabilityController,
  ProjectSecurityService,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import {
  AlephaError,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import type { UserAccountToken } from "alepha/security";
import { HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Host-backed chat sessions (#E202, #Q4893): `chat_sessions` lifecycle,
 * `chat-<sessionId>` workspace isolation, live `job-message` delivery, async
 * finishing-job fallback to `--resume`, turn completion via `host:job:log`
 * while keeping the job live, `host:job:ended` cleanup and failure links,
 * host/CLI reset, concurrent members, private-room job privacy, non-pokeable
 * chat lane, and no-engine notice.
 */
describe("host-backed chat sessions (#Q4893)", () => {
  let w: AutomationWorld;
  let generalRoomId: string;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-host-sessions-0123456789",
    });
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
    w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        name,
        kind,
        secret: "secret-token-value-1234",
      },
      w.owner,
    );

  const sendMessage = async (
    roomId: string,
    user: UserAccountToken,
    body: string,
  ) => {
    const res = await w.alepha
      .inject(ChatMessageController)
      .sendChatMessage.fetch(
        {
          params: { projectId: w.projectId, roomId },
          body: { body },
        },
        { user },
      );
    await w.alepha.inject(BotRunner).settled();
    return res.data;
  };

  const pushStdout = async (
    jobId: string,
    lines: unknown[],
    offsetStart = 0,
  ): Promise<number> => {
    const job = await w.repos.jobs.getById(jobId);
    const machine = await w.repos.machines.getById(job.machineId!);
    const chunk = `${lines.map((it) => JSON.stringify(it)).join("\n")}\n`;
    await w.alepha.inject(HostJobService).appendLog(machine, {
      type: "log",
      id: job.commandId!,
      stream: "stdout",
      offset: offsetStart,
      data: chunk,
    });
    await w.alepha.inject(ChatHostSessions).settled();
    return offsetStart + Buffer.byteLength(chunk, "utf8");
  };

  const endJob = async (
    jobId: string,
    status: "done" | "failed" = "done",
    reason?: string,
  ) => {
    const job = await w.repos.jobs.getById(jobId);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job.commandId!,
      status,
      ...(reason ? { reason } : {}),
    });
    await w.alepha.inject(ChatHostSessions).settled();
  };

  it("starts a chat-lane job, finalizes turns from stdout while keeping jobId live, reuses it via job-message, and falls back to --resume on finishing-job refusal", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");

    // Turn 1: fresh session -> starts chat-lane job with --session-id (no resume).
    await sendMessage(generalRoomId, w.owner, "@lore first question");

    const sessions1 = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: generalRoomId } },
    });
    expect(sessions1).toHaveLength(1);
    const s1 = sessions1[0]!;
    expect(s1.agentKey).toBe("lore");
    expect(s1.workspace).toBe(`chat-${s1.sessionId}`);
    expect(s1.workspace.length).toBeLessThanOrEqual(63);
    expect(s1.started).toBe(true);
    expect(s1.jobId).toBeTruthy();
    expect(s1.activeAnswerId).toBeTruthy();

    const job1 = await w.repos.jobs.getById(s1.jobId!);
    expect(job1.input.lane).toBe("chat");
    expect(job1.input.workspace).toBe(`chat-${s1.sessionId}`);
    expect(job1.input.source?.mode).toBe("none");
    expect(job1.input.session).toEqual({ id: s1.sessionId });
    expect(job1.startedBy).toBe(w.owner.id);
    expect(job1.status).toBe("running");

    // Busy guard: a second message from the same member while Turn 1 is in flight is refused.
    await sendMessage(generalRoomId, w.owner, "@lore too fast");
    const busyNotes = (
      await w.repos.chatMessages.findMany({
        where: { roomId: { eq: generalRoomId }, agent: { eq: "lore" } },
      })
    ).filter((it) => it.body.includes("still answering"));
    expect(busyNotes).toHaveLength(1);

    // Stream Turn 1 result via `host:job:log` -> answer finalizes `done`, job stays live!
    let offset = await pushStdout(job1.id, [
      { type: "system", subtype: "init", model: "claude-sonnet-5-5" },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "First reply from Bay.",
      },
    ]);

    const answer1 = await w.repos.chatMessages.getById(s1.activeAnswerId!);
    expect(answer1.body).toBe("First reply from Bay.");
    expect(answer1.agentRun).toMatchObject({
      status: "done",
      mentionerId: w.owner.id,
      jobId: job1.id,
    });

    const afterTurn1 = await w.repos.chatSessions.getById(s1.id);
    expect(afterTurn1.jobId).toBe(job1.id);
    expect(afterTurn1.activeAnswerId ?? undefined).toBeUndefined();
    expect(afterTurn1.logOffset).toBe(offset);

    // Turn 2: live job still running -> sends `job-message` instead of starting a new job!
    await sendMessage(generalRoomId, w.owner, "@lore follow up");
    const allJobsAfterTurn2 = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
    });
    expect(allJobsAfterTurn2).toHaveLength(1);

    const duringTurn2 = await w.repos.chatSessions.getById(s1.id);
    expect(duringTurn2.jobId).toBe(job1.id);
    expect(duringTurn2.pendingCommandId).toBeTruthy();
    expect(duringTurn2.activeAnswerId).toBeTruthy();

    // Stream Turn 2 result past `offset` -> second answer completes on the same live job.
    offset = await pushStdout(
      job1.id,
      [
        {
          type: "result",
          subtype: "success",
          is_error: false,
          result: "Second reply on same live session.",
        },
      ],
      offset,
    );
    const answer2 = await w.repos.chatMessages.getById(
      duringTurn2.activeAnswerId!,
    );
    expect(answer2.body).toBe("Second reply on same live session.");
    expect(answer2.agentRun?.status).toBe("done");

    // Turn 3: live job is finishing -> Bay acks `job-message` as `failed` -> automatic fallback to `--resume`!
    await sendMessage(generalRoomId, w.owner, "@lore third question");
    const duringTurn3 = await w.repos.chatSessions.getById(s1.id);
    expect(duringTurn3.pendingCommandId).toBeTruthy();
    await ackMachineCommand(w.alepha, w.machineId, {
      id: duringTurn3.pendingCommandId!,
      status: "failed",
      reason: "the job is finishing",
    });
    await w.alepha.inject(ChatHostSessions).settled();

    const resumedSession = await w.repos.chatSessions.getById(s1.id);
    expect(resumedSession.jobId).toBeTruthy();
    expect(resumedSession.jobId).not.toBe(job1.id);
    const job2 = await w.repos.jobs.getById(resumedSession.jobId!);
    expect(job2.input.lane).toBe("chat");
    expect(job2.input.workspace).toBe(`chat-${s1.sessionId}`);
    expect(job2.input.session).toEqual({ id: s1.sessionId, resume: true });
    expect(job2.input.prompt).toContain("third question");

    await pushStdout(job2.id, [
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Resumed reply after finishing-job fallback.",
      },
    ]);
    const answer3 = await w.repos.chatMessages.getById(
      duringTurn3.activeAnswerId!,
    );
    expect(answer3.body).toBe("Resumed reply after finishing-job fallback.");
    expect(answer3.agentRun).toMatchObject({ status: "done", jobId: job2.id });

    // Clean idle exit between turns clears `jobId`, and Turn 4 resumes seamlessly.
    await endJob(job2.id, "done");
    const afterIdleClose = await w.repos.chatSessions.getById(s1.id);
    expect(afterIdleClose.jobId ?? undefined).toBeUndefined();

    await sendMessage(generalRoomId, w.owner, "@lore after idle");
    const turn4Session = await w.repos.chatSessions.getById(s1.id);
    expect(turn4Session.jobId).toBeTruthy();
    const job3 = await w.repos.jobs.getById(turn4Session.jobId!);
    expect(job3.input.session).toEqual({ id: s1.sessionId, resume: true });

    // Crash mid-turn -> `host:job:ended` marks activeAnswerId failed with jobId link!
    await endJob(job3.id, "failed", "process crashed");
    const answer4 = await w.repos.chatMessages.getById(
      turn4Session.activeAnswerId!,
    );
    expect(answer4.agentRun).toMatchObject({
      status: "failed",
      jobId: job3.id,
    });
    expect(answer4.body).toContain("process crashed");
    const afterCrash = await w.repos.chatSessions.getById(s1.id);
    expect(afterCrash.jobId ?? undefined).toBeUndefined();
    expect(afterCrash.activeAnswerId ?? undefined).toBeUndefined();
  });

  it("supports Copilot ACP turns and resets session when host or CLI changes", async ({
    expect,
  }) => {
    const copilot = await addAccount("copilot-main", "github_token");
    const claude = await addAccount("claude-main", "subscription");

    const { data: bot } = await w.alepha.inject(BotController).createBot.fetch(
      {
        params: { projectId: w.projectId },
        body: {
          name: "Copi",
          agentAccount: copilot.name,
        },
      },
      { user: w.owner },
    );

    await sendMessage(generalRoomId, w.owner, "@copi hello acp");
    const s1 = (
      await w.repos.chatSessions.findMany({
        where: { agentKey: { eq: bot.id } },
      })
    )[0]!;
    expect(s1.agentCli).toBe("copilot");

    // Stream ACP chunks across two frames, then stopReason to finalize.
    const offset = await pushStdout(s1.jobId!, [
      {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Hello from " },
          },
        },
      },
    ]);
    await pushStdout(
      s1.jobId!,
      [
        {
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Copilot!" },
            },
          },
        },
        { jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } },
      ],
      offset,
    );
    const ans = await w.repos.chatMessages.getById(s1.activeAnswerId!);
    expect(ans.body).toBe("Hello from Copilot!");
    expect(ans.agentRun?.status).toBe("done");

    // Switch agent from Copilot to Claude -> sessionId and workspace reset!
    await w.alepha.inject(BotController).updateBot.fetch(
      {
        params: { projectId: w.projectId, botId: bot.id },
        body: { agentAccount: claude.name },
      },
      { user: w.owner },
    );
    await sendMessage(generalRoomId, w.owner, "@copi now on claude");
    const s2 = await w.repos.chatSessions.getById(s1.id);
    expect(s2.agentCli).toBe("claude");
    expect(s2.sessionId).not.toBe(s1.sessionId);
    expect(s2.workspace).toBe(`chat-${s2.sessionId}`);
    const newJob = await w.repos.jobs.getById(s2.jobId!);
    expect(newJob.input.session).toEqual({ id: s2.sessionId });

    // Switch host -> sessionId resets again!
    const host2 = await createTestMachine(w.alepha, {
      slug: "agent-2",
      projectId: w.projectId,
      createdBy: w.owner.id,
      runners: {
        lanes: { write: 1, read: 1, chat: 4 },
        tools: [
          {
            name: "claude",
            kind: "agent",
            found: true,
            version: "2",
            messages: true,
          },
        ],
      },
    });
    await pushStdout(s2.jobId!, [
      { type: "result", is_error: false, result: "done" },
    ]);
    await w.alepha.inject(BotController).updateBot.fetch(
      {
        params: { projectId: w.projectId, botId: bot.id },
        body: { host: "agent-2" },
      },
      { user: w.owner },
    );
    await sendMessage(generalRoomId, w.owner, "@copi now on host 2");
    const s3 = await w.repos.chatSessions.getById(s1.id);
    expect(s3.hostId).toBe(host2.id);
    expect(s3.sessionId).not.toBe(s2.sessionId);
    expect(s3.workspace).toBe(`chat-${s3.sessionId}`);
  });

  /**
   * A session whose agent never opened its conversation has nothing to
   * resume (#Q6322).
   */
  describe("a conversation the agent never opened (#Q6322)", () => {
    const RULES = "## Lore chat rules";
    const INIT = { type: "system", subtype: "init", model: "claude-opus-5-5" };
    const REFUSED = {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      startup_failure_reason: "resume_target_not_found",
      errors: ["No conversation found with session ID: gone"],
    };

    const theSession = async () =>
      (
        await w.repos.chatSessions.findMany({
          where: { roomId: { eq: generalRoomId } },
        })
      )[0]!;

    const ask = async (body: string) => {
      await sendMessage(generalRoomId, w.owner, `@lore ${body}`);
      const session = await theSession();
      return { session, job: await w.repos.jobs.getById(session.jobId!) };
    };

    const stop = async () => {
      const room = await w.repos.chatRooms.getById(generalRoomId);
      await w.alepha.inject(ChatHostSessions).stopTurn(room, w.owner.id);
    };

    it("starts again with the whole first prompt after a stop before the agent started", async ({
      expect,
    }) => {
      await addAccount("claude-main");
      const first = await ask("the stopped question");
      await stop();
      await endJob(first.job.id, "failed", "cancelled");

      const second = await ask("the second question");
      expect(second.session.sessionId).not.toBe(first.session.sessionId);
      expect(second.job.input.session).toEqual({
        id: second.session.sessionId,
      });
      expect(second.job.input.workspace).toBe(
        `chat-${second.session.sessionId}`,
      );
      expect(second.job.input.prompt).toContain(RULES);
      expect(second.job.input.prompt).toContain("the second question");
      // What the bot never read comes back.
      expect(second.job.input.prompt).toContain("the stopped question");

      // The stopped answer still links its job, readable as the room is.
      const { data } = await w.alepha
        .inject(HostJobController)
        .getJob.fetch({ params: { jobId: first.job.id } }, { user: w.owner });
      expect(data.id).toBe(first.job.id);
    });

    it("starts again when the stopped job has not ended yet", async ({
      expect,
    }) => {
      await addAccount("claude-main");
      const first = await ask("stopped");
      await stop();

      const second = await ask("again");
      expect(second.session.sessionId).not.toBe(first.session.sessionId);
      expect(second.job.input.prompt).toContain(RULES);
    });

    it("starts again after a first job that failed before the agent started", async ({
      expect,
    }) => {
      await addAccount("claude-main");
      const first = await ask("first");
      await endJob(first.job.id, "failed", "the workspace could not be made");

      const second = await ask("second");
      expect(second.job.input.session).toEqual({
        id: second.session.sessionId,
      });
      expect(second.session.sessionId).not.toBe(first.session.sessionId);
      expect(second.job.input.prompt).toContain(RULES);
    });

    it("resumes after a stop once the agent has started", async ({
      expect,
    }) => {
      await addAccount("claude-main");
      const first = await ask("first");
      await pushStdout(first.job.id, [INIT]);
      await stop();
      await endJob(first.job.id, "failed", "cancelled");

      const second = await ask("second");
      expect(second.job.input.session).toEqual({
        id: first.session.sessionId,
        resume: true,
      });
      expect(second.job.input.prompt).not.toContain(RULES);

      // A resumed job stopped or failed before its agent started says
      // nothing of the conversation: it is still there.
      await endJob(second.job.id, "failed", "no network");
      const third = await ask("third");
      expect(third.job.input.session).toEqual({
        id: first.session.sessionId,
        resume: true,
      });
    });

    it("recovers a session whose resume was refused", async ({ expect }) => {
      await addAccount("claude-main");
      const first = await ask("first");
      await pushStdout(first.job.id, [INIT]);
      await stop();
      await endJob(first.job.id, "failed", "cancelled");
      const refused = await ask("refused");
      await pushStdout(refused.job.id, [REFUSED]);
      await endJob(refused.job.id, "failed", "exit 1");

      const next = await ask("next");
      expect(next.job.input.session).toEqual({ id: next.session.sessionId });
      expect(next.session.sessionId).not.toBe(first.session.sessionId);
      expect(next.job.input.prompt).toContain(RULES);
    });

    it("follows the same rule over ACP", async ({ expect }) => {
      await addAccount("copilot-main", "github_token");
      const first = await ask("first");
      expect(first.session.agentCli).toBe("copilot");
      // The agent named its session and refused the model: never prompted.
      await pushStdout(first.job.id, [
        { jsonrpc: "2.0", id: 2, method: "session/new", params: {} },
        { jsonrpc: "2.0", id: 2, result: { sessionId: "copilot-own-id" } },
      ]);
      await endJob(first.job.id, "failed", "the agent refused the model");

      const second = await ask("second");
      expect(second.session.sessionId).not.toBe(first.session.sessionId);
      expect(second.job.input.prompt).toContain(RULES);
      await pushStdout(second.job.id, [
        { jsonrpc: "2.0", id: 4, method: "session/prompt", params: {} },
      ]);
      await stop();
      await endJob(second.job.id, "failed", "cancelled");

      const third = await ask("third");
      expect(third.job.input.session).toEqual({
        id: second.session.sessionId,
        resume: true,
      });
      await endJob(
        third.job.id,
        "failed",
        "the agent could not load the session: not found",
      );

      const fourth = await ask("fourth");
      expect(fourth.job.input.session).toEqual({
        id: fourth.session.sessionId,
      });
      expect(fourth.job.input.prompt).toContain(RULES);
    });

    it("starts again over ACP when Bay lost its record of the conversation (#Q6326)", async ({
      expect,
    }) => {
      await addAccount("copilot-main", "github_token");
      const first = await ask("first");
      await pushStdout(first.job.id, [
        { jsonrpc: "2.0", id: 4, method: "session/prompt", params: {} },
      ]);
      await endJob(first.job.id);

      const lost = await ask("lost");
      expect(lost.job.input.session).toEqual({
        id: first.session.sessionId,
        resume: true,
      });
      await endJob(
        lost.job.id,
        "failed",
        "this bay has no record of the session to resume",
      );

      const next = await ask("next");
      expect(next.session.sessionId).not.toBe(first.session.sessionId);
      expect(next.job.input.session).toEqual({ id: next.session.sessionId });
      expect(next.job.input.prompt).toContain(RULES);
    });

    /**
     * The prompt's `<room-messages>`, and all of it but them.
     */
    const partsOf = (prompt = "") => {
      const start = prompt.indexOf("<room-messages>\n");
      const end = prompt.indexOf("\n</room-messages>");
      return start < 0
        ? { quoted: "", rest: prompt }
        : {
            quoted: prompt.slice(start, end),
            rest: prompt.slice(0, start) + prompt.slice(end),
          };
    };

    it("gives the stopped messages back whole, and other members' stay quoted (#Q6325)", async ({
      expect,
    }) => {
      await addAccount("claude-main");
      const long = `the long brief ${"x".repeat(3000)} its last words`;
      const first = await ask(long);
      // Lore's note that the bot is still answering is no answer.
      await sendMessage(generalRoomId, w.owner, "@lore and this");
      await stop();
      await endJob(first.job.id, "failed", "cancelled");
      const other = await w.entities.users.create({ roles: ["user"] });
      await w.repos.chatMessages.create({
        roomId: generalRoomId,
        authorId: other.id,
        body: "a word from somebody else",
        references: [],
      });
      // A second stop: neither message was read.
      const second = await ask("a second question");
      expect(partsOf(second.job.input.prompt).rest).toContain(long);
      await endJob(second.job.id, "failed", "the workspace could not be made");

      const third = await ask("go on");
      const { quoted, rest } = partsOf(third.job.input.prompt);
      expect(rest).toContain(long);
      expect(rest).toContain("a second question");
      expect(rest.indexOf("its last words")).toBeLessThan(
        rest.indexOf("a second question"),
      );
      expect(rest.indexOf("a second question")).toBeLessThan(
        rest.indexOf("go on"),
      );
      expect(quoted).toContain("a word from somebody else");
      expect(rest).not.toContain("a word from somebody else");
      expect(quoted).not.toContain("the long brief");
      expect(quoted).not.toContain("a second question");
    });

    it("gives a message back whole after a refused launch, and after a change of agent (#Q6325)", async ({
      expect,
    }) => {
      const long = `the long brief ${"x".repeat(3000)} its last words`;
      const account = await addAccount("copilot-main", "github_token");
      const first = await ask(long);
      await endJob(first.job.id, "failed", "the agent refused the model");

      // The machine goes between the engine's answer and the launch.
      const jobs = w.alepha.inject(ChatHostSessions) as unknown as {
        agentJobs: { start: (...args: unknown[]) => Promise<unknown> };
      };
      const real = jobs.agentJobs;
      jobs.agentJobs = {
        start: async () => {
          throw new AlephaError("the machine is gone");
        },
      };
      await sendMessage(generalRoomId, w.owner, "@lore a refused launch");
      jobs.agentJobs = real;
      expect((await theSession()).started).toBe(false);

      const third = await ask("third");
      expect(partsOf(third.job.input.prompt).rest).toContain(long);
      expect(partsOf(third.job.input.prompt).rest).toContain(
        "a refused launch",
      );
      await endJob(third.job.id, "failed", "the agent refused the model");

      await w.alepha
        .inject(AgentAccountService)
        .delete(w.projectId, account.id, w.owner);
      await addAccount("claude-main");
      const moved = await ask("go on");
      expect(moved.session.agentCli).toBe("claude");
      expect(partsOf(moved.job.input.prompt).rest).toContain(long);
    });

    it("names the files of a stopped image sent with no text (#Q6325)", async ({
      expect,
    }) => {
      await addAccount("claude-main");
      const image = await w.alepha
        .inject(ChatMessageController)
        .uploadChatAttachment.run(
          {
            params: { projectId: w.projectId },
            body: {
              file: new File([new Uint8Array([0x89, 0x50])], "screen.png", {
                type: "image/png",
              }),
            },
          },
          { user: w.owner },
        );
      const send = async (body: {
        roomId?: string;
        body?: string;
        attachments?: string[];
      }) => {
        const { roomId } = await w.alepha
          .inject(ChatAssistantController)
          .sendAssistantMessage.run(
            { params: { projectId: w.projectId }, body },
            { user: w.owner },
          );
        const [session] = await w.repos.chatSessions.findMany({
          where: { roomId: { eq: roomId } },
        });
        return { roomId, job: await w.repos.jobs.getById(session!.jobId!) };
      };
      const first = await send({ attachments: [image.id] });
      const room = await w.repos.chatRooms.getById(first.roomId);
      await w.alepha.inject(ChatHostSessions).stopTurn(room, w.owner.id);
      await endJob(first.job.id, "failed", "cancelled");

      const { job } = await send({ roomId: first.roomId, body: "go on" });
      const { rest } = partsOf(job.input.prompt);
      expect(rest).toContain("got no answer");
      expect(rest).toContain(`file \`${image.id}\``);
      expect(rest.indexOf(image.id)).toBeLessThan(rest.indexOf("go on"));
    });

    it("leaves a message the bot answered quoted with the room (#Q6325)", async ({
      expect,
    }) => {
      await addAccount("claude-main");
      const first = await ask("the answered question");
      await pushStdout(first.job.id, [
        INIT,
        {
          type: "result",
          subtype: "success",
          is_error: false,
          result: "the answer",
          num_turns: 1,
        },
      ]);
      await endJob(first.job.id);
      const refused = await ask("the refused question");
      await pushStdout(refused.job.id, [REFUSED]);
      await endJob(refused.job.id, "failed", "exit 1");

      const next = await ask("next");
      const { quoted, rest } = partsOf(next.job.input.prompt);
      expect(quoted).toContain("the answered question");
      expect(rest).not.toContain("the answered question");
      expect(rest).toContain("the refused question");
    });
  });

  it("gives concurrent members separate sessions and isolates private room chat jobs from unauthorized machine:read viewers and external pokes", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");

    // Add two members who hold `machine:read` and `chat:read` / `chat:write`.
    const memberAUser = await w.entities.users.create({ roles: ["user"] });
    const memberBUser = await w.entities.users.create({ roles: ["user"] });
    const memberA = { id: memberAUser.id, roles: ["user"] };
    const memberB = { id: memberBUser.id, roles: ["user"] };
    await createTestMemberByProjectId(w.alepha, w.projectId, memberA.id, {
      rank: "admin",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, memberB.id, {
      rank: "admin",
    });

    // Two members mention @lore concurrently in #general -> two independent sessions & workspaces.
    await sendMessage(generalRoomId, memberA, "@lore from A");
    await sendMessage(generalRoomId, memberB, "@lore from B");

    const generalSessions = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: generalRoomId } },
    });
    expect(generalSessions).toHaveLength(2);
    expect(generalSessions[0]!.sessionId).not.toBe(
      generalSessions[1]!.sessionId,
    );
    expect(generalSessions[0]!.workspace).not.toBe(
      generalSessions[1]!.workspace,
    );

    // Owner creates a private room (memberA and memberB are NOT invited).
    const { data: secretRoom } = await w.alepha
      .inject(ChatRoomController)
      .createChatRoom.fetch(
        {
          params: { projectId: w.projectId },
          body: { name: "secret-board", private: true },
        },
        { user: w.owner },
      );

    await sendMessage(secretRoom.id, w.owner, "@lore confidential plan");
    const secretSession = await w.repos.chatSessions.findOne({
      where: { roomId: { eq: secretRoom.id } },
    });
    const secretJobId = secretSession!.jobId!;
    await pushStdout(secretJobId, [
      { type: "result", is_error: false, result: "Top secret answer." },
    ]);

    const jobController = w.alepha.inject(HostJobController);
    const jobService = w.alepha.inject(HostJobService);
    const secretJobRow = await w.repos.jobs.getById(secretJobId);
    const runners = await jobService.runnersOf(w.machineId);

    // Chat jobs are NEVER externally pokeable, though the agent reads messages.
    expect(
      runners?.tools?.some((tool) => tool.name === "claude" && tool.messages),
    ).toBe(true);
    expect(jobService.pokeable(secretJobRow, runners?.tools)).toBe(false);
    await expect(
      jobController.pokeJob.fetch(
        { params: { jobId: secretJobId }, body: { message: "inject" } },
        { user: w.owner },
      ),
    ).rejects.toThrow();

    // Starter (owner) CAN read the private chat job and its logs.
    const ownerList = await jobController.listProjectJobs.fetch(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(ownerList.data.items.some((it) => it.id === secretJobId)).toBe(true);
    const ownerGet = await jobController.getJob.fetch(
      { params: { jobId: secretJobId } },
      { user: w.owner },
    );
    expect(ownerGet.data.id).toBe(secretJobId);
    const ownerLog = await jobController.getJobLog.fetch(
      { params: { jobId: secretJobId }, query: {} },
      { user: w.owner },
    );
    expect(ownerLog.data.stdout).toContain("Top secret answer.");

    // Unauthorized `machine:read` admin (memberA, not in `secret-board`) CANNOT see the job or its logs.
    const outsiderList = await jobController.listProjectJobs.fetch(
      { params: { projectId: w.projectId }, query: {} },
      { user: memberA },
    );
    expect(outsiderList.data.items.some((it) => it.id === secretJobId)).toBe(
      false,
    );

    const statusOf = async (call: Promise<unknown>) =>
      call.then(
        () => 200,
        (err) => (err instanceof HttpError ? err.status : 500),
      );
    expect(
      await statusOf(
        jobController.getJob.fetch(
          { params: { jobId: secretJobId } },
          { user: memberA },
        ),
      ),
    ).toBe(404);
    expect(
      await statusOf(
        jobController.getJobLog.fetch(
          { params: { jobId: secretJobId }, query: {} },
          { user: memberA },
        ),
      ),
    ).toBe(404);

    // On `listHostJobs` (machine console), the private chat job is redacted (`readable: false`).
    const hostJobsList = await jobController.listHostJobs.fetch(
      { params: { machineId: w.machineId }, query: {} },
      { user: memberA },
    );
    const machineRow = hostJobsList.data.items.find(
      (it) => it.id === secretJobId,
    );
    expect(machineRow?.readable).toBe(false);
    expect(machineRow?.prompt).toBeUndefined();
    expect(machineRow?.startedByName).toBeUndefined();

    // MCP `job_list` and `job_get` enforce the exact same isolation.
    const outsiderKey = (
      await w.alepha
        .inject(ApiKeyController)
        .createApiKey.fetch({ body: { name: "memberA" } }, { user: memberA })
    ).data.token;
    const mcpList = await w.mcp(outsiderKey, "job_list", {
      project: w.projectId,
    });
    expect(mcpList.result?.content?.[0]?.text ?? "").not.toContain(secretJobId);
    const mcpGet = await w.mcp(outsiderKey, "job_get", {
      id: secretJobId,
      log: true,
    });
    expect(mcpGet.result?.isError).toBe(true);
    expect(w.alepha.inject(ProjectSecurityService)).toBeDefined();
  });

  it("leaves a mention as plain text and posts the refusal reason once when no engine is configured", async ({
    expect,
  }) => {
    // No agent account added -> `BotEngine.of` returns `no_account`.
    const msg1 = await sendMessage(
      generalRoomId,
      w.owner,
      "@lore are you there?",
    );

    // Mention is NOT recorded in `chat_mentions` (stays plain text).
    const mentions = await w.repos.chatMentions.findMany({
      where: { messageId: { eq: msg1.id } },
    });
    expect(mentions).toEqual([]);

    // The room received one note explaining why.
    const notesAfterFirst = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: generalRoomId }, agent: { eq: "lore" } },
    });
    expect(notesAfterFirst).toHaveLength(1);
    expect(notesAfterFirst[0]!.agentRun?.status).toBe("failed");
    expect(notesAfterFirst[0]!.body).toContain("no default agent account");

    // Second mention with the same refusal does not spam another identical note.
    await sendMessage(generalRoomId, w.owner, "@lore still there?");
    const notesAfterSecond = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: generalRoomId }, agent: { eq: "lore" } },
    });
    expect(notesAfterSecond).toHaveLength(1);
  });

  it("stores a mention sent twice under one key once, and runs the agent once (#Q5199)", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    const messages = w.alepha.inject(ChatMessageController);
    const sendKeyed = async (idempotencyKey: string) => {
      const res = await messages.sendChatMessage.fetch(
        {
          params: { projectId: w.projectId, roomId: generalRoomId },
          body: { body: "@lore go", idempotencyKey },
        },
        { user: w.owner },
      );
      await w.alepha.inject(BotRunner).settled();
      return res.data;
    };

    // The first answer was lost on the network; the page sends again.
    const first = await sendKeyed("key-1");
    const again = await sendKeyed("key-1");
    expect(again.id).toBe(first.id);

    const rows = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: generalRoomId } },
    });
    expect(rows.filter((it) => it.authorId === w.owner.id)).toHaveLength(1);
    // One answer, no "still answering" note, one job.
    expect(rows.filter((it) => it.agent)).toHaveLength(1);
    const jobs = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
    });
    expect(jobs).toHaveLength(1);

    // Another key is another message.
    const other = await sendKeyed("key-2");
    expect(other.id).not.toBe(first.id);
  });

  it("posts a failure line, never an empty body, for a turn that ends with no text (#Q5199)", async ({
    expect,
  }) => {
    await addAccount("claude-main", "subscription");
    await sendMessage(generalRoomId, w.owner, "@lore go");
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: generalRoomId } },
    });
    const answerId = session!.activeAnswerId!;

    await pushStdout(session!.jobId!, [
      { type: "system", subtype: "init", model: "claude-sonnet-5-5" },
      { type: "result", subtype: "success", is_error: false, result: "" },
    ]);

    const answer = await w.repos.chatMessages.getById(answerId);
    expect(answer.body.trim()).not.toBe("");
    expect(answer.body).toContain("ended without a reply");
    expect(answer.agentRun?.status).toBe("failed");
    const agentRows = (
      await w.repos.chatMessages.findMany({
        where: { roomId: { eq: generalRoomId } },
      })
    ).filter((it) => it.agent);
    expect(agentRows.every((it) => it.body.trim() !== "")).toBe(true);
    const after = await w.repos.chatSessions.getById(session!.id);
    expect(after.activeAnswerId ?? undefined).toBeUndefined();
  });

  it("batches visibility across 15+ chat-lane jobs in listHostJobs, host_jobs and listProjectJobs without db.repeated-query (#Q5493)", async ({
    expect,
  }) => {
    const violations = w.alepha.inject(RuntimeViolationRecorder);
    w.alepha.inject(RuntimeRulesProvider).options.coldStart = false;

    const userA = await w.entities.users.create({ username: "member-batch" });
    await createTestMemberByProjectId(w.alepha, w.projectId, userA.id, {
      rank: "admin",
    });
    const memberA: UserAccountToken = { id: userA.id, roles: ["user"] };

    const roomsCtrl = w.alepha.inject(ChatRoomController);
    const secretPrivateRoom = (
      await roomsCtrl.createChatRoom.fetch(
        {
          params: { projectId: w.projectId },
          body: { name: "secret-batch", private: true },
        },
        { user: w.owner },
      )
    ).data;
    const sharedPrivateRoom = (
      await roomsCtrl.createChatRoom.fetch(
        {
          params: { projectId: w.projectId },
          body: { name: "shared-batch", private: true },
        },
        { user: w.owner },
      )
    ).data;
    await roomsCtrl.inviteChatRoomMember.fetch(
      {
        params: { projectId: w.projectId, roomId: sharedPrivateRoom.id },
        body: { userId: userA.id },
      },
      { user: w.owner },
    );
    const personalRoom = await w.repos.chatRooms.create({
      projectId: w.projectId,
      name: `assistant-${w.owner.id}`,
      private: true,
      personalOf: w.owner.id,
      createdBy: w.owner.id,
    });

    const jobSpecs: Array<{
      id: string;
      ownerSees: boolean;
      memberSees: boolean;
    }> = [];
    const nowIso = "2026-12-17T18:50:00.000Z";
    const roomKinds = [
      { roomId: generalRoomId, ownerSees: true, memberSees: true },
      { roomId: sharedPrivateRoom.id, ownerSees: true, memberSees: true },
      { roomId: secretPrivateRoom.id, ownerSees: true, memberSees: false },
      { roomId: personalRoom.id, ownerSees: true, memberSees: false },
    ];

    // Seed 16 chat-lane jobs: half live (matched by chat_sessions.jobId) and
    // half finished/idle (chat_sessions.jobId null, fallback to sessionId).
    for (let i = 0; i < 16; i += 1) {
      const target = roomKinds[i % roomKinds.length]!;
      const sessionId = crypto.randomUUID();
      const isLive = i % 2 === 0;
      const job = await w.repos.jobs.create({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        status: isLive ? "running" : "succeeded",
        startedBy: w.owner.id,
        subjectType: "chat_session",
        subjectId: sessionId,
        queuedAt: nowIso,
        startedAt: nowIso,
        ...(isLive ? {} : { endedAt: nowIso }),
        input: {
          prompt: `chat turn ${i}`,
          lane: "chat",
          agent: "claude",
          timeoutSeconds: 600,
        },
      });
      await w.repos.chatSessions.create({
        projectId: w.projectId,
        roomId: target.roomId,
        userId: w.owner.id,
        agentKey: `agent-${i}`,
        sessionId,
        started: true,
        hostId: w.machineId,
        agentCli: "claude",
        workspace: `chat-${sessionId}`,
        ...(isLive ? { jobId: job.id } : {}),
      });
      jobSpecs.push({
        id: job.id,
        ownerSees: target.ownerSees,
        memberSees: target.memberSees,
      });
    }

    // Also seed one orphan chat job with no matching session (must fail closed).
    const orphanJob = await w.repos.jobs.create({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      status: "succeeded",
      startedBy: w.owner.id,
      subjectType: "chat_session",
      subjectId: crypto.randomUUID(),
      queuedAt: nowIso,
      startedAt: nowIso,
      endedAt: nowIso,
      input: {
        prompt: "orphan chat turn",
        lane: "chat",
        agent: "claude",
        timeoutSeconds: 600,
      },
    });

    const jobController = w.alepha.inject(HostJobController);

    // 1) listHostJobs as owner and as memberA.
    violations.clear();
    const ownerHost = await jobController.listHostJobs.fetch(
      { params: { machineId: w.machineId }, query: { limit: 100 } },
      { user: w.owner },
    );
    violations.expectNone("db.repeated-query");
    const ownerHostById = new Map(
      ownerHost.data.items.map((it) => [it.id, it]),
    );
    for (const spec of jobSpecs) {
      expect(ownerHostById.get(spec.id)?.readable).toBe(spec.ownerSees);
    }
    expect(ownerHostById.get(orphanJob.id)?.readable).toBe(false);

    violations.clear();
    const memberHost = await jobController.listHostJobs.fetch(
      { params: { machineId: w.machineId }, query: { limit: 100 } },
      { user: memberA },
    );
    violations.expectNone("db.repeated-query");
    const memberHostById = new Map(
      memberHost.data.items.map((it) => [it.id, it]),
    );
    for (const spec of jobSpecs) {
      expect(memberHostById.get(spec.id)?.readable).toBe(spec.memberSees);
    }
    expect(memberHostById.get(orphanJob.id)?.readable).toBe(false);

    // 2) listProjectJobs as owner and as memberA.
    violations.clear();
    const ownerList = await jobController.listProjectJobs.fetch(
      { params: { projectId: w.projectId }, query: { limit: 100 } },
      { user: w.owner },
    );
    violations.expectNone("db.repeated-query");
    const ownerVisible = new Set(ownerList.data.items.map((it) => it.id));
    for (const spec of jobSpecs) {
      expect(ownerVisible.has(spec.id)).toBe(spec.ownerSees);
    }
    expect(ownerVisible.has(orphanJob.id)).toBe(false);

    violations.clear();
    const memberList = await jobController.listProjectJobs.fetch(
      { params: { projectId: w.projectId }, query: { limit: 100 } },
      { user: memberA },
    );
    violations.expectNone("db.repeated-query");
    const memberVisible = new Set(memberList.data.items.map((it) => it.id));
    for (const spec of jobSpecs) {
      expect(memberVisible.has(spec.id)).toBe(spec.memberSees);
    }
    expect(memberVisible.has(orphanJob.id)).toBe(false);

    // 3) MCP `host_jobs` tool (the exact production caller from error 5979-5981).
    const ownerKey = (
      await w.alepha
        .inject(ApiKeyController)
        .createApiKey.fetch(
          { body: { name: "owner-batch" } },
          { user: w.owner },
        )
    ).data.token;
    violations.clear();
    const mcpHostJobs = await w.mcp(ownerKey, "host_jobs", {
      project: w.projectId,
      host: "agent-1",
    });
    expect(mcpHostJobs.result?.isError).not.toBe(true);
    violations.expectNone("db.repeated-query");
  });
});
