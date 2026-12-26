import { JobSessionService } from "@lore/chat/api";
import { sql } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

const QUESTION = {
  questions: [
    {
      question: "Which body should the ping return?",
      options: [{ label: "Timestamp" }, { label: "Timestamp and commit" }],
    },
  ],
};

/**
 * Counts the raw statement, which emits no repository event.
 */
class CountingSessions extends JobSessionService {
  public seeks = 0;

  protected override async latestAnswers(
    roomIds: string[],
    handles: string[],
  ): Promise<string[]> {
    this.seeks += 1;
    return super.latestAnswers(roomIds, handles);
  }
}

/**
 * `JobSessionService.waitingRooms` (#Q5796): a room waits when its own
 * latest job-mode bot answer holds a question nobody decided, read in a
 * fixed number of statements however many rooms are asked about.
 */
describe("JobSessionService.waitingRooms (#Q5796)", () => {
  let w: AutomationWorld;
  let sequence = 0;

  beforeEach(async () => {
    w = await automationWorld(
      { APP_SECRET: "test-secret-for-sealing-waiting-rooms-0123456789abcdef" },
      (alepha) =>
        alepha.with({ provide: JobSessionService, use: CountingSessions }),
    );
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
    const sessions = w.alepha.inject(JobSessionService) as CountingSessions;
    sessions.seeks = 0;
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
    return reads + sessions.seeks;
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

  it("reads past what members wrote since, to the room's latest answer (#Q5936)", async ({
    expect,
  }) => {
    const asked = await room("asked");
    const silent = await room("silent");
    await answer(asked.id);
    await answer(asked.id, { decided: false }, "worker");
    for (const roomId of [asked.id, asked.id, silent.id]) {
      await w.repos.chatMessages.create({
        id: nextId(),
        roomId,
        authorId: w.owner.id,
        body: "Any news?",
      });
    }

    const rooms = await w.alepha
      .inject(JobSessionService)
      .waitingRooms([asked.id, silent.id]);
    expect([...rooms]).toEqual([asked.id]);
  });

  it("reads the answers' room only, never their tool trace (#Q6390)", async ({
    expect,
  }) => {
    const asked = await room("asked");
    await answer(asked.id, { decided: false });
    const columns: Array<string[] | undefined> = [];
    const off = w.alepha.events.on(
      "repository:read:before",
      ({ tableName, query }) => {
        if (tableName === "chat_messages") columns.push(query.columns);
      },
    );
    const sessions = w.alepha.inject(JobSessionService);
    const rooms = await sessions.waitingRooms([asked.id]);
    off();

    expect([...rooms]).toEqual([asked.id]);
    expect(columns).toEqual([["roomId"]]);
  });

  it("says where each run stands, from its status alone (#Q6390)", async ({
    expect,
  }) => {
    const asked = await room("asked");
    const paused = await answer(asked.id, { decided: false });
    const done = await answer(asked.id);
    const said = await w.repos.chatMessages.create({
      id: nextId(),
      roomId: asked.id,
      authorId: w.owner.id,
      body: "Any news?",
    });
    const sessions = w.alepha.inject(JobSessionService);

    expect(
      Object.fromEntries(
        await sessions.runStatusesOf([paused.id, done.id, said.id, done.id]),
      ),
    ).toEqual({ [paused.id]: "paused", [done.id]: "done" });
    expect((await sessions.runStatusesOf([])).size).toBe(0);
  });

  it.skipIf(!onPostgres)(
    "finds a question whose run was stored as a JSON string of the object (#Q6390)",
    async ({ expect }) => {
      const open = await room("open");
      const decided = await room("decided");
      const odd = await answer(open.id, { decided: false });
      await answer(decided.id, { decided: true });
      await w.repos.chatMessages.query(
        sql`UPDATE chat_messages SET agent_run = to_jsonb(CAST(agent_run AS TEXT))`,
      );
      const sessions = w.alepha.inject(JobSessionService);
      expect([...(await sessions.waitingRooms([open.id, decided.id]))]).toEqual(
        [open.id],
      );
      expect((await sessions.runStatusesOf([odd.id])).get(odd.id)).toBe(
        "paused",
      );
    },
  );

  it("reads the same number of statements for 2 rooms as for 30", async ({
    expect,
  }) => {
    const sessions = w.alepha.inject(JobSessionService) as CountingSessions;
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
    expect(readsMany).toBe(2);
    expect(await countReads(() => sessions.waitingRooms([]))).toBe(0);
  });
});
