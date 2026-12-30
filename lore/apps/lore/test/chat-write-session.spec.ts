import { randomUUID } from "node:crypto";

import {
  BotController,
  BotRunner,
  ChatAssistantController,
  ChatHostSessions,
  ChatMessageController,
  ChatPersonalRoomService,
  ChatRoomController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  AgentJobs,
  HostJobService,
  MachineCommandService,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { createTestQuest } from "@lore/plan/testing";
import { AgentRunPreamble } from "@lore/prompts/api";
import { RankService } from "alepha/api/organizations";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A bot session that writes (#E262, #Q6491): its jobs keep the chat lane,
 * work in one worktree resumed at every message, are told the write rules,
 * and leave their quests in progress when they end.
 */
describe("a bot session that writes (#Q6491)", () => {
  const INIT = { type: "system", subtype: "init", model: "claude-opus-5-5" };
  const RESULT = {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Done.",
  };

  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-write-session-0123456789",
    });
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    await w.alepha.inject(ProjectController).updateProjectById.run(
      {
        params: { id: w.projectId },
        body: { repositoryUrl: "https://github.com/acme/app" },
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
    await w.repos.machines.updateById(w.machineId, { version: "1.8.0" });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        agent: "claude",
        kind: "subscription",
        name: "Work Claude",
        secret: "sk-ant-oat01-test-key-0123456789",
      },
      w.owner,
    );
  });

  afterEach(async () => {
    await w.stop();
  });

  const send = async (
    body: string,
    input: {
      roomId?: string;
      modelOverride?: string;
      sourceOverride?: "write" | "none" | null;
    } = {},
  ) => {
    const sent = await w.alepha
      .inject(ChatPersonalRoomService)
      .send(w.projectId, w.owner, { body, ...input });
    const session = await w.repos.chatSessions.getOne({
      where: { roomId: { eq: sent.roomId } },
    });
    return { roomId: sent.roomId, answer: sent.answer!, session };
  };
  const jobOf = async (jobId: string | undefined) =>
    w.repos.jobs.getById(jobId!);
  const say = async (jobId: string, lines: unknown[], offset = 0) => {
    const job = await jobOf(jobId);
    const data = `${lines.map((it) => JSON.stringify(it)).join("\n")}\n`;
    await w.alepha
      .inject(HostJobService)
      .appendLog(
        { id: w.machineId },
        { type: "log", id: job.commandId!, stream: "stdout", offset, data },
      );
    await w.alepha.inject(ChatHostSessions).settled();
    return offset + Buffer.byteLength(data, "utf8");
  };
  const end = async (
    jobId: string,
    status: "done" | "failed" | "timed_out" | "cancelled" = "done",
    warning?: string,
  ) => {
    const job = await jobOf(jobId);
    await endTestJob(w.alepha, w.machineId, job.commandId!, {
      status,
      ...(status === "done" ? { exitCode: 0 } : {}),
      ...(warning ? { warning } : {}),
    });
    await w.alepha.inject(ChatHostSessions).settled();
  };

  it("runs in the chat lane with a prompt's time limit and the project's setup, and leaves a session that reads as it was", async ({
    expect,
  }) => {
    const { session, answer } = await send("Fix the typo", {
      sourceOverride: "write",
    });
    expect(session.sourceOverride).toBe("write");
    const job = await jobOf(answer.agentRun!.jobId);
    expect(job.input).toMatchObject({
      lane: "chat",
      workspace: `chat-${session.sessionId}`,
      timeoutSeconds: 4 * 3600,
      session: { id: session.sessionId },
      source: {
        mode: "write",
        branch: `scratch/chat-${session.sessionId}`,
      },
    });
    expect(job.input.source).not.toHaveProperty("resume");

    const read = await send("What is this?");
    const readJob = await jobOf(read.answer.agentRun!.jobId);
    expect(readJob.input).toMatchObject({ lane: "chat", timeoutSeconds: 3600 });
    expect(readJob.input.source).toEqual({ mode: "read" });
    expect(readJob.input.prompt).toContain("It is read-only");
    expect(readJob.input.prompt).not.toContain("git worktree");
  });

  it("resumes the same worktree on the same branch at every message, and says to look at it first", async ({
    expect,
  }) => {
    const first = await send("Fix the typo", { sourceOverride: "write" });
    const firstJob = await jobOf(first.session.jobId);
    expect(firstJob.input.prompt).not.toContain(ChatHostSessions.WORKTREE_NOTE);
    await say(firstJob.id, [INIT, RESULT]);
    await end(firstJob.id);

    const second = await send("And the other one", { roomId: first.roomId });
    expect(second.session.sourceOverride).toBe("write");
    const secondJob = await jobOf(second.session.jobId);
    expect(secondJob.id).not.toBe(firstJob.id);
    expect(secondJob.input).toMatchObject({
      workspace: firstJob.input.workspace,
      session: { id: first.session.sessionId, resume: true },
      source: {
        mode: "write",
        branch: firstJob.input.source!.branch,
        resume: true,
      },
    });
    expect(
      secondJob.input.prompt!.startsWith(ChatHostSessions.WORKTREE_NOTE),
    ).toBe(true);
    expect(secondJob.input.prompt).toContain("And the other one");
  });

  it("keeps its worktree when the conversation starts again on the same host and agent", async ({
    expect,
  }) => {
    const first = await send("Fix the typo", { sourceOverride: "write" });
    // Failed before the agent opened the conversation.
    await end(first.session.jobId!, "failed");

    const again = await send("Once more", { roomId: first.roomId });
    expect(again.session.sessionId).not.toBe(first.session.sessionId);
    expect(again.session.workspace).toBe(first.session.workspace);
    const job = await jobOf(again.session.jobId);
    expect(job.input).toMatchObject({
      workspace: `chat-${first.session.sessionId}`,
      session: { id: again.session.sessionId },
      source: {
        mode: "write",
        branch: `scratch/chat-${first.session.sessionId}`,
        resume: true,
      },
    });
    expect(job.input.prompt).toContain(ChatHostSessions.WORKTREE_NOTE);
    expect(job.input.prompt).toContain("## Lore chat rules");
  });

  it("refuses a change to or from read-write after the first message (#Q6477)", async ({
    expect,
  }) => {
    const read = await send("What is this?");
    await say(read.session.jobId!, [INIT, RESULT]);
    await end(read.session.jobId!);
    const picked = ChatHostSessions.WRITE_IS_FOR_GOOD;
    await expect(
      send("Fix it", { roomId: read.roomId, sourceOverride: "write" }),
    ).rejects.toThrow(picked);
    // Nor does it stop reading (#Q6597).
    const still = await send("Go on", {
      roomId: read.roomId,
      sourceOverride: "none",
    });
    expect(still.session.sourceOverride).toBeUndefined();
    expect((await jobOf(still.session.jobId)).input.source).toEqual({
      mode: "read",
    });

    const write = await send("Fix it", { sourceOverride: "write" });
    await say(write.session.jobId!, [INIT, RESULT]);
    await end(write.session.jobId!);
    await expect(
      send("Read", { roomId: write.roomId, sourceOverride: "none" }),
    ).rejects.toThrow(picked);
  });

  it("keeps the model and the source of a session that is lost and starts again (#Q6597)", async ({
    expect,
  }) => {
    const first = await send("What is this?", {
      modelOverride: "claude-haiku-5-5",
      sourceOverride: "none",
    });
    // Failed before the agent opened the conversation.
    await end(first.session.jobId!, "failed");

    const again = await send("Once more", {
      roomId: first.roomId,
      modelOverride: "claude-opus-5-6",
      sourceOverride: null,
    });
    expect(again.session.sessionId).not.toBe(first.session.sessionId);
    expect(again.session.modelOverride).toBe("claude-haiku-5-5");
    expect(again.session.sourceOverride).toBe("none");
    const job = await jobOf(again.session.jobId);
    expect(job.input.model).toBe("claude-haiku-5-5");
    expect(job.input.source).toEqual({ mode: "none" });
  });

  it("asks machine:read and quest:update at every message, and keeps nothing of a refused one (#Q6477)", async ({
    expect,
  }) => {
    const created = await w.entities.users.create({
      roles: ["user"],
      email: "writer@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, created.id, {
      rank: "member",
    });
    const user = {
      id: created.id,
      email: created.email,
      roles: ["user"],
    } as UserAccountToken;
    const assistant = w.alepha.inject(ChatAssistantController);
    const post = (body: Record<string, unknown>) =>
      assistant.sendAssistantMessage.run(
        {
          params: { projectId: w.projectId },
          body: { body: "Fix it", ...body },
        },
        { user },
      );

    const sent = await post({ sourceOverride: "write" });
    const session = await w.repos.chatSessions.getOne({
      where: { roomId: { eq: sent.roomId } },
    });
    expect(session.sourceOverride).toBe("write");
    await say(session.jobId!, [INIT, RESULT]);
    await end(session.jobId!);

    const { organizationId } = await createTestMemberByProjectId(
      w.alepha,
      w.projectId,
      w.owner.id,
    );
    const before = await w.repos.chatMessages.count();
    const rooms = await w.repos.chatRooms.count();
    for (const [held, lacks] of [
      ["quest:update", "machine:read"],
      ["machine:read", "quest:update"],
    ] as const) {
      const key = `lacks-${lacks.replace(":", "-")}`;
      await w.alepha.inject(RankService).save(
        organizationId,
        {
          key,
          name: key,
          permissions: ["project:read", "quest:read", "ai:chat", held],
        },
        w.owner,
      );
      await createTestMemberByProjectId(w.alepha, w.projectId, created.id, {
        rank: key,
      });
      const refusal = `A read-write session requires the ${lacks} permission`;
      await expect(post({ roomId: sent.roomId })).rejects.toThrow(refusal);
      await expect(post({ sourceOverride: "write" })).rejects.toThrow(refusal);
      // Reading is still theirs.
      await expect(
        assistant.getAssistantSession.run(
          {
            params: { projectId: w.projectId },
            query: { roomId: sent.roomId },
          },
          { user },
        ),
      ).resolves.toMatchObject({ source: "write" });
    }
    expect(await w.repos.chatMessages.count()).toBe(before);
    expect(await w.repos.chatRooms.count()).toBe(rooms);
  });

  it("offers it with a bot that reads the code only, and never in a chat room (#Q6477)", async ({
    expect,
  }) => {
    const bots = w.alepha.inject(BotController);
    const { id } = await bots.createBot.run(
      {
        params: { projectId: w.projectId },
        body: { name: "Mute", source: "none" },
      },
      { user: w.owner },
    );
    const assistant = w.alepha.inject(ChatAssistantController);
    await expect(
      assistant.sendAssistantMessage.run(
        {
          params: { projectId: w.projectId },
          body: { body: "Fix it", agentId: id, sourceOverride: "write" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow("does not read the project's code");

    const rooms = await w.alepha
      .inject(ChatRoomController)
      .listChatRooms.run(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      );
    const general = rooms.items.find((it) => it.name === "general")!;
    await w.alepha.inject(ChatMessageController).sendChatMessage.run(
      {
        params: { projectId: w.projectId, roomId: general.id },
        body: { body: "@lore fix it" },
      },
      { user: w.owner },
    );
    await w.alepha.inject(BotRunner).settled();
    const session = await w.repos.chatSessions.getOne({
      where: { roomId: { eq: general.id } },
    });
    expect((await jobOf(session.jobId)).input.source).toEqual({
      mode: "read",
    });
  });

  it("shows the branch it started on, as a prompt's session does (#Q6477)", async ({
    expect,
  }) => {
    const { roomId, session } = await send("Fix it", {
      sourceOverride: "write",
    });
    const shown = await w.alepha
      .inject(ChatAssistantController)
      .getAssistantSession.run(
        { params: { projectId: w.projectId }, query: { roomId } },
        { user: w.owner },
      );
    expect(shown).toMatchObject({
      source: "write",
      sourceOverride: "write",
      defaultSource: "read",
      workspace: session.workspace,
      ref: `scratch/${session.workspace}`,
    });
  });

  it("is told the write rules of a run, never that nobody reads its chat", async ({
    expect,
  }) => {
    const { session } = await send("Fix the typo", { sourceOverride: "write" });
    const prompt = (await jobOf(session.jobId)).input.prompt!;
    for (const rule of await w.alepha.inject(AgentJobs).writeRules({
      projectId: w.projectId,
      branch: `scratch/${session.workspace}`,
    })) {
      expect(prompt).toContain(rule);
    }
    expect(prompt).toContain("on its own branch `q/<id>`");
    expect(prompt).toContain("on `e/<n>`");
    expect(prompt).toContain("Accept a quest before you push");
    expect(prompt).toContain("Push before you finish");
    expect(prompt).toContain(AgentRunPreamble.TEMP);
    expect(prompt).toContain(AgentRunPreamble.BROWSER);
    expect(prompt).not.toContain(AgentRunPreamble.ONE_SHOT);
    expect(prompt).not.toContain("It is read-only");
  });

  it("leaves a quest in progress on its member however the job ends", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    let roomId: string | undefined;
    for (const status of [
      "done",
      "timed_out",
      "failed",
      "cancelled",
    ] as const) {
      const { session, ...sent } = await send(
        "Go on",
        roomId ? { roomId } : { sourceOverride: "write" },
      );
      roomId = sent.roomId;
      const now = new Date().toISOString();
      const quest = await createTestQuest(w.alepha, project, {
        acceptedAt: now,
        acceptedBy: w.owner.id,
        agentJobId: session.jobId,
        agentName: "claude",
        history: [{ at: now, by: w.owner.id, action: "assigned" }],
      });
      await w.repos.events.create({
        projectId: w.projectId,
        name: "quest.assigned",
        subjectKind: "quest",
        subjectId: String(quest.shortId),
        fields: {},
        actorId: w.owner.id,
        jobId: session.jobId,
        occurredAt: now,
      });
      await say(session.jobId!, [INIT, RESULT]);
      await end(session.jobId!, status);

      const after = await w.repos.quests.getById(quest.id);
      expect(after.acceptedAt, status).toBeDefined();
      expect(after.acceptedBy, status).toBe(w.owner.id);
      expect(after.completedAt, status).toBeUndefined();
      expect(after.agentJobId, status).toBeUndefined();
      expect(
        await w.repos.comments.findMany({
          where: {
            subjectType: { eq: "quest" },
            subjectId: { eq: quest.id },
          },
        }),
        status,
      ).toEqual([]);
    }
  });

  it("closes idle as a success with a quest in progress, and answers a message sent during the close", async ({
    expect,
  }) => {
    const first = await send("Fix the typo", { sourceOverride: "write" });
    const jobId = first.session.jobId!;
    await say(jobId, [INIT, RESULT]);
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    await createTestQuest(w.alepha, project, {
      acceptedAt: new Date().toISOString(),
      acceptedBy: w.owner.id,
      agentJobId: jobId,
    });

    // Sent to the live job, which closes before it reads it.
    const during = await send("One more thing", { roomId: first.roomId });
    expect(during.session.jobId).toBe(jobId);
    expect(during.session.pendingMessage).toContain("One more thing");
    await end(jobId);
    expect((await jobOf(jobId)).status).toBe("succeeded");

    const after = await w.repos.chatSessions.getById(first.session.id);
    expect(after.jobId).toBeTruthy();
    expect(after.jobId).not.toBe(jobId);
    const next = await jobOf(after.jobId);
    expect(next.input.prompt).toContain("One more thing");
    expect(next.input.source).toMatchObject({ mode: "write", resume: true });
    expect(next.input.lane).toBe("chat");
    await ackMachineCommand(w.alepha, w.machineId, {
      id: next.commandId!,
      status: "running",
    });
    await say(next.id, [INIT, { ...RESULT, result: "Also done." }]);
    const answer = await w.repos.chatMessages.getById(during.answer.id);
    expect(answer.body).toBe("Also done.");
    expect(answer.agentRun?.status).toBe("done");
  });

  describe("what it has not pushed (#Q6492)", () => {
    const WARNING =
      "kept acme/chat-x, 2 unpushed commit(s) and 3 uncommitted change(s)";
    const ttl = async (machineId: string, workspaceTtl: string) => {
      const row = await w.repos.inventories.getOne({
        where: { machineId: { eq: machineId } },
      });
      await w.repos.inventories.updateById(row.id, {
        data: {
          ...row.data,
          runners: { ...row.data.runners!, workspaceTtl },
        },
      });
    };
    const keptOf = async (roomId: string) =>
      (
        await w.alepha
          .inject(ChatAssistantController)
          .getAssistantSession.run(
            { params: { projectId: w.projectId }, query: { roomId } },
            { user: w.owner },
          )
      ).kept;
    // Bay's running ack names the commit once the worktree is there.
    const work = async (jobId: string) => {
      await w.alepha.inject(MachineCommandService).ack(w.machineId, {
        type: "ack",
        id: (await jobOf(jobId)).commandId!,
        status: "running",
        commit: "a".repeat(40),
      });
      await say(jobId, [INIT, RESULT]);
    };
    const DAY = 86_400_000;

    it("says how much, and the day its host's own setting deletes it, once no job runs", async ({
      expect,
    }) => {
      await ttl(w.machineId, "3d");
      const { roomId, session } = await send("Fix it", {
        sourceOverride: "write",
      });
      await work(session.jobId!);
      expect(await keptOf(roomId)).toBeUndefined();
      await end(session.jobId!, "done", WARNING);

      const { endedAt } = await jobOf(session.jobId);
      const deletesAt = new Date(Date.parse(endedAt!) + 3 * DAY).toISOString();
      expect(await keptOf(roomId)).toEqual([
        expect.objectContaining({
          state: "kept",
          here: true,
          commits: 2,
          changes: 3,
          deletesAt,
        }),
      ]);
      await ttl(w.machineId, "0d");
      expect((await keptOf(roomId))![0]).toMatchObject({ state: "forever" });
      expect((await keptOf(roomId))![0]).not.toHaveProperty("deletesAt");

      // Nothing is said while the next message is worked on, and nothing
      // once everything is pushed.
      const next = await send("Push it", { roomId });
      expect(await keptOf(roomId)).toBeUndefined();
      await work(next.session.jobId!);
      await end(next.session.jobId!);
      expect(await keptOf(roomId)).toBeUndefined();
    });

    it("says the work is gone once the day is past", async ({ expect }) => {
      await ttl(w.machineId, "7d");
      const { roomId, session } = await send("Fix it", {
        sourceOverride: "write",
      });
      await work(session.jobId!);
      await end(session.jobId!, "timed_out", WARNING);
      const row = await w.repos.chatSessions.getById(session.id);
      await w.repos.chatSessions.updateById(row.id, {
        keptWork: row.keptWork!.map((it) => ({
          ...it,
          endedAt: new Date(Date.now() - 8 * DAY).toISOString(),
        })),
      });
      expect(await keptOf(roomId)).toEqual([
        expect.objectContaining({ state: "deleted", commits: 2 }),
      ]);
    });

    it("keeps saying it after a job that ended before the worktree", async ({
      expect,
    }) => {
      const { roomId, session } = await send("Fix it", {
        sourceOverride: "write",
      });
      await work(session.jobId!);
      await end(session.jobId!, "done", WARNING);
      const next = await send("Go on", { roomId });
      await end(next.session.jobId!, "failed");
      expect(await keptOf(roomId)).toEqual([
        expect.objectContaining({ here: true, commits: 2, changes: 3 }),
      ]);
    });

    it("does not take a job its host lost for a clean worktree", async ({
      expect,
    }) => {
      const { roomId, session } = await send("Fix it", {
        sourceOverride: "write",
      });
      await work(session.jobId!);
      await w.alepha.inject(MachineCommandService).ack(w.machineId, {
        type: "ack",
        id: (await jobOf(session.jobId)).commandId!,
        status: "failed",
        step: "lost",
        reason: "lost: bay restarted while this job ran",
      });
      await w.alepha.inject(ChatHostSessions).settled();
      expect((await jobOf(session.jobId)).status).toBe("failed");
      expect(await keptOf(roomId)).toEqual([
        expect.objectContaining({ state: "kept", here: true, unread: true }),
      ]);
    });

    it("names the host a moved session left it on, the end of its open job included", async ({
      expect,
    }) => {
      const { roomId, session } = await send("Fix it", {
        sourceOverride: "write",
      });
      await work(session.jobId!);
      const old = await w.repos.machines.getById(w.machineId);

      // The session's host is another machine from now on.
      const elsewhere = randomUUID();
      const moved = randomUUID();
      await w.repos.chatSessions.updateById(session.id, {
        hostId: elsewhere,
        sessionId: moved,
        workspace: `chat-${moved}`,
        jobId: null as never,
      });
      expect(await keptOf(roomId)).toBeUndefined();
      await end(session.jobId!, "done", WARNING);
      expect(await keptOf(roomId)).toEqual([
        expect.objectContaining({
          state: "kept",
          here: false,
          machine: old.label || old.slug,
          commits: 2,
          changes: 3,
        }),
      ]);

      // Said to be gone for a while, not for good.
      await ttl(w.machineId, "1d");
      const age = async (days: number) => {
        const row = await w.repos.chatSessions.getById(session.id);
        await w.repos.chatSessions.updateById(row.id, {
          keptWork: row.keptWork!.map((it) => ({
            ...it,
            endedAt: new Date(Date.now() - days * DAY).toISOString(),
          })),
        });
        return keptOf(roomId);
      };
      expect(await age(3)).toEqual([
        expect.objectContaining({ state: "deleted", here: false }),
      ]);
      expect(await age(9)).toBeUndefined();
    });
  });

  it("is refused on a Bay too old for it, with the version to upgrade to", async ({
    expect,
  }) => {
    await w.repos.machines.updateById(w.machineId, { version: "1.7.0" });
    const { answer } = await send("Fix the typo", { sourceOverride: "write" });
    await w.alepha.inject(ChatHostSessions).settled();
    const failed = await w.repos.chatMessages.getById(answer.id);
    expect(failed.agentRun?.status).toBe("failed");
    expect(failed.body).toContain(
      "runs Bay 1.7.0, which does not support read-write bot sessions (requires Bay >= 1.8.0): upgrade the machine",
    );

    // One that reads still runs there.
    const read = await send("What is this?");
    expect(read.answer.agentRun?.status).toBe("running");
  });
});
