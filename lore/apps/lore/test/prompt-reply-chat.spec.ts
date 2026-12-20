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
import { createTestMember, createTestProject } from "@lore/core/testing";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { PromptController, PromptRunService } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A `room` arg posts a succeeded prompt run's final reply into a chat room as
 * `prompts.chatAgent` (else `@lore`), seeds `chat_sessions` with the job's
 * exact workspace for `--resume`, checks private-room access at post time, and
 * registers the built-in `daily-brief` prompt (#E202, #Q4900), a `@triage`
 * run whose room is optional since #Q5704.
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

  it("registers daily-brief as @triage's, Chat on or off (manual by default, schedule-ready, its room optional)", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const listed = await prompts.listPrompts.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    const brief = listed.items.find((it) => it.name === "daily-brief");
    expect(brief).toMatchObject({
      name: "daily-brief",
      builtin: true,
      on: "manual",
      source: "none",
      args: [{ name: "room", type: "room", optional: true }],
      bot: "triage",
    });

    // Supports schedule configuration with room=personal.
    const scheduled = await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "daily-brief" },
        body: {
          on: "daily@8",
          argValues: { room: "personal" },
        },
      },
      { user: w.owner },
    );
    expect(scheduled.on).toBe("daily@8");
    expect(scheduled.argValues).toEqual({ room: "personal" });

    // Listed on a project with Chat off too (#Q5704): with Plan off as
    // well, `@triage` cannot run there, so it runs as `@job`.
    const noChat = await createTestProject(w.alepha, {
      capabilities: [{ key: "prompts" }],
    });
    await createTestMember(w.alepha, noChat, w.owner.id);
    const withoutChat = await prompts.listPrompts.run(
      { params: { projectId: noChat.id } },
      { user: w.owner },
    );
    const offBrief = withoutChat.items.find((it) => it.name === "daily-brief");
    expect(offBrief).toBeDefined();
    expect(offBrief?.bot).toBeUndefined();
  });

  it("posts daily-brief into a room as @lore (or chatAgent) and resumes the prompt's session in its exact workspace", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const runs = w.alepha.inject(PromptRunService);
    const rooms = w.alepha.inject(ChatRoomService);
    const messages = w.alepha.inject(ChatMessageController);
    const agents = w.alepha.inject(BotService);

    const general = await rooms.ensureGeneral(w.projectId, w.owner.id);
    const ops = await agents.create(w.projectId, w.owner, {
      handle: "ops",
      name: "Ops Bot",
      prePrompt: "Help with daily briefs.",
    });

    const updated = await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "daily-brief" },
        body: { chatAgent: "@ops" },
      },
      { user: w.owner },
    );
    expect(updated.chatAgent).toBe("ops");

    // Options list includes personal + visible rooms.
    const options = await prompts.listPromptArgOptions.run(
      {
        params: { projectId: w.projectId, name: "daily-brief", arg: "room" },
      },
      { user: w.owner },
    );
    expect(options.items[0]).toEqual({ value: "personal", label: "Personal" });
    expect(options.items.some((it) => it.value === general.id)).toBe(true);

    // Run daily-brief targeting #general by name.
    const started = await runs.run(w.projectId, w.owner, "daily-brief", {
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
      result: "## Daily brief\n\nTwo quests shipped since yesterday.",
    });

    const roomMessages = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: general.id } },
    });
    expect(roomMessages).toHaveLength(1);
    expect(roomMessages[0]).toMatchObject({
      agent: "ops",
      agentId: ops.id,
      body: "## Daily brief\n\nTwo quests shipped since yesterday.",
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

  it("posts into the starter's personal room when room=personal, and refuses private rooms after removal", async ({
    expect,
  }) => {
    const runs = w.alepha.inject(PromptRunService);
    const rooms = w.alepha.inject(ChatRoomService);
    const personal = w.alepha.inject(ChatPersonalRoomService);

    // 1. Personal room post (default @lore).
    const personalRun = await runs.run(w.projectId, w.owner, "daily-brief", {
      args: { room: "personal" },
    });
    await end(personalRun.jobId, "done", {
      result: "All quiet today.",
    });

    const personalRoom = await personal.defaultRoom(w.projectId, w.owner.id);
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
    const privateRun = await runs.run(w.projectId, w.owner, "daily-brief", {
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
    const failedRun = await runs.run(w.projectId, w.owner, "daily-brief", {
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
    const personal = w.alepha.inject(ChatPersonalRoomService);
    const quiet = await runs.run(w.projectId, w.owner, "daily-brief", {
      args: { room: "personal" },
    });
    await end(quiet.jobId, "done", {
      result: "Checked every quest.\n\nNOTHING_TO_REPORT\n",
    });
    const room = await personal.defaultRoom(w.projectId, w.owner.id);
    expect(
      await w.repos.chatMessages.findMany({
        where: { roomId: { eq: room.id } },
      }),
    ).toHaveLength(0);
  });
});
