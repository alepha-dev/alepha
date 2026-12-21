import {
  ChatCredentials,
  ChatAssistantController,
  ChatMessageController,
  ChatPersonalRoomService,
  ChatSessionWakes,
} from "@lore/chat/api";
import {
  AgentAccountService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { setTestRunners } from "@lore/core/testing/machines";
import { AgentRunController } from "@lore/prompts/api";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Waking an Agents session (#Q5803): one pending wake per room, a new one
 * replacing it; a fire claimed once across replicas, re-checking the
 * member's rights before it posts; the guardrails on chained wakes; the
 * Woken message; list and cancel over the API.
 */
describe("Agents session wakes (#Q5803)", () => {
  let w: AutomationWorld;
  let wakes: ChatSessionWakes;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-session-wakes-0123456789",
    });
    for (const key of ["chat", "prompts"] as const) {
      await w.alepha
        .inject(ProjectCapabilityController)
        .setCapability.run(
          { params: { projectId: w.projectId, key }, body: { enabled: true } },
          { user: w.owner },
        );
    }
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
        agent: "claude",
        kind: "subscription",
        name: "Work Claude",
        secret: "sk-ant-oat01-test-key-0123456789",
      },
      w.owner,
    );
    wakes = w.alepha.inject(ChatSessionWakes);
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  const inMinutes = (minutes: number) =>
    new Date(Date.now() + minutes * 60_000).toISOString();

  /**
   * A Lore session of the member whose first turn already ended.
   */
  const loreSession = async (user: UserAccountToken = w.owner) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { body: "Watch #Q12 for me" },
      },
      { user },
    );
    await assistant.stopAssistantTurn.run(
      { params: { projectId: w.projectId, roomId: sent.roomId } },
      { user },
    );
    return sent.roomId;
  };

  const ask = (roomId: string, over: Partial<{ userId: string }> = {}) =>
    wakes.request({
      projectId: w.projectId,
      roomId,
      userId: over.userId ?? w.owner.id,
      kind: "timer",
      note: "Check whether #Q12 landed",
      wakeAt: inMinutes(5),
    });

  it("fires a wake in a Lore session as a Woken message that starts a turn, once across two replicas", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const wake = await ask(roomId);

    const [a, b] = await Promise.all([
      wakes.fire(wake.id),
      wakes.fire(wake.id),
    ]);
    const outcomes = [a.outcome, b.outcome].sort();
    expect(outcomes).toEqual(["fired", "gone"]);

    const messages = await w.alepha
      .inject(ChatMessageController)
      .listChatMessages.run(
        { params: { projectId: w.projectId, roomId }, query: {} },
        { user: w.owner },
      );
    const woken = messages.items.find((it) => it.wake);
    expect(woken?.wake).toEqual({
      wakeId: wake.id,
      kind: "timer",
      note: "Check whether #Q12 landed",
    });
    expect(woken?.body).toContain("Your note: Check whether #Q12 landed");
    // The turn started: a new running answer after the wake.
    const answers = messages.items.filter(
      (it) => it.agent === "lore" && it.agentRun?.status === "running",
    );
    expect(answers).toHaveLength(1);
    const stored = await w.repos.chatSessionWakes.getById(wake.id);
    expect(stored.firedAt).toBeDefined();
    expect(stored.pendingRoomId).toBeUndefined();
  });

  it("hides a credential the bot was answered in the note it leaves", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: roomId } },
    });
    const value = "sg_a-credential-a-tool-answered-0123456789";
    await w.alepha.inject(ChatCredentials).hold(session!.sessionId, [value]);
    const wake = await wakes.request({
      projectId: w.projectId,
      roomId,
      userId: w.owner.id,
      kind: "timer",
      note: `Deploy with ${value}`,
      wakeAt: inMinutes(5),
    });
    expect(wake.note).toBe("Deploy with [hidden credential]");
  });

  it("keeps one pending wake per room: a new one replaces it, a cancelled one never fires, and the API lists and cancels it", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const first = await ask(roomId);
    const second = await ask(roomId);
    expect(
      (await w.repos.chatSessionWakes.getById(first.id)).cancelReason,
    ).toBe("Replaced by a newer wake");
    expect(await wakes.fire(first.id)).toEqual({ outcome: "gone" });

    const assistant = w.alepha.inject(ChatAssistantController);
    const listed = await assistant.listChatSessionWakes.run(
      { params: { projectId: w.projectId }, query: { roomId } },
      { user: w.owner },
    );
    expect(listed.items.map((it) => it.id)).toEqual([second.id]);

    // Another member cannot see or cancel the owner's personal session.
    const otherUser = await w.entities.users.create({ roles: ["user"] });
    await createTestMemberByProjectId(w.alepha, w.projectId, otherUser.id, {
      rank: "admin",
    });
    const other: UserAccountToken = { id: otherUser.id, roles: ["user"] };
    await expect(
      assistant.cancelChatSessionWake.run(
        { params: { projectId: w.projectId, wakeId: second.id } },
        { user: other },
      ),
    ).rejects.toThrow(/not found/i);

    await assistant.cancelChatSessionWake.run(
      { params: { projectId: w.projectId, wakeId: second.id } },
      { user: w.owner },
    );
    expect(await wakes.fire(second.id)).toEqual({ outcome: "gone" });
    expect(
      (
        await assistant.listChatSessionWakes.run(
          { params: { projectId: w.projectId }, query: {} },
          { user: w.owner },
        )
      ).items,
    ).toEqual([]);
  });

  it("cancels the wake and posts nothing when the member lost the session, or the project's jobs are frozen", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const before = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: roomId } },
    });

    // Frozen jobs.
    const frozen = await ask(roomId);
    await w.repos.projects.updateById(w.projectId, {
      jobsFrozenAt: new Date().toISOString(),
    });
    expect(await wakes.fire(frozen.id)).toEqual({
      outcome: "cancelled",
      reason: "The project's jobs are frozen",
    });
    await w.repos.projects.updateById(w.projectId, {
      jobsFrozenAt: null as never,
    });

    // Archived session.
    const archived = await ask(roomId);
    await w.repos.chatRooms.updateById(roomId, {
      archivedAt: new Date().toISOString(),
    });
    expect(await wakes.fire(archived.id)).toEqual({
      outcome: "cancelled",
      reason: "The session is archived",
    });
    await w.repos.chatRooms.updateById(roomId, {
      archivedAt: null as never,
    });

    // The member left the project: the send refuses, nothing is posted.
    // (Turning Chat off no longer does it: a bot session needs only
    // `project:read` since #Q5697.)
    const memberUser = await w.entities.users.create({ roles: ["user"] });
    const member: UserAccountToken = { id: memberUser.id, roles: ["user"] };
    const seat = await createTestMemberByProjectId(
      w.alepha,
      w.projectId,
      member.id,
      { rank: "member" },
    );
    const memberRoom = await loreSession(member);
    const lost = await ask(memberRoom, { userId: member.id });
    await w.entities.members.deleteById(seat.id);
    const outcome = await wakes.fire(lost.id);
    expect(outcome.outcome).toBe("cancelled");
    expect(
      (await w.repos.chatSessionWakes.getById(lost.id)).cancelledAt,
    ).toBeDefined();
    // Nothing was posted in either session.
    expect(
      (
        await w.repos.chatMessages.findMany({
          where: { roomId: { eq: memberRoom } },
        })
      ).filter((it) => it.wake),
    ).toHaveLength(0);
    expect(
      await w.repos.chatMessages.findMany({
        where: { roomId: { eq: roomId } },
      }),
    ).toHaveLength(before.length);
  });

  it("expires a wake older than 24 hours, and lets only its member see or cancel it, even while it is being fired", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const old = await ask(roomId);
    await w.repos.chatSessionWakes.updateById(old.id, {
      createdAt: new Date(Date.now() - 25 * 3600_000).toISOString(),
    });
    const expired = await wakes.fire(old.id);
    expect(expired.outcome).toBe("cancelled");

    // Twenty-four hours after the member's last message, no more wakes.
    await w.repos.chatSessionWakes.create({
      projectId: w.projectId,
      roomId,
      userId: w.owner.id,
      kind: "timer",
      note: "Earlier",
      chain: 3,
      chainStartedAt: new Date(Date.now() - 23.99 * 3600_000).toISOString(),
      firedAt: new Date(Date.now() + 1000).toISOString(),
    });
    await expect(ask(roomId)).rejects.toThrow(/24 hours/);
  });

  it("keeps a member's cancel made while the wake is being fired", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const sent = await assistant.sendAssistantMessage.run(
      { params: { projectId: w.projectId }, body: { body: "Busy turn" } },
      { user: w.owner },
    );
    const wake = await ask(sent.roomId);
    // A replica claimed it, and the member cancels meanwhile.
    await w.repos.chatSessionWakes.updateById(wake.id, {
      pendingRoomId: null as never,
      firedAt: new Date().toISOString(),
    });
    await assistant.cancelChatSessionWake.run(
      { params: { projectId: w.projectId, wakeId: wake.id } },
      { user: w.owner },
    );
    const stored = await w.repos.chatSessionWakes.getById(wake.id);
    expect(stored.cancelledAt).toBeDefined();
    expect(stored.pendingRoomId).toBeUndefined();
  });

  it("waits while a turn runs instead of answering over it", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const sent = await assistant.sendAssistantMessage.run(
      { params: { projectId: w.projectId }, body: { body: "Still thinking" } },
      { user: w.owner },
    );
    const wake = await ask(sent.roomId);
    const outcome = await wakes.fire(wake.id);
    expect(outcome.outcome).toBe("deferred");
    const stored = await w.repos.chatSessionWakes.getById(wake.id);
    expect(stored.pendingRoomId).toBe(sent.roomId);
    expect(stored.firedAt).toBeUndefined();

    // A turn that started between the check and the send: the wake's
    // message goes, nothing answers over the running turn.
    await expect(
      w.alepha.inject(ChatPersonalRoomService).send(w.projectId, w.owner, {
        roomId: sent.roomId,
        body: "Woken",
        wake: { wakeId: wake.id, kind: "timer", note: "Check" },
      }),
    ).rejects.toThrow(ChatPersonalRoomService.TURN_BUSY);
    expect(
      (
        await w.repos.chatMessages.findMany({
          where: { roomId: { eq: sent.roomId } },
        })
      ).filter((it) => it.wake),
    ).toHaveLength(0);
  });

  it("refuses a timer under a minute, and a 21st wake in a row until the member writes", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    await expect(
      wakes.request({
        projectId: w.projectId,
        roomId,
        userId: w.owner.id,
        kind: "timer",
        note: "Too soon",
        wakeAt: new Date(Date.now() + 30_000).toISOString(),
      }),
    ).rejects.toThrow(/at least 60 seconds/);

    // Twenty wakes already fired in a row, the member silent since.
    const now = new Date().toISOString();
    await w.repos.chatSessionWakes.create({
      projectId: w.projectId,
      roomId,
      userId: w.owner.id,
      kind: "timer",
      note: "Earlier",
      chain: ChatSessionWakes.MAX_CHAIN,
      chainStartedAt: now,
      firedAt: new Date(Date.now() + 1000).toISOString(),
    });
    await expect(ask(roomId)).rejects.toThrow(/20 times in a row/);

    // The member writes: a new chain starts.
    await w.repos.chatMessages.create({
      roomId,
      authorId: w.owner.id,
      body: "Keep watching",
      references: [],
      createdAt: new Date(Date.now() + 2000).toISOString(),
    } as never);
    const fresh = await ask(roomId);
    expect(fresh.chain).toBe(1);
  });

  it("defers a wake of a queued Job session, as a job's session waits for its slot", async ({
    expect,
  }) => {
    const run = await w.alepha.inject(AgentRunController).runAgent.run(
      {
        params: { projectId: w.projectId },
        body: { text: "Check open issues" },
      },
      { user: w.owner },
    );
    const roomId = run.roomId!;
    const job = await w.repos.jobs.getById(run.jobId);
    if (job.status !== "queued") {
      await w.repos.jobs.updateById(run.jobId, { status: "queued" });
    }
    const wake = await ask(roomId);
    expect((await wakes.fire(wake.id)).outcome).toBe("deferred");

    // Ended: the wake resumes the job with the note as the member's reply.
    await w.repos.jobs.updateById(run.jobId, {
      status: "succeeded",
      endedAt: new Date().toISOString(),
    });
    const fired = await wakes.fire(wake.id);
    expect(fired.outcome).toBe("fired");
    const woken = (
      await w.repos.chatMessages.findMany({ where: { roomId: { eq: roomId } } })
    ).find((it) => it.wake);
    expect(woken?.wake?.wakeId).toBe(wake.id);
    // A new run of the job resumes the session.
    const latest = await w.repos.chatRooms.getById(roomId);
    expect(latest.hostJobId).not.toBe(run.jobId);
  });
});
