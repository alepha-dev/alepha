import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { projectEvents } from "@lore/core/api";
import type { Project } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  KanbanController,
  LorePlanApi,
  QuestController,
} from "../src/api/index.ts";
import { QuestHoldLifts } from "../src/api/services/QuestHoldLifts.ts";
import { UnfinishedJobQuests } from "../src/api/services/UnfinishedJobQuests.ts";
import {
  createTestBot,
  createTestProject,
  createTestQuest,
  type TestBot,
  WorkTestEntities,
} from "../src/testing/index.ts";

class EventRows {
  events = $repository(projectEvents);
}

/**
 * A quest names the bot that created, worked and completed it (#Q5917).
 */
describe("a quest's bot signatures", () => {
  let alepha: Alepha;
  let repos: WorkTestEntities;
  let quests: QuestController;
  let project: Project;
  let owner: UserAccountToken;
  let worker: TestBot;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    alepha.inject(EventRows);
    repos = alepha.inject(WorkTestEntities);
    await alepha.start();
    quests = alepha.inject(QuestController);
    project = await createTestProject(alepha);
    owner = { id: project.createdBy, roles: ["user"] };
    worker = await createTestBot(alepha, {
      projectId: project.id,
      userId: project.createdBy,
      bot: "worker",
    });
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const create = () =>
    quests.createQuest({
      body: {
        projectId: project.id,
        title: "Signed",
        area: "general",
        priority: "medium",
        objectives: [
          { title: "One", completed: false },
          { title: "Two", completed: false },
        ],
      },
    });

  const createSigned = () => worker.run(create);

  const accepted = async () => {
    const quest = await createSigned();
    await worker.run(() => quests.acceptQuest({ params: { id: quest.id } }));
    const row = await repos.quests.getById(quest.id);
    return { params: { id: quest.id }, row };
  };

  it("names the bot on every event of the feed, and its job only to who may open it", async ({
    expect,
  }) => {
    const quest = await createSigned();
    const params = { id: quest.id };
    await worker.run(async () => {
      await quests.acceptQuest({ params });
      await quests.updateQuestById({ params, body: { title: "Renamed" } });
      await quests.completeObjective({ params, body: { objectiveId: 0 } });
      await quests.holdQuest({ params, body: { reason: "Waiting." } });
      await quests.unholdQuest({ params });
    });
    const done = await worker.run(() =>
      quests.completeQuest({
        params,
        body: { waive: [{ objectiveId: 1, reason: "Out of scope." }] },
      }),
    );

    // A write answers the feed resolved, as a read does.
    const read = await quests.getQuestById.run({ params }, { user: owner });
    for (const it of [done, read]) {
      expect(it.createdByBot).toMatchObject({
        handle: "worker",
        jobId: worker.jobId,
      });
      expect(it.completedByBot?.handle).toBe("worker");
      expect(it.history.map((e) => [e.action, e.bot?.handle])).toEqual([
        ["assigned", "worker"],
        ["updated", "worker"],
        ["objective_completed", "worker"],
        ["held", "worker"],
        ["unheld", "worker"],
        ["objective_waived", "worker"],
      ]);
      expect(it.history.every((e) => e.by === owner.id)).toBe(true);
    }
  });

  it("signs nothing for a member, whose approval clears nothing either", async ({
    expect,
  }) => {
    const { params } = await accepted();
    await worker.run(() =>
      quests.requestQuestReview({ params, body: { message: "Look." } }),
    );
    const approved = await quests.approveQuest.run(
      { params, body: {} },
      { user: owner },
    );
    expect(approved.completedByBot).toBeUndefined();
    expect(approved.history.at(-1)).toMatchObject({ action: "approved" });
    expect(approved.history.at(-1)).not.toHaveProperty("bot");

    const own = await quests.createQuest.run(
      {
        body: {
          projectId: project.id,
          title: "Mine",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    expect(own.createdByBot).toBeUndefined();
  });

  it("shows the working bot on a list and a board, and none of the feed's", async ({
    expect,
  }) => {
    const { row } = await accepted();
    expect(row.agentBot).toEqual({ handle: "worker", jobId: worker.jobId });
    const list = await quests.getQuests.run(
      { params: { projectId: project.id }, query: {} },
      { user: owner },
    );
    const board = await alepha
      .inject(KanbanController)
      .getBoard.run({ params: { projectId: project.id }, query: {} } as never, {
        user: owner,
      });
    for (const quest of [list.content[0], board.quests[0]]) {
      expect(quest?.agentBot).toMatchObject({ handle: "worker" });
      expect(quest?.createdByBot).toBeUndefined();
      expect(quest?.history.some((entry) => entry.bot)).toBe(false);
    }
  });

  it("clears the assignee's bot everywhere the job's stamp is cleared", async ({
    expect,
  }) => {
    const ends: Record<string, (params: { id: number }) => Promise<unknown>> = {
      unassign: (params) => quests.unassignQuest({ params, query: {} }),
      stop: (params) =>
        quests.unassignQuest({ params, query: { keepAssignee: true } }),
      shelve: (params) => quests.shelveQuest({ params }),
      review: (params) => quests.requestQuestReview({ params, body: {} }),
      complete: (params) =>
        quests.completeQuest({
          params,
          body: {
            waive: [
              { objectiveId: 0, reason: "No." },
              { objectiveId: 1, reason: "No." },
            ],
          },
        }),
      "job end": async () =>
        alepha
          .inject(UnfinishedJobQuests)
          .report((await repos.hostJobs.getById(worker.jobId)) as never),
      "dated hold": async ({ id }) => {
        await repos.quests.updateById(id, {
          heldAt: "2026-12-01T00:00:00.000Z",
          heldBy: owner.id,
          heldUntil: "2026-12-02T00:00:00.000Z",
        });
        await alepha.inject(QuestHoldLifts).run("2026-12-03T00:00:00.000Z");
      },
      "member removed": async () =>
        alepha.events.emit("organization:member:removed", {
          organizationId: project.organizationId!,
          userId: owner.id,
          actor: owner,
        } as never),
    };
    for (const [name, end] of Object.entries(ends)) {
      const { params } = await accepted();
      await worker.run(() => end(params));
      const row = await repos.quests.getById(params.id);
      expect([name, row.agentJobId ?? null, row.agentBot ?? null]).toEqual([
        name,
        null,
        null,
      ]);
    }
  });

  it("forgets the branch of a quest whose work starts over, and keeps it on one that goes on (#Q6940)", async ({
    expect,
  }) => {
    const report = async () =>
      alepha
        .inject(UnfinishedJobQuests)
        .report((await repos.hostJobs.getById(worker.jobId)) as never);
    const ends: Record<string, (params: { id: number }) => Promise<unknown>> = {
      unassign: (params) => quests.unassignQuest({ params, query: {} }),
      stop: (params) =>
        quests.unassignQuest({ params, query: { keepAssignee: true } }),
      shelve: (params) => quests.shelveQuest({ params }),
      "job end": report,
      "member removed": async () =>
        alepha.events.emit("organization:member:removed", {
          organizationId: project.organizationId!,
          userId: owner.id,
          actor: owner,
        } as never),
      review: (params) => quests.requestQuestReview({ params, body: {} }),
    };
    const left: Record<string, string | null> = {};
    for (const [name, end] of Object.entries(ends)) {
      const { params } = await accepted();
      await repos.quests.updateById(params.id, { branch: "b/28ae8ade" });
      await worker.run(() => end(params));
      left[name] = (await repos.quests.getById(params.id)).branch ?? null;
    }
    expect(left).toEqual({
      unassign: null,
      stop: null,
      shelve: null,
      "job end": null,
      "member removed": null,
      review: "b/28ae8ade",
    });
  });

  it("leaves what Lore writes itself unsigned, even inside a bot's request", async ({
    expect,
  }) => {
    const { params } = await accepted();
    await worker.run(async () =>
      alepha
        .inject(UnfinishedJobQuests)
        .report((await repos.hostJobs.getById(worker.jobId)) as never),
    );
    const row = await repos.quests.getById(params.id);
    expect(row.history.at(-1)).toMatchObject({
      action: "unassigned",
      jobId: worker.jobId,
    });
    expect(row.history.at(-1)?.bot).toBeUndefined();
    const [event] = await alepha.inject(EventRows).events.findMany({
      where: { name: { eq: "quest.status_changed" } },
      orderBy: { column: "occurredAt", direction: "desc" },
    });
    expect(event.fields).toMatchObject({ from: "in_progress", to: "todo" });
    expect([event.jobId ?? null, event.bot ?? null]).toEqual([null, null]);
  });

  it("reads a quest from before signatures as it did", async ({ expect }) => {
    const row = await createTestQuest(alepha, project, {
      history: [
        { at: "2026-08-01T10:00:00.000Z", by: owner.id, action: "assigned" },
      ],
    });
    const read = await quests.getQuestById.run(
      { params: { id: row.id } },
      { user: owner },
    );
    expect(read.history).toEqual(row.history);
    expect(read.createdByBot).toBeUndefined();
    expect(read.agentBot).toBeUndefined();
  });

  /**
   * The rule a new writer meets: an entry is made by `QuestHistoryEntries`,
   * which is what asks whether it is signed. A reader's `action === "held"`
   * is no entry.
   */
  it("lets nothing build a history entry outside QuestHistoryEntries", ({
    expect,
  }) => {
    const api = join(import.meta.dirname, "../src/api");
    const loose: string[] = [];
    for (const file of readdirSync(api, { recursive: true }) as string[]) {
      if (!file.endsWith(".ts") || file.endsWith(".spec.ts")) continue;
      const source = readFileSync(join(api, file), "utf8");
      for (const match of source.matchAll(
        /history\.push\(\s*\{|\.\.\.(?:quest|row)\.history,\s*\{|jsonArrayAppend\(\s*(?:history|sql`history`),\s*\{/g,
      )) {
        loose.push(`${file}: ${match[0].replace(/\s+/g, " ")}`);
      }
    }
    expect(loose).toEqual([]);
  });
});
