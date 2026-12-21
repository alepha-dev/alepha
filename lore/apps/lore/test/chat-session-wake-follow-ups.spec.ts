import { randomUUID } from "node:crypto";

import { ChatAssistantController, ChatSessionWakes } from "@lore/chat/api";
import {
  AgentAccountService,
  GitBranchRegistry,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { setTestRunners } from "@lore/core/testing/machines";
import { EpicController, QuestController } from "@lore/plan/api";
import { AgentRunController } from "@lore/prompts/api";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * The follow-ups of `session_wake_on` (#Q5832): a deferred event wake keeps
 * its event, a job wake that could never fire is refused, a target the quest
 * is past answers at once, and the bulk quest writes record
 * `quest.status_changed` like the single transitions.
 */
describe("Agents session event wakes, follow-ups (#Q5832)", () => {
  let w: AutomationWorld;
  let wakes: ChatSessionWakes;
  let assistant: ChatAssistantController;
  let quests: QuestController;
  let epics: EpicController;

  const capability = async (key: "chat" | "prompts", enabled: boolean) => {
    await w.alepha
      .inject(ProjectCapabilityController)
      .setCapability.run(
        { params: { projectId: w.projectId, key }, body: { enabled } },
        { user: w.owner },
      );
  };

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-session-wakes-0123456789",
    });
    await capability("chat", true);
    await capability("prompts", true);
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
    epics = w.alepha.inject(EpicController);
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
      status?: "in_progress" | "landing" | "completed";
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

  /**
   * Runs `fn` as a job key of the owner: a chat key names its room, a
   * prompt job's key its job.
   */
  const asKey = async (key: {
    chatRoomId?: string;
    jobId?: string;
  }): Promise<<R>(fn: () => Promise<R>) => Promise<R>> => {
    const apiKeyId = randomUUID();
    await w.repos.jobKeys.create({
      apiKeyId,
      jobId: key.jobId ?? randomUUID(),
      projectId: w.projectId,
      userId: w.owner.id,
      ...(key.chatRoomId ? { chatRoomId: key.chatRoomId } : {}),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    return (fn) =>
      w.alepha.context.run(() => {
        w.alepha.store.set("alepha.http.request", {
          user: {
            id: w.owner.id,
            roles: ["user"],
            credential: { type: "api-key", id: apiKeyId },
          },
        } as never);
        return fn();
      });
  };

  it("keeps a deferred event wake's event, and the woken turn reads it", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const watched = await quest("Ship the release");
    await wakeOn(roomId, { quest: watched.shortId, status: "in_progress" });

    // A turn is running when the quest moves: the wake waits a minute.
    await assistant.sendAssistantMessage.run(
      { params: { projectId: w.projectId }, body: { body: "Still?", roomId } },
      { user: w.owner },
    );
    await quests.acceptQuest.run(
      { params: { id: watched.id } },
      { user: w.owner },
    );
    await w.drain();
    expect(await woken(roomId)).toHaveLength(0);
    const [deferred] = await w.repos.chatSessionWakes.findMany({
      where: { roomId: { eq: roomId }, kind: { eq: "event" } },
    });
    const text = `#Q${watched.shortId}: todo → in_progress`;
    expect(deferred.pendingRoomId).toBe(roomId);
    expect(deferred.firedEvent).toBe(text);

    // The turn ends; the retry, from the delayed job, has no event of its
    // own and reads the stored one.
    await assistant.stopAssistantTurn.run(
      { params: { projectId: w.projectId, roomId } },
      { user: w.owner },
    );
    await w.alepha.inject(DateTimeProvider).travel(2, "minutes");
    await w.drain(["chat.wake-session"]);
    const fired = await woken(roomId);
    expect(fired).toHaveLength(1);
    expect(fired[0].wake?.event).toBe(text);
    expect(fired[0].body).toContain(text);
  });

  it("wakes on landing when a quest completes with an unmerged branch, and answers a target already passed at once", async ({
    expect,
  }) => {
    await w.repos.projects.updateById(w.projectId, {
      repositoryProvider: "lore",
    });
    const unmerged = new Set<string>();
    w.alepha
      .inject(GitBranchRegistry)
      .register(
        async (projectId, branch) =>
          projectId === w.projectId && unmerged.has(branch),
      );
    const roomId = await loreSession();
    const watched = await quest("Land the cart fix");
    await quests.acceptQuest.run(
      { params: { id: watched.id } },
      { user: w.owner },
    );
    await wakeOn(roomId, { quest: watched.shortId, status: "landing" });

    unmerged.add(`q/${watched.shortId}`);
    const completed = await quests.completeQuest.run(
      { params: { id: watched.id }, body: {} } as never,
      { user: w.owner },
    );
    expect(completed.metadata.status).toBe("landing");
    await w.drain();
    const fired = await woken(roomId);
    expect(fired).toHaveLength(1);
    expect(fired[0].wake?.event).toBe(
      `#Q${watched.shortId}: in_progress → landing`,
    );

    // Still landing: waiting for `in_progress` is past.
    const before = await wakeOn(roomId, {
      quest: watched.shortId,
      status: "in_progress",
    });
    expect(before.wake).toBeUndefined();
    expect(before.reached).toMatch(/already landing, past in_progress/);

    // Landed: waiting for `landing` again is past.
    await quests.markQuestLanded.run(
      { params: { id: watched.id } },
      { user: w.owner },
    );
    const late = await wakeOn(roomId, {
      quest: watched.shortId,
      status: "landing",
    });
    expect(late.wake).toBeUndefined();
    expect(late.reached).toMatch(/already completed, past landing/);
  });

  it("asks session_wake_on from a chat job key (its room) and from a Job session's job key", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const watched = await quest("Watched");
    const asChat = await asKey({ chatRoomId: roomId });
    const fromChat = await asChat(() =>
      wakes.requestEvent({
        projectId: w.projectId,
        user: w.owner,
        quest: watched.shortId,
        note: "Report back",
      }),
    );
    expect(fromChat.wake?.roomId).toBe(roomId);

    const run = await w.alepha.inject(AgentRunController).runAgent.run(
      {
        params: { projectId: w.projectId },
        body: { text: "Check open issues" },
      },
      { user: w.owner },
    );
    const asJob = await asKey({ jobId: run.jobId });
    const fromJob = await asJob(() =>
      wakes.requestEvent({
        projectId: w.projectId,
        user: w.owner,
        quest: watched.shortId,
        note: "Report back",
      }),
    );
    expect(fromJob.wake?.roomId).toBe(run.roomId);
  });

  it("refuses a job wake that could never fire: not an agent job, or Prompts off", async ({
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
    await w.repos.jobs.updateById(run.jobId, { status: "queued" });

    await w.repos.jobs.updateById(run.jobId, { kind: "ci" });
    await expect(wakeOn(roomId, { job: run.jobId })).rejects.toThrow(
      /only an agent job's end/,
    );

    await w.repos.jobs.updateById(run.jobId, { kind: "agent" });
    await capability("prompts", false);
    await expect(wakeOn(roomId, { job: run.jobId })).rejects.toThrow(
      /Prompts is off/,
    );
  });

  it("records quest.status_changed from the bulk writes: epic draft and ready, attach, detach, shelve, member removal and a job's hand-back", async ({
    expect,
  }) => {
    const epic = await epics.createEpic.run(
      { params: { projectId: w.projectId }, body: { title: "Checkout" } },
      { user: w.owner },
    );
    const inEpic = await quest("In the epic");
    await epics.attachQuest.run(
      { params: { id: epic.id }, body: { questId: inEpic.id } },
      { user: w.owner },
    );
    await epics.setEpicStatus.run(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: w.owner },
    );
    await epics.setEpicStatus.run(
      { params: { id: epic.id }, body: { status: "draft" } },
      { user: w.owner },
    );
    await epics.detachQuest.run(
      { params: { id: epic.id, questId: inEpic.id } },
      { user: w.owner },
    );
    const loose = await quest("Loose, then attached");
    await epics.attachQuest.run(
      { params: { id: epic.id }, body: { questId: loose.id } },
      { user: w.owner },
    );
    await epics.shelveEpic.run({ params: { id: epic.id } }, { user: w.owner });
    expect(await statusEvents(inEpic.shortId)).toEqual([
      "todo>draft",
      "draft>todo",
      "todo>draft",
    ]);
    await epics.unshelveEpic.run(
      { params: { id: epic.id } },
      { user: w.owner },
    );
    // Back in the draft epic: one change, where it ends, never through todo.
    expect(await statusEvents(loose.shortId)).toEqual([
      "todo>draft",
      "draft>shelved",
      "shelved>draft",
    ]);

    // A member removed: their started quest goes back to todo. The hook
    // is raised directly, for the owner: only the quest's write is read.
    const removed = await quest("Theirs");
    const project = await w.repos.projects.getById(w.projectId);
    await quests.acceptQuest.run(
      { params: { id: removed.id } },
      { user: w.owner },
    );
    await w.alepha.events.emit("organization:member:removed", {
      organizationId: project.organizationId!,
      userId: w.owner.id,
      actor: w.owner,
    } as never);
    expect(await statusEvents(removed.shortId)).toEqual([
      "todo>in_progress",
      "in_progress>todo",
    ]);

    // A job's end hands back the quest it held.
    const run = await w.alepha.inject(AgentRunController).runAgent.run(
      {
        params: { projectId: w.projectId },
        body: { text: "Check open issues" },
      },
      { user: w.owner },
    );
    const held = await quest("Held by the job");
    await quests.acceptQuest.run(
      { params: { id: held.id } },
      { user: w.owner },
    );
    await w.repos.quests.updateById(held.id, { agentJobId: run.jobId });
    await w.repos.jobs.updateById(run.jobId, { status: "queued" });
    await w.alepha.inject(HostJobService).cancel(run.jobId, w.owner.id);
    await w.drain();
    expect(await statusEvents(held.shortId)).toEqual([
      "todo>in_progress",
      "in_progress>todo",
    ]);
  });
});
