import {
  ErrorForwardRegistry,
  ProjectController,
  ResourceRegistry,
} from "@lore/core/api";
import { QuestController } from "@lore/plan/api";
import { quests } from "@lore/plan/schemas";
import {
  ProjectErrorController,
  ProjectErrorThreadController,
} from "@lore/ship/api";
import { projectErrors } from "@lore/ship/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

class Probe {
  projectErrors = $repository(projectErrors);
  quests = $repository(quests);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  bootLore(alepha, ["api"]);
  const probe = alepha.inject(Probe);
  const users = alepha.inject(UserService);
  alepha.inject(TestEntityRepositories);
  await alepha.start();

  const created = await users.createUser({ username: "owner" });
  const owner: UserAccountToken = { id: created.id, roles: ["user"] };
  const project = await alepha.inject(ProjectController).createProject.run(
    {
      body: {
        title: "Acme",
        capabilities: [
          { key: "plan" },
          { key: "ship", options: { track: true } },
        ],
      },
    },
    { user: owner },
  );

  const fileError = (fp: string, name: string, count = 1) =>
    probe.projectErrors.create({
      projectId: project.id,
      fingerprint: fp,
      name,
      message: `failure ${fp}`,
      stack: `Error: ${fp}\n    at handler (app.ts:1:1)`,
      sourceUrl: `/api/${fp}`,
      origin: "server",
      firstSeenAt: "2026-12-17T10:00:00.000Z",
      lastSeenAt: "2026-12-17T10:05:00.000Z",
      count,
      trustedAt: "2026-12-17T10:00:00.000Z",
    });

  return {
    alepha,
    probe,
    owner,
    projectId: project.id,
    errors: alepha.inject(ProjectErrorController),
    thread: alepha.inject(ProjectErrorThreadController),
    quests: alepha.inject(QuestController),
    resources: alepha.inject(ResourceRegistry),
    delivery: alepha.inject(ErrorForwardRegistry),
    fileError,
  };
};

