import { randomUUID } from "node:crypto";

import { ChatAssistantController, ChatSessionWakes } from "@lore/chat/api";
import {
  AgentAccountService,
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
 * A bot's timer (#Q5805): `session_wake_in` asks a wake of its own session
 * in N minutes; a delayed `$job` keyed by the wake and its time fires it, a
 * replace or a cancel cancels that job, and a sweep fires a wake whose job
 * was lost, once. Re-arming is the woken turn's call, bounded by the chain.
 */
describe("Agents session timer wakes (#Q5805)", () => {
  let w: AutomationWorld;
  let wakes: ChatSessionWakes;
  let assistant: ChatAssistantController;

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
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  /**
   * A Lore session of the owner whose first turn already ended.
   */
  const loreSession = async () => {
    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { body: "Watch the CI run for me" },
      },
      { user: w.owner },
    );
    await assistant.stopAssistantTurn.run(
      { params: { projectId: w.projectId, roomId: sent.roomId } },
      { user: w.owner },
    );
    return sent.roomId;
  };

  const wakeIn = (roomId: string, minutes: number, note = "Check the CI run") =>
    assistant.wakeChatSessionIn.run(
      { params: { projectId: w.projectId }, body: { roomId, minutes, note } },
      { user: w.owner },
    );

  const executions = () =>
    w.repos.executions.findMany({
      where: { jobName: { eq: "chat.wake-session" } },
    });

  const turnEnded = async (roomId: string) => {
    await assistant.stopAssistantTurn
      .run({ params: { projectId: w.projectId, roomId } }, { user: w.owner })
      .catch(() => undefined);
  };

  it("fires a timer at its time from its keyed job, and refuses a timer out of 1 to 1440 minutes", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const asked = await wakeIn(roomId, 5);
    expect(asked.wake.kind).toBe("timer");
    expect(asked.wakesLeft).toBe(ChatSessionWakes.MAX_CHAIN - 1);
    const stored = await w.repos.chatSessionWakes.getById(asked.wake.id);
    const delay =
      new Date(stored.wakeAt!).getTime() - new Date(stored.createdAt).getTime();
    expect(Math.round(delay / 60_000)).toBe(5);

    const [job] = await executions();
    expect(job.key).toBe(ChatSessionWakes.timerKey(stored));
    expect(job.status).toBe("scheduled");

    // Not due yet: nothing fires.
    await w.drain(["chat.wake-session"]);
    expect(
      (await w.repos.chatSessionWakes.getById(asked.wake.id)).firedAt,
    ).toBeUndefined();

    await w.alepha.inject(DateTimeProvider).travel(6, "minutes");
    await w.drain(["chat.wake-session"]);
    const fired = await w.repos.chatSessionWakes.getById(asked.wake.id);
    expect(fired.firedAt).toBeDefined();
    const woken = (
      await w.repos.chatMessages.findMany({ where: { roomId: { eq: roomId } } })
    ).find((it) => it.wake);
    expect(woken?.wake?.wakeId).toBe(asked.wake.id);

    await expect(wakeIn(roomId, 0)).rejects.toThrow();
    await expect(wakeIn(roomId, 1441)).rejects.toThrow();
  });

  it("cancels the timer's job when a newer wake replaces it or the member cancels it", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const first = await wakeIn(roomId, 5);
    const second = await wakeIn(roomId, 10, "Look again later");
    const byWake = async (wakeId: string) => {
      const row = await w.repos.chatSessionWakes.getById(wakeId);
      return (await executions()).find(
        (it) => it.key === ChatSessionWakes.timerKey(row),
      );
    };
    // A cancelled execution is recorded cancelled, or not kept at all.
    const gone = ["cancelled", undefined];
    expect(gone).toContain((await byWake(first.wake.id))?.status);
    expect((await byWake(second.wake.id))?.status).toBe("scheduled");

    await assistant.cancelChatSessionWake.run(
      { params: { projectId: w.projectId, wakeId: second.wake.id } },
      { user: w.owner },
    );
    expect(gone).toContain((await byWake(second.wake.id))?.status);

    // Past both times, nothing fires.
    await w.alepha.inject(DateTimeProvider).travel(15, "minutes");
    await w.drain(["chat.wake-session"]);
    expect(await wakes.sweep()).toBe(0);
    const woken = (
      await w.repos.chatMessages.findMany({ where: { roomId: { eq: roomId } } })
    ).filter((it) => it.wake);
    expect(woken).toHaveLength(0);
  });

  it("fires a timer whose job was lost from the sweep, once, and a late job finds it gone", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const asked = await wakeIn(roomId, 5);
    // A restart lost the delayed job.
    for (const row of await executions()) {
      await w.repos.executions.deleteById(row.id);
    }
    await w.alepha.inject(DateTimeProvider).travel(6, "minutes");

    const [a, b] = await Promise.all([wakes.sweep(), wakes.sweep()]);
    expect(a + b).toBe(1);
    expect(await wakes.fireAndArm(asked.wake.id)).toEqual({ outcome: "gone" });
    const woken = (
      await w.repos.chatMessages.findMany({ where: { roomId: { eq: roomId } } })
    ).filter((it) => it.wake);
    expect(woken).toHaveLength(1);
  });

  it("pushes a deferred wake's job again at its new time", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    // A turn is running: the wake waits a minute.
    await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { body: "Still there?", roomId },
      },
      { user: w.owner },
    );
    const asked = await wakeIn(roomId, 1);
    await w.alepha.inject(DateTimeProvider).travel(2, "minutes");
    await w.drain(["chat.wake-session"]);
    const deferred = await w.repos.chatSessionWakes.getById(asked.wake.id);
    expect(deferred.pendingRoomId).toBe(roomId);
    const keys = (await executions()).map((it) => it.key);
    expect(keys).toContain(ChatSessionWakes.timerKey(deferred));

    await turnEnded(roomId);
    await w.alepha.inject(DateTimeProvider).travel(2, "minutes");
    await w.drain(["chat.wake-session"]);
    expect(
      (await w.repos.chatSessionWakes.getById(asked.wake.id)).firedAt,
    ).toBeDefined();
  });

  it("wakes the caller's own session from its job key, and refuses the 21st wake in a row", async ({
    expect,
  }) => {
    const roomId = await loreSession();
    const apiKeyId = randomUUID();
    await w.repos.jobKeys.create({
      apiKeyId,
      jobId: randomUUID(),
      projectId: w.projectId,
      userId: w.owner.id,
      chatRoomId: roomId,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const asJob = <R>(fn: () => Promise<R>): Promise<R> =>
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

    expect(await asJob(() => wakes.callerRoom(w.projectId))).toBe(roomId);
    // A member's own call names no session of its own.
    expect(await wakes.callerRoom(w.projectId)).toBeUndefined();
    await expect(
      wakes.requestTimer({
        projectId: w.projectId,
        user: w.owner,
        minutes: 5,
        note: "No room",
      }),
    ).rejects.toThrow(/room id/);

    const own = await asJob(() =>
      wakes.requestTimer({
        projectId: w.projectId,
        user: w.owner,
        minutes: 5,
        note: "Re-arm",
      }),
    );
    expect(own.wake.roomId).toBe(roomId);

    // Twenty wakes fired in a row, the member silent since: the woken turn
    // cannot re-arm a 21st.
    await w.repos.chatSessionWakes.create({
      projectId: w.projectId,
      roomId,
      userId: w.owner.id,
      kind: "timer",
      note: "Earlier",
      chain: ChatSessionWakes.MAX_CHAIN,
      chainStartedAt: new Date().toISOString(),
      firedAt: new Date(Date.now() + 1000).toISOString(),
    });
    await expect(
      asJob(() =>
        wakes.requestTimer({
          projectId: w.projectId,
          user: w.owner,
          minutes: 5,
          note: "One more",
        }),
      ),
    ).rejects.toThrow(/20 times in a row/);
  });
});
