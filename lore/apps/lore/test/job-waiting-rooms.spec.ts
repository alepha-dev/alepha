import { JobSessionService } from "@lore/chat/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

const QUESTION = {
  questions: [
    {
      question: "Which body should the ping return?",
      options: [{ label: "Timestamp" }, { label: "Timestamp and commit" }],
    },
  ],
};

/**
 * `JobSessionService.waitingRooms` (#Q5796): a room waits when its own
 * latest job-mode bot answer holds a question nobody decided, read in a
 * fixed number of statements however many rooms are asked about.
 */
describe("JobSessionService.waitingRooms (#Q5796)", () => {
  let w: AutomationWorld;
  let sequence = 0;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-waiting-rooms-0123456789abcdef",
    });
    sequence = 0;
  });

  afterEach(async () => {
    await w.stop();
  });

  // Time-ordered ids, as UUIDv7 gives them: the later answer has the
  // greater id whatever the clock's resolution.
  const nextId = () => {
    sequence += 1;
    return `01940000-0000-7000-8000-${String(sequence).padStart(12, "0")}`;
  };

  const room = (name: string) =>
    w.repos.chatRooms.create({
      projectId: w.projectId,
      name,
      private: true,
      createdBy: w.owner.id,
    });

  const answer = (
    roomId: string,
    pending?: { decided: boolean },
    agent = "runner",
  ) =>
    w.repos.chatMessages.create({
      id: nextId(),
      roomId,
      agent,
      body: "",
      agentRun: {
        status: pending && !pending.decided ? "paused" : "done",
        mentionerId: w.owner.id,
        ...(pending
          ? {
              pending: {
                kind: "ask" as const,
                id: crypto.randomUUID(),
                input: QUESTION,
                createdAt: "2026-12-20T21:00:00.000Z",
                ...(pending.decided
                  ? { decidedAt: "2026-12-20T21:05:00.000Z" }
                  : {}),
              },
            }
          : {}),
      },
    });

  const countReads = async (run: () => Promise<unknown>) => {
    let reads = 0;
    const off = w.alepha.events.on(
      "repository:read:before",
      ({ tableName }) => {
        if (tableName === "chat_messages") reads += 1;
      },
    );
    try {
      await run();
    } finally {
      off();
    }
    return reads;
  };

  it("waits only on a room whose own latest job answer holds an open question", async ({
    expect,
  }) => {
    const waiting = await room("waiting");
    const answered = await room("answered");
    const moved = await room("moved-on");
    const quiet = await room("quiet");

    await answer(waiting.id, { decided: false });
    await answer(answered.id, { decided: true });
    // A question, then a newer answer that asks nothing: no longer waiting.
    await answer(moved.id, { decided: false });
    await answer(moved.id);
    // A busy room answering after the others hides nobody's question.
    await answer(quiet.id);
    await answer(quiet.id);
    // A note from another agent after the question does not count.
    await answer(waiting.id, undefined, "lore");

    const rooms = await w.alepha
      .inject(JobSessionService)
      .waitingRooms([waiting.id, answered.id, moved.id, quiet.id, waiting.id]);

    expect([...rooms]).toEqual([waiting.id]);
  });

  it("reads the same number of statements for 2 rooms as for 30", async ({
    expect,
  }) => {
    const sessions = w.alepha.inject(JobSessionService);
    const make = async (count: number, prefix: string) => {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const r = await room(`${prefix}-${i}`);
        await answer(r.id, { decided: i % 3 === 0 });
        ids.push(r.id);
      }
      return ids;
    };
    const few = await make(2, "few");
    const many = await make(30, "many");

    let waitingFew = new Set<string>();
    let waitingMany = new Set<string>();
    const readsFew = await countReads(async () => {
      waitingFew = await sessions.waitingRooms(few);
    });
    const readsMany = await countReads(async () => {
      waitingMany = await sessions.waitingRooms(many);
    });

    expect(waitingFew.size).toBe(1);
    expect(waitingMany.size).toBe(20);
    expect(readsMany).toBe(readsFew);
    expect(readsMany).toBeLessThanOrEqual(2);
    expect(await countReads(() => sessions.waitingRooms([]))).toBe(0);
  });
});
