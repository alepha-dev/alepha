import { CommitReferenceRegistry, projectEvents } from "@lore/core/api";
import { hostJobs } from "@lore/core/schemas";
import { Alepha, AlephaError } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  LorePlanApi,
  QuestController,
  QuestLandingService,
} from "../src/api/index.ts";
import { createTestProject, WorkTestEntities } from "../src/testing/index.ts";

class JobRows {
  public readonly jobs = $repository(hostJobs);
  public readonly events = $repository(projectEvents);
}

const LANDING_AT = "2026-12-20T09:00:00.000Z";
const RUN_AT = "2026-12-20T10:00:00.000Z";

describe("a quest landed by the landing job (#Q5921)", () => {
  let alepha: Alepha;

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
    alepha.inject(WorkTestEntities);
    alepha.inject(JobRows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const setup = async () => {
    const project = await createTestProject(alepha);
    const owner: UserAccountToken = { id: project.createdBy, roles: ["user"] };
    const worker = await alepha.inject(WorkTestEntities).users.create({});
    const quests = alepha.inject(QuestController);
    const rows = alepha.inject(WorkTestEntities);
    const landing = async (landingAt = LANDING_AT) => {
      const quest = await quests.createQuest(
        {
          body: {
            projectId: project.id,
            title: "Landing",
            area: "general",
            priority: "medium",
          },
        },
        { user: owner },
      );
      return await rows.quests.updateById(quest.id, {
        acceptedAt: LANDING_AT,
        completedAt: LANDING_AT,
        completedBy: worker.id,
        landingAt,
      });
    };
    const job = (input: {
      bot?: string;
      branch?: string;
      startedBy?: string;
    }) =>
      alepha.inject(JobRows).jobs.create({
        projectId: project.id,
        kind: "agent",
        status: "running",
        queuedAt: RUN_AT,
        startedAt: RUN_AT,
        ...(input.startedBy ? { startedBy: input.startedBy } : {}),
        ...(input.bot ? { bot: input.bot } : {}),
        input: {
          timeoutSeconds: 600,
          source: { mode: "write", branch: input.branch ?? "lore/land" },
        },
      });
    const push = (numbers: number[], jobId?: string) =>
      alepha.inject(CommitReferenceRegistry).landed({
        projectId: project.id,
        commitSha: "b".repeat(40),
        branch: "main",
        numbers,
        ...(jobId ? { jobId } : {}),
      });
    const last = async (id: number) =>
      (await rows.quests.getById(id)).history.at(-1);
    return { project, owner, worker, quests, rows, landing, job, push, last };
  };

  it("is signed by the Lander with its job, for the account that job runs for", async ({
    expect,
  }) => {
    const w = await setup();
    const quest = await w.landing();
    const starter = await alepha.inject(WorkTestEntities).users.create({});
    const job = await w.job({ bot: "lander", startedBy: starter.id });
    await w.push([quest.shortId], job.id);
    expect(await w.last(quest.id)).toMatchObject({
      action: "landed",
      by: starter.id,
      bot: { handle: "lander", jobId: job.id },
    });
    // Who completed the quest does not change.
    expect((await w.rows.quests.getById(quest.id)).completedBy).toBe(
      w.worker.id,
    );
    const read = await w.quests.getQuestByShortId(
      { params: { projectId: w.project.id, shortId: quest.shortId } },
      { user: w.owner },
    );
    expect(read.history.at(-1)?.bot).toMatchObject({
      handle: "lander",
      name: "Lander",
      jobId: job.id,
    });
  });

  it("runs for the project's owner when nobody started the job", async ({
    expect,
  }) => {
    const w = await setup();
    const quest = await w.landing();
    const job = await w.job({ bot: "lander" });
    await w.push([quest.shortId], job.id);
    expect((await w.last(quest.id))?.by).toBe(w.owner.id);
  });

  it("leaves a person's push unsigned, a landing job running or not", async ({
    expect,
  }) => {
    const w = await setup();
    const before = await w.landing();
    await w.push([before.shortId]);
    await w.job({ bot: "lander" });
    const during = await w.landing();
    await w.push([during.shortId]);
    for (const quest of [before, during]) {
      const entry = await w.last(quest.id);
      expect(entry).toMatchObject({ action: "landed", by: w.worker.id });
      expect(entry?.bot).toBeUndefined();
    }
  });

  it("leaves another job's push unsigned: another branch, or another bot on the landing branch", async ({
    expect,
  }) => {
    const w = await setup();
    for (const input of [
      { bot: "worker", branch: "q/1" },
      { bot: "lander", branch: "q/1" },
      { bot: "runner" },
      {},
    ]) {
      const quest = await w.landing();
      const job = await w.job(input);
      await w.push([quest.shortId], job.id);
      expect((await w.last(quest.id))?.bot).toBeUndefined();
    }
  });

  it("asks the running landing job when the forge does not say who pushed, for the quests landing before it", async ({
    expect,
  }) => {
    const w = await setup();
    const service = alepha.inject(QuestLandingService);
    const none = await w.landing();
    await service.onCommitsLanded(w.project.id, [none.shortId], {
      by: "running",
    });
    expect((await w.last(none.id))?.bot).toBeUndefined();

    const job = await w.job({ bot: "lander" });
    const stacked = await w.landing();
    const later = await w.landing("2026-12-20T11:00:00.000Z");
    await service.onCommitsLanded(
      w.project.id,
      [stacked.shortId, later.shortId],
      { by: "running" },
    );
    expect((await w.last(stacked.id))?.bot).toEqual({
      handle: "lander",
      jobId: job.id,
    });
    expect((await w.last(later.id))?.bot).toBeUndefined();
  });

  it("stays the member's when marked landed by hand", async ({ expect }) => {
    const w = await setup();
    await w.job({ bot: "lander" });
    const quest = await w.landing();
    await alepha.inject(QuestLandingService).markLanded({ quest }, w.owner);
    const entry = await w.last(quest.id);
    expect(entry).toMatchObject({ action: "landed", by: w.owner.id });
    expect(entry?.bot).toBeUndefined();
  });

  it("still records the change of the quests that landed when a later write fails", async ({
    expect,
  }) => {
    const w = await setup();
    const service = alepha.inject(QuestLandingService);
    const first = await w.landing();
    const second = await w.landing();
    // Two accounts, so two writes: the second one fails.
    await w.rows.quests.updateById(second.id, { completedBy: w.owner.id });
    const quests = (service as any).quests;
    const updateMany = quests.updateMany.bind(quests);
    let writes = 0;
    quests.updateMany = async (...args: any[]) => {
      writes += 1;
      if (writes === 2) throw new AlephaError("The database went away");
      return updateMany(...args);
    };
    await expect(
      service.onCommitsLanded(w.project.id, [first.shortId, second.shortId]),
    ).rejects.toThrow("The database went away");
    quests.updateMany = updateMany;

    const changed = async () =>
      (
        await alepha.inject(JobRows).events.findMany({
          where: { name: { eq: "quest.status_changed" } },
        })
      )
        .filter((it) => it.fields.from === "landing")
        .map((it) => it.subjectId)
        .sort((a, b) => String(a).localeCompare(String(b)));
    expect(await changed()).toEqual([String(first.shortId)]);

    await service.onCommitsLanded(w.project.id, [
      first.shortId,
      second.shortId,
    ]);
    expect(await changed()).toEqual([
      String(first.shortId),
      String(second.shortId),
    ]);
  });
});
