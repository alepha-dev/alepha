import { ChatAssistantController, ChatHostSessions } from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobService,
  ProjectSecurityService,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * The machine a member picks for a new bot session (#Q6746): it starts there,
 * and every later turn stays there, whatever the project's default is.
 */
describe("the machine of a bot session (#Q6746)", () => {
  let w: AutomationWorld;
  let assistant: ChatAssistantController;

  const runners = (models: string[]) => ({
    lanes: { write: 1, read: 1, chat: 4 },
    tools: [
      {
        name: "claude",
        kind: "agent" as const,
        found: true,
        version: "2",
        messages: true,
        models: models.map((id) => ({ id })),
      },
    ],
  });

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-session-machine-0123456789",
    });
    assistant = w.alepha.inject(ChatAssistantController);
    await setTestRunners(w.alepha, w.machineId, runners(["claude-sonnet-5-5"]));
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
    await w.alepha.stop();
  });

  /**
   * A second machine of the project, never its default: that is the oldest.
   */
  const second = () =>
    createTestMachine(w.alepha, {
      slug: "agent-2",
      projectId: w.projectId,
      createdBy: w.owner.id,
      runners: runners(["claude-haiku-5-5"]),
    });

  const session = (
    query: { roomId?: string; hostId?: string } = {},
    user: UserAccountToken = w.owner,
  ) =>
    assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query },
      { user },
    );

  const send = (
    body: { body: string; roomId?: string; hostOverride?: string },
    user: UserAccountToken = w.owner,
  ) =>
    assistant.sendAssistantMessage.run(
      { params: { projectId: w.projectId }, body },
      { user },
    );

  const rowOf = async (roomId: string) =>
    (await w.repos.chatSessions.findOne({
      where: { roomId: { eq: roomId } },
    }))!;

  /**
   * Plays the machine: the session's job answers `text`, then ends.
   */
  const answer = async (roomId: string, text: string) => {
    const row = await rowOf(roomId);
    const job = await w.repos.jobs.getById(row.jobId!);
    await ackMachineCommand(w.alepha, job.machineId!, {
      id: job.commandId!,
      status: "running",
      step: "running",
    });
    const lines = [
      { type: "system", subtype: "init", session_id: row.sessionId },
      { type: "result", result: text, session_id: row.sessionId },
    ];
    await w.alepha.inject(HostJobService).appendLog(
      { id: job.machineId! },
      {
        type: "log",
        id: job.commandId!,
        stream: "stdout",
        offset: 0,
        data: lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
      },
    );
    await w.alepha.inject(ChatHostSessions).settled();
    await ackMachineCommand(w.alepha, job.machineId!, {
      id: job.commandId!,
      status: "done",
    });
    await w.alepha.inject(ChatHostSessions).settled();
    return job;
  };

  const goOffline = (machineId: string) =>
    w.repos.machines.updateById(machineId, {
      offlineSince: w.alepha.inject(DateTimeProvider).nowISOString(),
    });

  it("offers the project's machines once there are two, opened on the one the bot would use", async ({
    expect,
  }) => {
    expect((await session()).machines).toBeUndefined();

    const other = await second();
    const fresh = await session();
    expect(fresh.machineId).toBe(w.machineId);
    expect(fresh.machines).toEqual([
      { id: w.machineId, slug: "agent-1" },
      { id: other.id, slug: "agent-2" },
    ]);
    // Another machine picked: its own models.
    const picked = await session({ hostId: other.id });
    expect(picked.machineId).toBe(other.id);
    expect(picked.availableModels.map((it) => it.id)).toEqual([
      "claude-haiku-5-5",
    ]);
  });

  it("lists an offline machine with its reason, and still names the default one when that is it", async ({
    expect,
  }) => {
    const other = await second();
    await goOffline(w.machineId);

    const fresh = await session();
    expect(fresh.unavailable?.code).toBe("host_offline");
    expect(fresh.machineId).toBe(w.machineId);
    expect(fresh.machines).toEqual([
      { id: w.machineId, slug: "agent-1", blocked: "offline" },
      { id: other.id, slug: "agent-2" },
    ]);
    // The way out: another machine answers.
    expect((await session({ hostId: other.id })).unavailable).toBeUndefined();
    await expect(send({ body: "Hello" })).rejects.toThrow(/offline/);
    const sent = await send({ body: "Hello", hostOverride: other.id });
    expect((await rowOf(sent.roomId)).hostId).toBe(other.id);
  });

  it("starts on the picked machine and stays there, a later turn, a wake and a resume included", async ({
    expect,
  }) => {
    const other = await second();
    const { roomId } = await send({ body: "First", hostOverride: other.id });
    const first = await answer(roomId, "One.");
    expect(first.machineId).toBe(other.id);
    const opened = await rowOf(roomId);
    expect(opened).toMatchObject({ hostId: other.id, hostOverride: other.id });

    // A second turn: the same conversation, resumed on the same machine.
    await send({ roomId, body: "Second" });
    const again = await answer(roomId, "Two.");
    expect(again.id).not.toBe(first.id);
    expect(again.machineId).toBe(other.id);
    expect(await rowOf(roomId)).toMatchObject({
      sessionId: opened.sessionId,
      hostId: other.id,
    });
    expect(await session({ roomId })).toMatchObject({
      machineId: other.id,
      machinePicked: true,
    });

    // A wake, Lore's own message.
    await assistant.wakeChatSessionIn.run(
      {
        params: { projectId: w.projectId },
        body: { roomId, minutes: 5, note: "Look again" },
      },
      { user: w.owner },
    );
    await w.alepha.inject(DateTimeProvider).travel(6, "minutes");
    await w.drain(["chat.wake-session"]);
    const woken = await answer(roomId, "Three.");
    expect(woken.id).not.toBe(again.id);
    expect(woken.machineId).toBe(other.id);
    expect((await rowOf(roomId)).sessionId).toBe(opened.sessionId);
  });

  it("starts again on the picked machine when its first job never opened the conversation", async ({
    expect,
  }) => {
    const other = await second();
    const { roomId } = await send({ body: "First", hostOverride: other.id });
    const lost = await rowOf(roomId);
    await assistant.stopAssistantTurn.run(
      { params: { projectId: w.projectId, roomId } },
      { user: w.owner },
    );

    await send({ roomId, body: "Second" });
    const row = await rowOf(roomId);
    expect(row.sessionId).not.toBe(lost.sessionId);
    expect(row).toMatchObject({ hostId: other.id, hostOverride: other.id });
  });

  it("says so when the picked machine goes offline, rather than moving", async ({
    expect,
  }) => {
    const other = await second();
    const { roomId } = await send({ body: "First", hostOverride: other.id });
    await answer(roomId, "One.");
    await goOffline(other.id);

    const read = await session({ roomId });
    expect(read.unavailable).toMatchObject({ code: "host_offline" });
    expect(read.unavailable?.reason).toContain("agent-2");
    expect(read.machineId).toBe(other.id);
    await expect(send({ roomId, body: "Second" })).rejects.toThrow(/agent-2/);
    expect((await rowOf(roomId)).hostId).toBe(other.id);
  });

  it("refuses a machine of another project, a pick on an open session, and one without machine:read", async ({
    expect,
  }) => {
    await second();
    const foreign = await createTestMachine(w.alepha, {
      slug: "elsewhere",
      createdBy: w.owner.id,
      runners: runners(["claude-sonnet-5-5"]),
    });
    await expect(
      send({ body: "Hello", hostOverride: foreign.id }),
    ).rejects.toThrow(/not one this project may use/);
    expect(await w.repos.chatSessions.findMany({})).toEqual([]);

    const { roomId } = await send({ body: "First" });
    expect((await session({ roomId })).machinePicked).toBeUndefined();
    await expect(
      send({ roomId, body: "Second", hostOverride: w.machineId }),
    ).rejects.toThrow(/stays on the machine it started on/);

    const guest = await w.entities.users.create({ roles: ["user"] });
    // Its own context, as `createPresetRanks` says.
    await w.alepha.context.run(async () =>
      w.alepha.inject(RankService).save(
        await w.alepha
          .inject(ProjectSecurityService)
          .organizationIdOf(w.projectId),
        {
          key: "no-machines",
          name: "No machines",
          permissions: ["project:read"],
        },
        w.owner,
      ),
    );
    await createTestMemberByProjectId(w.alepha, w.projectId, guest.id, {
      rank: "no-machines",
    });
    const token: UserAccountToken = { id: guest.id, roles: ["user"] };
    const read = await session({}, token);
    expect(read.machines).toBeUndefined();
    await expect(session({ hostId: w.machineId }, token)).rejects.toThrow(
      /machine:read/,
    );
    await expect(
      send({ body: "Hello", hostOverride: w.machineId }, token),
    ).rejects.toThrow(/machine:read/);
  });
});
