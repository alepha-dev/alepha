import { ChatAssistantController, ChatSessionWakes } from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { setTestRunners } from "@lore/core/testing/machines";
import { QuestController } from "@lore/plan/api";
import { AgentRunController } from "@lore/prompts/api";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A bot's wake on an event (#Q5804): `quest.status_changed` on every quest
 * transition, `agent.job.cancelled` beside the other job ends, and
 * `session_wake_on`, whose wake the `chat-wakes` listener fires once, for
 * its one quest (and target status) or job only.
 */
describe("Agents session event wakes (#Q5804)", () => {
  let w: AutomationWorld;
  let wakes: ChatSessionWakes;
  let assistant: ChatAssistantController;
  let quests: QuestController;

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
    assistant = w.alepha.inject(ChatAssistantController);
    quests = w.alepha.inject(QuestController);
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  const loreSession = async () => {
    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { body: "Tell me when it lands" },
      },
      { user: w.owner },
    );
    await assistant.stopAssistantTurn.run(
      { params: { projectId: w.projectId, roomId: sent.roomId } },
      { user: w.owner },
    );
    return sent.roomId;
  };

  const quest = async (title: string) =>
    quests.createQuest.run(
      {
        body: {
          projectId: w.projectId,
          title,
          description: title,
          area: "general",
          priority: "medium",
        } as never,
      },
      { user: w.owner },
    );

  const wakeOn = (
    roomId: string,
    body: {
      quest?: number;
      status?: "in_progress" | "completed";
      job?: string;
    },
  ) =>
    assistant.wakeChatSessionOn.run(
      {
        params: { projectId: w.projectId },
        body: { roomId, note: "Report back", ...body },
      },
      { user: w.owner },
    );

  const statusEvents = async (shortId: number) =>
    (
      await w.repos.events.findMany({
        where: {
          projectId: { eq: w.projectId },
          name: { eq: "quest.status_changed" },
          subjectId: { eq: String(shortId) },
        },
        orderBy: [{ column: "occurredAt", direction: "asc" }],
      })
    ).map((it) => `${String(it.fields.from)}>${String(it.fields.to)}`);

  const woken = async (roomId: string) =>
    (
      await w.repos.chatMessages.findMany({ where: { roomId: { eq: roomId } } })
    ).filter((it) => it.wake);

  it("records quest.status_changed {from, to} on each transition, landed included", async ({
    expect,
  }) => {
    const created = await quest("Fix the cart");
    const id = { params: { id: created.id } };
    await quests.acceptQuest.run(id, { user: w.owner });
    await quests.holdQuest.run(
      { ...id, body: { reason: "Waits on the API" } },
      { user: w.owner },
    );
    await quests.unholdQuest.run(id, { user: w.owner });
    await quests.completeQuest.run({ ...id, body: {} } as never, {
      user: w.owner,
    });
    // Landing, then marked landed.
    const now = new Date().toISOString();
    await w.repos.quests.updateById(created.id, { landingAt: now });
    await quests.markQuestLanded.run(id, { user: w.owner });

    expect(await statusEvents(created.shortId)).toEqual([
      "todo>in_progress",
      "in_progress>on_hold",
      "on_hold>in_progress",
      "in_progress>completed",
      "landing>completed",
    ]);
  });

  it("wakes the session once when its quest reaches the status, and never on another quest or another status", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const watched = await quest("Ship the release");
    const other = await quest("Something else");
    const asked = await wakeOn(roomId, {
      quest: watched.shortId,
      status: "completed",
    });
    expect(asked.wake?.subjectKind).toBe("quest");
    expect(asked.wake?.targetStatus).toBe("completed");

    // Another quest moves, and the watched one moves elsewhere: no wake.
    await quests.acceptQuest.run(
      { params: { id: other.id } },
      { user: w.owner },
    );
    await quests.acceptQuest.run(
      { params: { id: watched.id } },
      { user: w.owner },
    );
    await w.drain();
    expect(await woken(roomId)).toHaveLength(0);

    await quests.completeQuest.run(
      { params: { id: watched.id }, body: {} } as never,
      { user: w.owner },
    );
    await w.drain();
    const fired = await woken(roomId);
    expect(fired).toHaveLength(1);
    expect(fired[0].wake?.event).toBe(
      `#Q${watched.shortId}: in_progress → completed`,
    );
    expect(fired[0].body).toContain(
      `#Q${watched.shortId}: in_progress → completed`,
    );

    // Already reached: answered at once, nothing asked.
    const again = await wakeOn(roomId, {
      quest: watched.shortId,
      status: "completed",
    });
    expect(again.wake).toBeUndefined();
    expect(again.reached).toMatch(/already completed/);
  });

  it("wakes on a job's end when it is cancelled, and answers at once for a job already ended", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const run = await w.alepha.inject(AgentRunController).runAgent.run(
      {
        params: { projectId: w.projectId },
        body: { text: "Check open issues" },
      },
      { user: w.owner },
    );
    const asked = await wakeOn(roomId, { job: run.jobId });
    expect(asked.wake?.subjectId).toBe(run.jobId);

    // Still queued: the cancel ends it at once.
    await w.repos.jobs.updateById(run.jobId, { status: "queued" });
    await w.alepha.inject(HostJobService).cancel(run.jobId, w.owner.id);
    await w.drain();
    const fired = await woken(roomId);
    expect(fired).toHaveLength(1);
    expect(fired[0].wake?.event).toBe(
      `job ${run.jobId.slice(0, 8)} ended: cancelled`,
    );
    // Once for this job. The session's own stopped turn records its own: no
    // machine had picked it up, so it ended at once too (#Q6536).
    const cancelled = await w.repos.events.findMany({
      where: {
        name: { eq: "agent.job.cancelled" },
        subjectId: { eq: run.jobId },
      },
    });
    expect(cancelled).toHaveLength(1);

    const again = await wakeOn(roomId, { job: run.jobId });
    expect(again.wake).toBeUndefined();
    expect(again.reached).toMatch(/already ended: cancelled/);
  });

  it("replaces a pending timer, expires after 24 hours, and refuses an unreadable subject", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const timer = await assistant.wakeChatSessionIn.run(
      {
        params: { projectId: w.projectId },
        body: { roomId, minutes: 5, note: "Look again" },
      },
      { user: w.owner },
    );
    const watched = await quest("Watched");
    const asked = await wakeOn(roomId, { quest: watched.shortId });
    expect(
      (await w.repos.chatSessionWakes.getById(timer.wake.id)).cancelReason,
    ).toBe("Replaced by a newer wake");

    await expect(wakeOn(roomId, { quest: 99_999 })).rejects.toThrow(/No quest/);
    await expect(
      wakeOn(roomId, { job: "00000000-0000-4000-8000-000000000000" }),
    ).rejects.toThrow(/No such job/);
    await expect(
      wakeOn(roomId, { quest: watched.shortId, job: timer.wake.id }),
    ).rejects.toThrow(/one quest or one job/);

    await w.alepha.inject(DateTimeProvider).travel(25, "hours");
    await wakes.sweep();
    const expired = await w.repos.chatSessionWakes.getById(asked.wake!.id);
    expect(expired.pendingRoomId).toBeUndefined();
    expect(expired.cancelReason).toMatch(/Expired/);

    // The quest moves after expiry: nothing fires.
    await quests.acceptQuest.run(
      { params: { id: watched.id } },
      { user: w.owner },
    );
    await w.drain();
    expect(await woken(roomId)).toHaveLength(0);
  });
});
