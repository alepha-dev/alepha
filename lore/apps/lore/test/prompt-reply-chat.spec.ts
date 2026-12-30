import {
  BotRunner,
  BotService,
  ChatHostSessions,
  ChatMessageController,
  ChatPersonalRoomService,
  ChatRoomService,
} from "@lore/chat/api";
import {
  AgentAccountService,
  ProjectCapabilityController,
} from "@lore/core/api";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { PromptController, PromptRunService } from "@lore/prompts/api";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A `room` arg posts a succeeded prompt run's final reply into a chat room as
 * `prompts.chatAgent` (else `@lore`), seeds `chat_sessions` with the job's
 * exact workspace for `--resume`, and checks private-room access at post time
 * (#E202, #Q4900). The prompt is a custom one whose room is optional (#Q5704).
 */
describe("a prompt run's reply in chat (#Q4900)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-prompt-reply-chat-0123456789",
    });
    // Enable chat capability on the test project and mark the machine chat-ready.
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
      ],
    });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        name: "team-claude",
        kind: "api_key",
        secret: "sk-ant-test-key-0123456789",
      },
      w.owner,
    );
    await w.alepha.inject(PromptController).createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "team-notes",
          title: "Team notes",
          args: [{ name: "room", type: "room", optional: true }],
          source: "none",
          text: "Write the team notes.",
        },
      },
      { user: w.owner },
    );
  });

  afterEach(async () => {
    await w.stop();
  });

  const end = async (
    jobId: string | undefined,
    status: "done" | "failed",
    extra: Record<string, unknown> = {},
  ) => {
    const row = await w.repos.jobs.getOne({
      where: { id: { eq: jobId as string } },
    });
    await ackMachineCommand(w.alepha, row.machineId!, {
      id: row.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, row.machineId!, row.commandId!, {
      status,
      exitCode: status === "done" ? 0 : 1,
      ...extra,
    });
  };

  it("stores a room for a schedule on a prompt that takes one", async ({
    expect,
  }) => {
    const scheduled = await w.alepha.inject(PromptController).updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "team-notes" },
        body: {
          on: "daily@8",
          argValues: { room: "personal" },
        },
      },
      { user: w.owner },
    );
    expect(scheduled.on).toBe("daily@8");
    expect(scheduled.argValues).toEqual({ room: "personal" });
  });

  it("runs with no room when it is optional, and leaves out a room given while Chat is off (#Q5704)", async ({
    expect,
  }) => {
    const runs = w.alepha.inject(PromptRunService);
    const none = await runs.run(w.projectId, w.owner, "team-notes", {});
    await end(none.jobId, "done", { result: "Nobody to tell." });
    const ended = await w.repos.jobs.getById(none.jobId!);
    expect(ended.args ?? []).toEqual([]);
    expect(ended.status).toBe("succeeded");
    expect(ended.warning ?? "").not.toContain("not posted");

    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    const stored = await runs.run(w.projectId, w.owner, "team-notes", {
      args: { room: "general" },
    });
    const job = await w.repos.jobs.getById(stored.jobId!);
    expect(job.args ?? []).toEqual([]);
  });

  it("posts team-notes into a room as @lore (or chatAgent) and resumes the prompt's session in its exact workspace", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const runs = w.alepha.inject(PromptRunService);
    const rooms = w.alepha.inject(ChatRoomService);
    const messages = w.alepha.inject(ChatMessageController);
    const agents = w.alepha.inject(BotService);

    const general = await rooms.ensureGeneral(w.projectId, w.owner.id);
    const ops = await agents.create(w.projectId, w.owner, {
      name: "ops",
      prePrompt: "Help with team notes.",
    });

    const updated = await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "team-notes" },
        body: { chatAgent: "@ops" },
      },
      { user: w.owner },
    );
    expect(updated.chatAgent).toBe("ops");

    // Options list includes personal + visible rooms.
    const options = await prompts.listPromptArgOptions.run(
      {
        params: { projectId: w.projectId, name: "team-notes", arg: "room" },
      },
      { user: w.owner },
    );
    expect(options.items[0]).toEqual({
      value: "personal",
      label: "Personal (a session of its own)",
    });
    expect(options.items.some((it) => it.value === general.id)).toBe(true);

    // Run team-notes targeting #general by name.
    const started = await runs.run(w.projectId, w.owner, "team-notes", {
      args: { room: "#general" },
    });
    const promptJob = await w.repos.jobs.getOne({
      where: { id: { eq: started.jobId as string } },
    });
    expect(promptJob.args?.[0]).toMatchObject({
      name: "room",
      type: "room",
      value: general.id,
      reference: "#general",
    });
    expect(promptJob.input.session?.id).toBeTruthy();
    expect(promptJob.input.workspace).toBeTruthy();

    await end(promptJob.id, "done", {
      result: "## Team notes\n\nTwo quests shipped since yesterday.",
    });

    const roomMessages = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: general.id } },
    });
    expect(roomMessages).toHaveLength(1);
    expect(roomMessages[0]).toMatchObject({
      agent: "ops",
      agentId: ops.id,
      body: "## Team notes\n\nTwo quests shipped since yesterday.",
      agentRun: {
        status: "done",
        mentionerId: w.owner.id,
        jobId: promptJob.id,
      },
    });

    // Session seeded with prompt job's exact sessionId and workspace.
    const seeded = await w.repos.chatSessions.findOne({
      where: {
        roomId: { eq: general.id },
        userId: { eq: w.owner.id },
        agentKey: { eq: ops.id },
      },
    });
    expect(seeded).toMatchObject({
      sessionId: promptJob.input.session!.id,
      started: true,
      hostId: promptJob.machineId,
      agentCli: promptJob.input.agent,
      workspace: promptJob.input.workspace,
    });

    // Answering the posted reply in #general resumes the prompt's session in its original workspace!
    await messages.sendChatMessage.run(
      {
        params: { projectId: w.projectId, roomId: general.id },
        body: { body: "@ops tell me more about those two quests" },
      },
      { user: w.owner },
    );
    await w.alepha.inject(BotRunner).settled();
    await w.alepha.inject(ChatHostSessions).settled();

    const allJobs = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
      orderBy: [{ column: "queuedAt", direction: "asc" }],
    });
    const followUp = allJobs.find((j) => j.id !== promptJob.id);
    expect(followUp).toBeDefined();
    expect(followUp!.input.lane).toBe("chat");
    expect(followUp!.input.session).toEqual({
      id: promptJob.input.session!.id,
      resume: true,
    });
    expect(followUp!.input.workspace).toBe(promptJob.input.workspace);
    expect(followUp!.input.workspace).not.toBe(
      `chat-${promptJob.input.session!.id}`,
    );
  });

  it("posts into a session of the prompt's own when room=personal, and refuses private rooms after removal", async ({
    expect,
  }) => {
    const runs = w.alepha.inject(PromptRunService);
    const rooms = w.alepha.inject(ChatRoomService);

    // 1. Personal room post (default @lore).
    const personalRun = await runs.run(w.projectId, w.owner, "team-notes", {
      args: { room: "personal" },
    });
    await end(personalRun.jobId, "done", {
      result: "All quiet today.",
    });

    const personalRooms = await w.repos.chatRooms.findMany({
      where: { personalOf: { eq: w.owner.id } },
    });
    expect(personalRooms).toHaveLength(1);
    const personalRoom = personalRooms[0]!;
    const personalMessages = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: personalRoom.id } },
    });
    expect(personalMessages).toHaveLength(1);
    expect(personalMessages[0]).toMatchObject({
      agent: "lore",
      body: "All quiet today.",
    });
    // Personal room stays hidden from visibleRooms.
    const visible = await rooms.visibleRooms(w.projectId, w.owner.id);
    expect(visible.some((r) => r.id === personalRoom.id)).toBe(false);

    // 2. Private room access checked at post time: removing starter prevents posting and logs warning.
    const secretRoom = await rooms.create(w.projectId, w.owner.id, {
      name: "secret-ops",
      private: true,
    });
    const privateRun = await runs.run(w.projectId, w.owner, "team-notes", {
      args: { room: secretRoom.id },
    });
    // Remove owner from the private room before the job ends.
    await rooms.leave(w.projectId, secretRoom.id, w.owner.id);

    await end(privateRun.jobId, "done", {
      result: "Sensitive update.",
    });

    const secretMessages = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: secretRoom.id } },
    });
    expect(secretMessages).toHaveLength(0);
    const endedJob = await w.repos.jobs.getOne({
      where: { id: { eq: privateRun.jobId as string } },
    });
    expect(endedJob.warning).toContain("The reply was not posted to chat");

    // 3. Failed run posts nothing.
    const general = await rooms.ensureGeneral(w.projectId, w.owner.id);
    const failedRun = await runs.run(w.projectId, w.owner, "team-notes", {
      args: { room: general.id },
    });
    await end(failedRun.jobId, "failed");
    const generalMessages = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: general.id } },
    });
    expect(generalMessages).toHaveLength(0);
  });

  it("posts nothing for a quiet reply, one whose last line is NOTHING_TO_REPORT (#Q4997)", async ({
    expect,
  }) => {
    const runs = w.alepha.inject(PromptRunService);
    const quiet = await runs.run(w.projectId, w.owner, "team-notes", {
      args: { room: "personal" },
    });
    await end(quiet.jobId, "done", {
      result: "Checked every quest.\n\nNOTHING_TO_REPORT\n",
    });
    // Not even a session made for nothing.
    expect(
      await w.repos.chatRooms.findMany({
        where: { personalOf: { eq: w.owner.id } },
      }),
    ).toHaveLength(0);
  });

  const lastJob = async () => {
    await w.alepha.inject(BotRunner).settled();
    await w.alepha.inject(ChatHostSessions).settled();
    const [job] = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit: 1,
    });
    return job!;
  };

  it("keeps room=personal out of the member's conversations, which keep their agent session (#Q6373)", async ({
    expect,
  }) => {
    const runs = w.alepha.inject(PromptRunService);
    const personal = w.alepha.inject(ChatPersonalRoomService);
    const brief = async (result: string) => {
      const run = await runs.run(w.projectId, w.owner, "team-notes", {
        args: { room: "personal" },
      });
      await end(run.jobId, "done", { result });
      return w.repos.jobs.getOne({
        where: { id: { eq: run.jobId as string } },
      });
    };

    const first = await brief("Monday's brief.");
    const [briefRoom] = await w.repos.chatRooms.findMany({
      where: { personalOf: { eq: w.owner.id } },
    });

    // The member then opens a conversation of their own: the most recent.
    await w.alepha.inject(DateTimeProvider).travel(1, "minute");
    const opened = await personal.send(w.projectId, w.owner, {
      body: "When is the next release?",
    });
    const turn = await lastJob();
    await end(turn.id, "done");
    await w.alepha.inject(ChatHostSessions).settled();
    const own = {
      where: { roomId: { eq: opened.roomId }, userId: { eq: w.owner.id } },
    };
    const before = await w.repos.chatSessions.getOne(own);

    await w.alepha.inject(DateTimeProvider).travel(1, "minute");
    const second = await brief("Tuesday's brief.");
    expect(second.input.session!.id).not.toBe(first.input.session!.id);

    // Both briefs share the prompt's session, named after it. Both start
    // pinned (#Q6595), so the one created last comes first.
    const listed = await personal.listConversations(w.projectId, w.owner.id);
    expect(listed.items.map((it) => [it.id, it.title])).toEqual([
      [opened.roomId, "When is the next release?"],
      [briefRoom!.id, "Team notes"],
    ]);
    // On a schedule, the list of every bot shows that session and not the
    // runs' own beside it.
    await w.repos.jobs.updateMany(
      { id: { inArray: [first.id, second.id] } },
      { cause: { kind: "schedule" } },
    );
    const every = await personal.listConversations(w.projectId, w.owner.id, {
      all: true,
    });
    expect(every.items.map((it) => it.id)).toEqual([
      opened.roomId,
      briefRoom!.id,
    ]);
    const posted = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: briefRoom!.id } },
      orderBy: [{ column: "id", direction: "asc" }],
    });
    expect(posted.map((it) => it.body)).toEqual([
      "Monday's brief.",
      "Tuesday's brief.",
    ]);

    // The member's conversation is as they left it, and goes on.
    expect(
      await w.repos.chatMessages.findMany({
        where: {
          roomId: { eq: opened.roomId },
          body: { contains: "brief" },
        },
      }),
    ).toHaveLength(0);
    expect(await w.repos.chatSessions.getOne(own)).toMatchObject({
      sessionId: before.sessionId,
      workspace: before.workspace,
    });
    await w.alepha.inject(DateTimeProvider).travel(1, "minute");
    await personal.send(w.projectId, w.owner, {
      roomId: opened.roomId,
      body: "And the one after?",
    });
    const next = await lastJob();
    expect(next.id).not.toBe(second.id);
    expect(next.input.session!.id).toBe(before.sessionId);
    expect(next.input.workspace).toBe(before.workspace);

    // A reply to the brief resumes the latest run.
    await w.alepha.inject(DateTimeProvider).travel(1, "minute");
    await personal.send(w.projectId, w.owner, {
      roomId: briefRoom!.id,
      body: "Tell me more.",
    });
    const reply = await lastJob();
    expect(reply.input.session).toEqual({
      id: second.input.session!.id,
      resume: true,
    });
    expect(reply.input.workspace).toBe(second.input.workspace);
  });

  it("keeps one session per prompt and bot, even when two runs end at once (#Q6373)", async ({
    expect,
  }) => {
    const personal = w.alepha.inject(ChatPersonalRoomService);
    const created = await w.alepha
      .inject(BotService)
      .create(w.projectId, w.owner, {
        name: "ops",
        prePrompt: "Help with team notes.",
      });
    const ops = await w.repos.bots.getOne({
      where: { id: { eq: created.id } },
    });
    const of = (name: string, bot?: typeof ops) =>
      personal.promptRoom(w.projectId, w.owner.id, { name }, bot);
    const [a, b] = await Promise.all([of("team-notes"), of("team-notes")]);
    expect(b.id).toBe(a.id);
    expect((await of("weekly-status")).id).not.toBe(a.id);
    expect((await of("team-notes", ops)).agent).toBe(ops.id);
  });
});
