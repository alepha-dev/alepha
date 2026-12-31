import {
  BotEngine,
  ChatAssistantController,
  ChatHostSessions,
} from "@lore/chat/api";
import {
  AgentAccountService,
  type AgentHostRef,
  HostJobService,
  MachineConsoleService,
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

  it("lists an offline machine with its reason, and starts a new session on the online one (#E274)", async ({
    expect,
  }) => {
    const other = await second();
    await goOffline(w.machineId);

    // Auto takes the machine that can answer: the default no longer counts.
    const fresh = await session();
    expect(fresh.unavailable).toBeUndefined();
    expect(fresh.machineId).toBe(other.id);
    expect(fresh.machines).toEqual([
      { id: w.machineId, slug: "agent-1", blocked: "offline" },
      { id: other.id, slug: "agent-2" },
    ]);
    // Picked by hand, the offline machine says so.
    expect((await session({ hostId: w.machineId })).unavailable?.code).toBe(
      "host_offline",
    );
    await expect(
      send({ body: "Hello", hostOverride: w.machineId }),
    ).rejects.toThrow(/offline/);
    const sent = await send({ body: "Hello" });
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

  describe("Auto (#Q6752, #E274)", () => {
    const cpu = (machineId: string, percent: number) =>
      w.repos.machines.updateById(machineId, {
        gauges: { "cpu.percent": percent },
      });
    const setRuns = (slug: string, value: "auto" | "spare" | "named") =>
      w.alepha
        .inject(MachineConsoleService)
        .setNewRuns(w.projectId, slug, value);

    it("starts a new session on the least busy machine that can chat, Auto before Spare, never By name", async ({
      expect,
    }) => {
      const other = await second();
      await cpu(w.machineId, 80);
      await cpu(other.id, 10);
      expect((await session()).machineId).toBe(other.id);
      // Spare only when no Auto machine fits, however idle.
      await setRuns("agent-2", "spare");
      expect((await session()).machineId).toBe(w.machineId);
      // By name never, even with nothing else to take it.
      await setRuns("agent-2", "named");
      await goOffline(w.machineId);
      expect((await session()).unavailable?.code).toBe("host_offline");
      await setRuns("agent-1", "named");
      expect((await session()).unavailable).toMatchObject({
        code: "no_host",
        reason: expect.stringContaining("Auto or Spare"),
      });
    });

    it("never starts a new session on a machine whose link just closed, before it is marked offline", async ({
      expect,
    }) => {
      const other = await second();
      await cpu(w.machineId, 80);
      await cpu(other.id, 10);
      // `agent-2` is the least busy, and its link closed a moment ago.
      await w.repos.machines.updateById(other.id, {
        disconnectedAt: w.alepha
          .inject(DateTimeProvider)
          .now()
          .add(1, "second")
          .toISOString(),
      });
      expect((await session()).machineId).toBe(w.machineId);
    });

    it("keeps a session on its machine when another becomes less busy, a later turn and a wake included", async ({
      expect,
    }) => {
      const other = await second();
      await cpu(w.machineId, 80);
      await cpu(other.id, 10);
      const { roomId } = await send({ body: "First" });
      const first = await answer(roomId, "One.");
      expect(first.machineId).toBe(other.id);
      const opened = await rowOf(roomId);
      expect(opened.hostOverride).toBeUndefined();

      await cpu(w.machineId, 0);
      await cpu(other.id, 95);
      expect((await session()).machineId).toBe(w.machineId);
      expect((await session({ roomId })).machineId).toBe(other.id);
      await send({ roomId, body: "Second" });
      const again = await answer(roomId, "Two.");
      expect(again.machineId).toBe(other.id);
      expect((await rowOf(roomId)).sessionId).toBe(opened.sessionId);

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
      expect(woken.machineId).toBe(other.id);
      expect((await rowOf(roomId)).sessionId).toBe(opened.sessionId);
    });

    it("never takes a machine whose chat lane is 0, and with every chat lane full starts on the least busy", async ({
      expect,
    }) => {
      const other = await second();
      await cpu(w.machineId, 80);
      await cpu(other.id, 10);
      await setTestRunners(w.alepha, other.id, {
        ...runners(["claude-haiku-5-5"]),
        lanes: { write: 1, read: 1, chat: 0 },
      });
      expect((await session()).machineId).toBe(w.machineId);

      // One chat slot each: the first two sessions take one each, the
      // third waits on the less busy machine.
      await setTestRunners(w.alepha, w.machineId, {
        ...runners(["claude-sonnet-5-5"]),
        lanes: { write: 1, read: 1, chat: 1 },
      });
      await setTestRunners(w.alepha, other.id, {
        ...runners(["claude-haiku-5-5"]),
        lanes: { write: 1, read: 1, chat: 1 },
      });
      const a = await send({ body: "A" });
      const b = await send({ body: "B" });
      const c = await send({ body: "C" });
      expect((await rowOf(a.roomId)).hostId).toBe(other.id);
      expect((await rowOf(b.roomId)).hostId).toBe(w.machineId);
      expect((await rowOf(c.roomId)).hostId).toBe(other.id);
    });

    it("starts a session again on another machine when its machine left the project, and keeps one whose machine is offline", async ({
      expect,
    }) => {
      const lent = await createTestMachine(w.alepha, {
        slug: "lent",
        createdBy: w.owner.id,
        runners: runners(["claude-sonnet-5-5"]),
        lendTo: [w.projectId],
      });
      await cpu(w.machineId, 80);
      await cpu(lent.id, 10);
      const { roomId } = await send({ body: "First" });
      await answer(roomId, "One.");
      const opened = await rowOf(roomId);
      expect(opened.hostId).toBe(lent.id);

      // Offline: it says so and stays.
      await goOffline(lent.id);
      const read = await session({ roomId });
      expect(read.unavailable?.code).toBe("host_offline");
      expect(read.machineId).toBe(lent.id);

      // Its loan ends: the next turn starts again on another machine.
      await w.repos.machines.updateById(lent.id, {
        offlineSince: null as never,
      });
      await w.alepha
        .inject(MachineConsoleService)
        .unlend((await w.repos.machines.getById(lent.id))!, w.projectId);
      await send({ roomId, body: "Second" });
      const moved = await rowOf(roomId);
      expect(moved.hostId).toBe(w.machineId);
      expect(moved.sessionId).not.toBe(opened.sessionId);
    });

    it("checks a bot with no machine against what its Auto and Spare machines have together", ({
      expect,
    }) => {
      const host = (
        slug: string,
        newRuns: "auto" | "spare" | "named",
        extra: Partial<AgentHostRef> = {},
      ): AgentHostRef => ({ id: slug, slug, newRuns, ...extra });
      const pooled = BotEngine.poolHost([
        host("a", "auto", {
          agents: ["claude"],
          signedOutAgents: ["claude"],
          hostAgentModels: { claude: [{ id: "m1" }] },
        }),
        host("s", "spare", {
          agents: ["claude", "copilot"],
          signedOutAgents: [],
          hostAgentModels: { claude: [{ id: "m2" }] },
        }),
        host("n", "named", { agents: ["codex"] }),
      ]);
      expect(pooled?.agents).toEqual(["claude", "copilot"]);
      expect(pooled?.signedOutAgents).toBeUndefined();
      expect(pooled?.hostAgentModels?.claude?.map((it) => it.id)).toEqual([
        "m1",
        "m2",
      ]);
      expect(BotEngine.poolHost([host("n", "named")])).toBeUndefined();
    });
  });
});