describe("many-to-one error -> quest linking (#Q5385)", () => {
  let w: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    w = await setup();
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  it("forwards multiple errors to one quest, lists them by quest shortId, and reports all in delivery forwards", async ({
    expect,
  }) => {
    const e1 = await w.fileError("fp-1", "RuntimeViolation: db.slow-query", 10);
    const e2 = await w.fileError("fp-2", "RuntimeViolation: db.n-plus-one", 25);
    const e3 = await w.fileError("fp-3", "TypeError", 5);

    const first = await w.errors.forwardProjectErrorToQuest.run(
      { params: { projectId: w.projectId, errorId: e1.id }, body: {} },
      { user: w.owner },
    );

    const second = await w.errors.forwardProjectErrorToQuest.run(
      {
        params: { projectId: w.projectId, errorId: e2.id },
        body: { questShortId: first.questShortId },
      },
      { user: w.owner },
    );
    const third = await w.errors.forwardProjectErrorToQuest.run(
      {
        params: { projectId: w.projectId, errorId: e3.id },
        body: { questShortId: first.questShortId },
      },
      { user: w.owner },
    );

    expect(second).toEqual(first);
    expect(third).toEqual(first);

    const quest = await w.probe.quests.getById(first.questId);
    expect(quest.source).toEqual({
      projectErrorId: e1.id,
      projectErrorIds: [e1.id, e2.id, e3.id],
    });

    const rail = await w.errors.listQuestErrors.run(
      { params: { projectId: w.projectId, shortId: first.questShortId } },
      { user: w.owner },
    );
    expect(rail.items.map((it) => it.id)).toEqual([e2.id, e1.id, e3.id]);

    const forwards = await w.delivery.forwardedProjectErrors(w.projectId);
    expect(forwards.map((f) => f.errorId).sort((a, b) => a - b)).toEqual(
      [e1.id, e2.id, e3.id].sort((a, b) => a - b),
    );
  });

  /**
   * Another forward lands on the error between this request's read and its
   * guarded write: the hook claims it first, once.
   */
  const raceOn = (errorId: number) => {
    let armed = true;
    return w.alepha.events.on(
      "repository:update:before",
      async ({ tableName }) => {
        if (!armed || tableName !== "project_errors") return;
        armed = false;
        await w.probe.projectErrors.updateById(errorId, {
          status: "quest:999999",
        });
      },
    );
  };

  it("a link that loses the race rolls back in one transaction, keeping the errors linked before (#Q6421)", async ({
    expect,
  }) => {
    const e1 = await w.fileError("fp-a", "TypeError");
    const e2 = await w.fileError("fp-b", "RangeError");
    const { questId, questShortId } =
      await w.errors.forwardProjectErrorToQuest.run(
        { params: { projectId: w.projectId, errorId: e1.id }, body: {} },
        { user: w.owner },
      );

    const off = raceOn(e2.id);
    await expect(
      w.errors.forwardProjectErrorToQuest.run(
        {
          params: { projectId: w.projectId, errorId: e2.id },
          body: { questShortId },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow("Error already forwarded to a quest");
    off();

    expect((await w.probe.quests.getById(questId)).source).toEqual({
      projectErrorId: e1.id,
    });
  });

  it("a forward that loses the race writes no quest (#Q6421)", async ({
    expect,
  }) => {
    const e1 = await w.fileError("fp-a", "TypeError");
    const before = await w.probe.quests.count({
      projectId: { eq: w.projectId },
    });

    const off = raceOn(e1.id);
    await expect(
      w.errors.forwardProjectErrorToQuest.run(
        { params: { projectId: w.projectId, errorId: e1.id }, body: {} },
        { user: w.owner },
      ),
    ).rejects.toThrow("Error already forwarded to a quest");
    off();

    expect(await w.probe.quests.count({ projectId: { eq: w.projectId } })).toBe(
      before,
    );
  });

  it("hands back all linked errors and records handed_back on every thread when the quest is deleted", async ({
    expect,
  }) => {
    const e1 = await w.fileError("fp-del-1", "ErrorA");
    const e2 = await w.fileError("fp-del-2", "ErrorB");
    const e3 = await w.fileError("fp-del-3", "ErrorC");

    const { questId, questShortId } =
      await w.errors.forwardProjectErrorToQuest.run(
        { params: { projectId: w.projectId, errorId: e1.id }, body: {} },
        { user: w.owner },
      );
    await w.errors.forwardProjectErrorToQuest.run(
      {
        params: { projectId: w.projectId, errorId: e2.id },
        body: { questShortId },
      },
      { user: w.owner },
    );
    await w.errors.forwardProjectErrorToQuest.run(
      {
        params: { projectId: w.projectId, errorId: e3.id },
        body: { questShortId },
      },
      { user: w.owner },
    );

    await w.quests.deleteQuest.run(
      { params: { id: questId } },
      { user: w.owner },
    );

    for (const err of [e1, e2, e3]) {
      const row = await w.probe.projectErrors.getById(err.id);
      expect(row.status).toBe("open");
      expect(row.resolvedAt).toBeUndefined();

      const thread = await w.thread.listProjectErrorThread.run(
        { params: { projectId: w.projectId, errorId: err.id } },
        { user: w.owner },
      );
      expect(
        thread.entries.some(
          (entry) => entry.type === "event" && entry.kind === "handed_back",
        ),
      ).toBe(true);
    }
  });

  it("still refuses adopting a non-error source onto a quest that already has a source", async ({
    expect,
  }) => {
    const e1 = await w.fileError("fp-non-err", "ErrorA");
    const created = await w.errors.forwardProjectErrorToQuest.run(
      { params: { projectId: w.projectId, errorId: e1.id }, body: {} },
      { user: w.owner },
    );

    const questKind = w.resources.require("quest", "test");
    await expect(
      questKind.adopt!({
        projectId: w.projectId,
        shortId: created.questShortId,
        source: { externalTicket: "EXT-1" },
      }),
    ).rejects.toThrow(/already has a source/);
  });

  it("preserves quest.source when a concurrent double-click links the same error to the same quest", async ({
    expect,
  }) => {
    const e1 = await w.fileError("fp-race-1", "RaceErr");
    const existing = await w.quests.createQuest.run(
      {
        body: {
          projectId: w.projectId,
          title: "Existing quest",
          description: "Target for concurrent link",
          priority: "medium",
          area: "api",
        },
      },
      { user: w.owner },
    );

    const results = await Promise.allSettled([
      w.errors.forwardProjectErrorToQuest.run(
        {
          params: { projectId: w.projectId, errorId: e1.id },
          body: { questShortId: existing.shortId },
        },
        { user: w.owner },
      ),
      w.errors.forwardProjectErrorToQuest.run(
        {
          params: { projectId: w.projectId, errorId: e1.id },
          body: { questShortId: existing.shortId },
        },
        { user: w.owner },
      ),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

    const errRow = await w.probe.projectErrors.getById(e1.id);
    expect(errRow.status).toBe(`quest:${existing.id}`);

    const questRow = await w.probe.quests.getById(existing.id);
    expect(questRow.source).toEqual({
      projectErrorId: e1.id,
    });
  });
});
