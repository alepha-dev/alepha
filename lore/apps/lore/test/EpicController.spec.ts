import type { Project } from "@lore/core/schemas";
import { ReadCounter } from "@lore/core/testing";
import { EpicController } from "@lore/plan/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, BadRequestError, ForbiddenError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestEpic,
  createTestFolio,
  filedEpicOf,
  createTestMember,
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

interface TestContext {
  alepha: Alepha;
  controller: EpicController;
  repos: TestEntityRepositories;
  dt: DateTimeProvider;
  counter: ReadCounter;
}

/**
 * Pinned, like every other lore spec: the ROOT vitest config — the one CI
 * runs — sets `DATABASE_URL` to a Postgres URL, which this app's SQLite
 * provider rejects outright. A bare `Alepha.create()` passes under
 * `yarn w lore test` and fails under `yarn test`.
 */
const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  bootLore(alepha);
  alepha.with(ReadCounter);

  // Registered before `start()` — the exact instance later `inject()` calls
  // must hit, so the FK closure `EpicController`'s fixtures reach (projects,
  // users, folioDirectories, ...) is known to the schema sync before boot.
  // See the comment on `TestEntityRepositories`.
  const repos = alepha.inject(TestEntityRepositories);

  await alepha.start();

  return {
    alepha,
    controller: alepha.inject(EpicController),
    repos,
    dt: alepha.inject(DateTimeProvider),
    counter: alepha.inject(ReadCounter),
  };
};

/**
 * A plain, non-DB-backed token is enough: `$secure`'s `action.run()` path
 * reads `options.user` straight off the object (no DB lookup), and the
 * default "user" role grants every non-`admin:*` permission with
 * `ownership: true` — which is what makes `ProjectSecurityService`'s
 * `assertOwner`/`assertMember` actually compare `project.createdBy` to
 * `user.id` instead of bypassing the check.
 */
const ownerToken = (project: { createdBy: string }): UserAccountToken => ({
  id: project.createdBy,
  roles: ["user"],
});

const strangerToken = (): UserAccountToken => ({
  id: crypto.randomUUID(),
  roles: ["user"],
});

/**
 * A token for somebody who belongs to the project without owning it.
 *
 * Unlike {@link strangerToken} this has to touch the database: `members`
 * carries a real FK on `userId`, so a membership row for an invented uuid
 * fails the insert.
 *
 * ⚠️ The absence of a `rank` is what makes the token meaningful: a NULL reads
 * as the built-in `member`, which is exactly what a non-owner is. It used to
 * be `owner: false`, on a column nothing reads any more (#Q1997).
 */
const memberToken = async (
  ctx: TestContext,
  project: Project,
): Promise<UserAccountToken> => {
  const user = await ctx.repos.users.create({});
  await createTestMember(ctx.alepha, project, user.id);
  return { id: user.id, roles: ["user"] };
};

describe("EpicController", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("allocates per-project epic numbers from 1", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);

    const first = await ctx.controller.createEpic(
      { params: { projectId: project.id }, body: { title: "Lore Deploy" } },
      { user },
    );
    const second = await ctx.controller.createEpic(
      { params: { projectId: project.id }, body: { title: "Second" } },
      { user },
    );

    expect([first.number, second.number]).toEqual([1, 2]);
  });

  it("creates an epic in `draft`", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);

    const epic = await ctx.controller.createEpic(
      { params: { projectId: project.id }, body: { title: "Lore Deploy" } },
      { user },
    );

    expect(epic.status).toBe("draft");
  });

  it("marks an epic ready and back, writing its quests' draft and nothing else", async ({
    expect,
  }) => {
    // The epic's status writes its quests' draft (#Q4373, epic #E178), and
    // nothing else of them: the default release moved to the START with
    // #Q2223, where the first accept carries it down
    // (`quest-epic-workflow.spec.ts`).
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    await ctx.repos.releases.create({
      projectId: project.id,
      number: 1,
      tag: "0.30.0",
      title: "0.30.0",
      description: "",
      defaultSince: new Date().toISOString(),
    });
    const epic = await createTestEpic(ctx.alepha, project, {
      status: "draft",
    });
    const quest = await createTestQuest(ctx.alepha, project, {
      epicId: epic.id,
      draftAt: "2026-11-28T00:00:00.000Z",
    });

    const ready = await ctx.controller.setEpicStatus(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user },
    );
    expect(ready.status).toBe("ready");
    // Nothing started, so nothing is stamped and no release is taken.
    expect(ready.startedAt).toBeUndefined();
    expect(ready.releaseId).toBeUndefined();
    const released = await ctx.repos.quests.getById(quest.id);
    expect(released.draftAt).toBeUndefined();
    expect(released.readyAt).toBeDefined();

    const back = await ctx.controller.setEpicStatus(
      { params: { id: epic.id }, body: { status: "draft" } },
      { user },
    );
    expect(back.status).toBe("draft");

    const after = await ctx.repos.quests.getById(quest.id);
    expect(after.draftAt).toBeDefined();
    expect(after.releaseId).toBeUndefined();
    expect(after.acceptedAt).toBeUndefined();
  });

  it("counts every quest in its progress, drafts included", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project, {
      status: "draft",
    });
    await createTestQuest(ctx.alepha, project, { epicId: epic.id });
    await createTestQuest(ctx.alepha, project, {
      epicId: epic.id,
      completedAt: ctx.dt.nowISOString(),
    });

    const [resource] = await ctx.controller.getEpics(
      { params: { projectId: project.id } },
      { user },
    );

    expect(resource.progress).toEqual({
      completed: 1,
      inProgress: 0,
      shelved: 0,
      // None of them shelved by an epic shelve (#Q2672).
      shelvedWithEpic: 0,
      total: 2,
    });
    expect(resource.questCount).toBe(2);
  });

  it("splits progress into completed, in-progress and shelved buckets", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project);
    // One of each: untouched, accepted, completed, shelved.
    await createTestQuest(ctx.alepha, project, { epicId: epic.id });
    await createTestQuest(ctx.alepha, project, {
      epicId: epic.id,
      acceptedAt: ctx.dt.nowISOString(),
    });
    await createTestQuest(ctx.alepha, project, {
      epicId: epic.id,
      acceptedAt: ctx.dt.nowISOString(),
      completedAt: ctx.dt.nowISOString(),
    });
    await createTestQuest(ctx.alepha, project, {
      epicId: epic.id,
      shelvedAt: ctx.dt.nowISOString(),
    });

    const [resource] = await ctx.controller.getEpics(
      { params: { projectId: project.id } },
      { user },
    );

    // `inProgress` must exclude the completed quest even though it also
    // carries `acceptedAt` — the buckets are disjoint, so the untouched
    // remainder the list row derives (total - the three) is exactly 1.
    expect(resource.progress).toEqual({
      completed: 1,
      inProgress: 1,
      shelved: 1,
      // None of them shelved by an epic shelve (#Q2672).
      shelvedWithEpic: 0,
      total: 4,
    });
  });

  it("cuts each description to one line with brief, and keeps it whole without", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const long = `## Goal\n\nShip   the ${"amber ".repeat(80)}`;
    await createTestEpic(ctx.alepha, project, { description: long });
    await createTestEpic(ctx.alepha, project, { description: "Short\nplan" });

    const whole = await ctx.controller.getEpics(
      { params: { projectId: project.id } },
      { user },
    );
    expect(whole.map((epic) => epic.description)).toEqual([
      long,
      "Short\nplan",
    ]);

    // #Q3713: the epic list draws one truncated line of it, and the whole
    // list of a large project was 1 MB, 94% of it descriptions.
    const brief = await ctx.controller.getEpics(
      { params: { projectId: project.id }, query: { brief: true } },
      { user },
    );
    const cut = long.replace(/\s+/g, " ").trim().slice(0, 240);
    expect(brief.map((epic) => epic.description)).toEqual([
      `${cut}…`,
      "Short plan",
    ]);
    expect(brief.map((epic) => epic.progress)).toEqual(
      whole.map((epic) => epic.progress),
    );
  });

  it("reads the quests table a constant number of times per listing", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const params = { params: { projectId: project.id } };

    const epic = await createTestEpic(ctx.alepha, project);
    await createTestQuest(ctx.alepha, project, { epicId: epic.id });

    ctx.counter.reset();
    await ctx.controller.getEpics(params, { user });
    const one = ctx.counter.of("quests");

    for (let i = 0; i < 7; i += 1) {
      const extra = await createTestEpic(ctx.alepha, project);
      await createTestQuest(ctx.alepha, project, { epicId: extra.id });
    }

    ctx.counter.reset();
    const resources = await ctx.controller.getEpics(params, { user });
    const eight = ctx.counter.of("quests");

    // Eight epics, ONE read: a single grouped aggregate carrying total,
    // completed and shelved as plain counts and `inProgress` as a
    // conditioned one. The per-epic form was four counts EACH, which is
    // where `GET /api/getEpics/1` got its 89 D1 round trips.
    //
    // Exact, never `toBeLessThan`: an upper bound passes just as happily
    // when a later change stops counting anything at all.
    expect({ one, eight }).toEqual({ one: 1, eight: 1 });
    expect(resources).toHaveLength(8);
    expect(resources.map((r) => r.questCount)).toEqual([
      1, 1, 1, 1, 1, 1, 1, 1,
    ]);
  });

  it("reports zeros for an epic holding no quests", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    await createTestEpic(ctx.alepha, project);

    // The grouped aggregate returns NO ROW for an empty group, so this is
    // the case the batched path has to default rather than read back.
    const [resource] = await ctx.controller.getEpics(
      { params: { projectId: project.id } },
      { user },
    );

    expect(resource.progress).toEqual({
      completed: 0,
      inProgress: 0,
      shelved: 0,
      total: 0,
    });
    expect(resource.questCount).toBe(0);
  });

  it("lists nothing, with one aggregate beside the empty read, for a project with no epics", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);

    ctx.counter.reset();
    const resources = await ctx.controller.getEpics(
      { params: { projectId: project.id } },
      { user },
    );

    // The rollup is keyed on the project, not on the epic ids, so it runs
    // BESIDE the epic read rather than after it (#Q2636): one aggregate
    // statement that finds no rows, and no extra round trip. It used to be
    // skipped for an empty list because `inArray: []` throws; nothing here
    // builds an `inArray` any more.
    expect(resources).toEqual([]);
    expect(ctx.counter.of("quests")).toBe(1);
  });

  it("gets an epic by its per-project number", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project, {
      number: 1,
      title: "Deploy",
    });

    const resource = await ctx.controller.getEpicByNumber(
      { params: { projectId: project.id, number: 1 } },
      { user },
    );

    expect(resource.id).toBe(epic.id);
    expect(resource.title).toBe("Deploy");
  });

  it("updates title and description", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project, { title: "Old" });

    const updated = await ctx.controller.updateEpic(
      { params: { id: epic.id }, body: { title: "New title" } },
      { user },
    );

    expect(updated.title).toBe("New title");
  });

  /**
   * #Q2353 took the Edit button off the page of a started or completed epic.
   * It took nothing off the server: an epic's own fields stay editable in
   * every status, which is how an agent links an outcome folio from a
   * completed epic's description.
   */
  it("still updates the title and description of a started or completed epic", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const started = await createTestEpic(ctx.alepha, project, {
      status: "in_progress",
    });
    const completed = await createTestEpic(ctx.alepha, project, {
      status: "completed",
      completedAt: "2026-09-04T01:00:00.000Z",
    });

    for (const epic of [started, completed]) {
      const updated = await ctx.controller.updateEpic(
        {
          params: { id: epic.id },
          body: { title: "Renamed", description: "Outcome: [[#F1]]" },
        },
        { user },
      );
      expect(updated.title).toBe("Renamed");
      expect(updated.description).toBe("Outcome: [[#F1]]");
      expect(updated.status).toBe(epic.status);
    }
  });

  /**
   * ⚠️ Epic #31 made this a one-way ratchet with two forward clicks, Begin
   * and Conclude. #Q2223 replaced both: `draft` and `ready` are the only
   * statuses set by hand, both ways, and `in_progress` and `completed` are
   * written by the quest requests that make them true. So the body schema
   * offers two values, and the refusals left are the ones that would move a
   * started or completed epic backwards.
   */
  it("refuses to move a started or completed epic back, naming the way forward", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const started = await createTestEpic(ctx.alepha, project, {
      status: "in_progress",
      startedAt: "2026-09-04T00:00:00.000Z",
    });
    const completed = await createTestEpic(ctx.alepha, project, {
      status: "completed",
      startedAt: "2026-09-04T00:00:00.000Z",
      completedAt: "2026-09-04T01:00:00.000Z",
    });
    const move = (epic: { id: number }, status: "draft" | "ready") =>
      ctx.controller.setEpicStatus(
        { params: { id: epic.id }, body: { status } },
        { user },
      );

    await expect(move(started, "ready")).rejects.toThrow(
      `Cannot move Epic #E${started.number} from in_progress to ready. Work has started and its plan is frozen. Shelve what will not be done, or create a new epic.`,
    );
    await expect(move(started, "draft")).rejects.toThrow(
      `Cannot move Epic #E${started.number} from in_progress to draft. Work has started and its plan is frozen.`,
    );
    await expect(move(completed, "ready")).rejects.toThrow(
      `Cannot move Epic #E${completed.number} from completed to ready. It is completed. Create a new epic that depends on it.`,
    );

    // Nothing moved, and `completedAt` is never cleared.
    expect((await ctx.repos.epics.getById(started.id)).status).toBe(
      "in_progress",
    );
    const sealed = await ctx.repos.epics.getById(completed.id);
    expect(sealed.status).toBe("completed");
    expect(sealed.completedAt).toBe("2026-09-04T01:00:00.000Z");
  });

  it("never lets a request ask for in_progress or completed", async ({
    expect,
  }) => {
    // Refused by the body schema itself, before the handler: the two
    // automatic statuses are not a value this action takes.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project, {
      status: "ready",
    });

    for (const status of ["in_progress", "completed"]) {
      await expect(
        ctx.controller.setEpicStatus(
          { params: { id: epic.id }, body: { status } as never },
          { user },
        ),
      ).rejects.toThrow();
    }
    expect((await ctx.repos.epics.getById(epic.id)).status).toBe("ready");
  });

  it("treats the same status as a no-op that writes nothing", async ({
    expect,
  }) => {
    // `epic_set_status` is declared idempotent.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const ready = await createTestEpic(ctx.alepha, project, {
      status: "ready",
    });
    const before = await ctx.repos.epics.getById(ready.id);

    const result = await ctx.controller.setEpicStatus(
      { params: { id: ready.id }, body: { status: "ready" } },
      { user },
    );

    expect(result.status).toBe("ready");
    const after = await ctx.repos.epics.getById(ready.id);
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it("deletes its quests with it while draft or ready, and keeps its folios unfiled", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    for (const status of ["draft", "ready"] as const) {
      const epic = await createTestEpic(ctx.alepha, project, { status });
      const first = await createTestQuest(ctx.alepha, project, {
        epicId: epic.id,
      });
      const second = await createTestQuest(ctx.alepha, project, {
        epicId: epic.id,
      });
      // A loose quest that waited on one of the epic's: the delete path
      // clears the edge, as `deleteQuest` does.
      const dependent = await createTestQuest(ctx.alepha, project, {
        dependsOn: first.id,
      });
      const folio = await createTestFolio(ctx.alepha, project, {
        epicId: epic.id,
      });

      const result = await ctx.controller.deleteEpic(
        { params: { id: epic.id } },
        { user },
      );

      expect(result).toEqual({ ok: true, count: 2 });
      for (const quest of [first, second]) {
        expect(
          await ctx.repos.quests.findOne({ where: { id: { eq: quest.id } } }),
        ).toBeUndefined();
      }
      expect(
        (await ctx.repos.quests.getById(dependent.id)).dependsOn,
      ).toBeUndefined();
      expect(await ctx.repos.folios.getById(folio.id)).toBeDefined();
      expect(await filedEpicOf(ctx.alepha, folio.id)).toBeUndefined();
      expect(
        await ctx.repos.epics.findOne({ where: { id: { eq: epic.id } } }),
      ).toBeUndefined();
    }
  });

  it("answers a zero count for an epic with no quests", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project);

    const result = await ctx.controller.deleteEpic(
      { params: { id: epic.id } },
      { user },
    );

    expect(result).toEqual({ ok: true, count: 0 });
  });

  it("attaches and detaches a quest, updating the progress rollup", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project);
    const quest = await createTestQuest(ctx.alepha, project);

    const attached = await ctx.controller.attachQuest(
      { params: { id: epic.id }, body: { questId: quest.id } },
      { user },
    );
    expect(attached.progress.total).toBe(1);
    expect((await ctx.repos.quests.getById(quest.id)).epicId).toBe(epic.id);

    const detached = await ctx.controller.detachQuest(
      { params: { id: epic.id, questId: quest.id } },
      { user },
    );
    expect(detached.progress.total).toBe(0);
    expect((await ctx.repos.quests.getById(quest.id)).epicId).toBeUndefined();
  });

  it("refuses to attach a quest from a different project", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const otherProject = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project);
    const foreignQuest = await createTestQuest(ctx.alepha, otherProject);

    await expect(
      ctx.controller.attachQuest(
        { params: { id: epic.id }, body: { questId: foreignQuest.id } },
        { user },
      ),
    ).rejects.toThrow(BadRequestError);
  });

  /**
   * The plan freeze (epic #31). The WORDING is pinned on
   * `EpicWorkflowService.spec.ts`; these cases are about the refusal
   * reaching each handler and the row staying where it was.
   */
  it("refuses to attach a quest to an in-progress or completed epic", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const started = await createTestEpic(ctx.alepha, project, {
      status: "in_progress",
    });
    const completed = await createTestEpic(ctx.alepha, project, {
      status: "completed",
    });
    const quest = await createTestQuest(ctx.alepha, project);

    await expect(
      ctx.controller.attachQuest(
        { params: { id: started.id }, body: { questId: quest.id } },
        { user },
      ),
    ).rejects.toThrow(
      `Cannot add a quest: Epic #E${started.number} is in progress. Its plan is frozen. File this in a new epic, or add an objective to a quest already in it.`,
    );
    await expect(
      ctx.controller.attachQuest(
        { params: { id: completed.id }, body: { questId: quest.id } },
        { user },
      ),
    ).rejects.toThrow(
      `Cannot add a quest: Epic #E${completed.number} is completed. File this in a new epic.`,
    );
    expect((await ctx.repos.quests.getById(quest.id)).epicId).toBeUndefined();
  });

  it("attaches to and detaches from a ready epic, whose plan is still open", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project, {
      status: "ready",
    });
    const quest = await createTestQuest(ctx.alepha, project);

    await ctx.controller.attachQuest(
      { params: { id: epic.id }, body: { questId: quest.id } },
      { user },
    );
    expect((await ctx.repos.quests.getById(quest.id)).epicId).toBe(epic.id);

    await ctx.controller.detachQuest(
      { params: { id: epic.id, questId: quest.id } },
      { user },
    );
    expect((await ctx.repos.quests.getById(quest.id)).epicId).toBeUndefined();
  });

  it("refuses to detach a quest from an in-progress epic, naming shelve", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project, {
      status: "in_progress",
    });
    const quest = await createTestQuest(ctx.alepha, project, {
      epicId: epic.id,
    });

    await expect(
      ctx.controller.detachQuest(
        { params: { id: epic.id, questId: quest.id } },
        { user },
      ),
    ).rejects.toThrow(
      `Cannot remove quest #Q${quest.shortId}: Epic #E${epic.number} is in progress. Its plan is frozen. Shelve it instead.`,
    );
    expect((await ctx.repos.quests.getById(quest.id)).epicId).toBe(epic.id);
  });

  it("a move between epics has to satisfy both ends", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const frozen = await createTestEpic(ctx.alepha, project, {
      status: "in_progress",
    });
    const open = await createTestEpic(ctx.alepha, project, {
      status: "draft",
    });
    const alsoOpen = await createTestEpic(ctx.alepha, project, {
      status: "ready",
    });

    // Out of a frozen plan into an open one: refused on the SOURCE. The
    // MCP `quest_update` path is one `attachQuest` on the target, so this is
    // the only place the source is ever checked.
    const held = await createTestQuest(ctx.alepha, project, {
      epicId: frozen.id,
    });
    await expect(
      ctx.controller.attachQuest(
        { params: { id: open.id }, body: { questId: held.id } },
        { user },
      ),
    ).rejects.toThrow(
      `Cannot remove quest #Q${held.shortId}: Epic #E${frozen.number} is in progress. Its plan is frozen. Shelve it instead.`,
    );
    expect((await ctx.repos.quests.getById(held.id)).epicId).toBe(frozen.id);

    // Between two open plans: fine.
    const free = await createTestQuest(ctx.alepha, project, {
      epicId: open.id,
    });
    await ctx.controller.attachQuest(
      { params: { id: alsoOpen.id }, body: { questId: free.id } },
      { user },
    );
    expect((await ctx.repos.quests.getById(free.id)).epicId).toBe(alsoOpen.id);
  });

  it("re-attaching a quest already in a frozen epic is a no-op, not a refusal", async ({
    expect,
  }) => {
    // `attachQuest` is idempotent, and the freeze must not turn a repeat of
    // an earlier, legal attach into an error.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project, {
      status: "in_progress",
    });
    const quest = await createTestQuest(ctx.alepha, project, {
      epicId: epic.id,
    });

    const result = await ctx.controller.attachQuest(
      { params: { id: epic.id }, body: { questId: quest.id } },
      { user },
    );
    expect(result.progress.total).toBe(1);
  });

  it("refuses to delete an in-progress or completed epic, and touches none of its quests", async ({
    expect,
  }) => {
    // Deleting the epic deletes its quests, so it takes the rule deleting one
    // quest out of an epic already follows: draft or ready only. Started or
    // shipped work is shelved instead.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    for (const [status, message] of [
      ["in_progress", /is in progress.*Shelve the epic instead/],
      ["completed", /is completed/],
    ] as const) {
      const epic = await createTestEpic(ctx.alepha, project, { status });
      const quest = await createTestQuest(ctx.alepha, project, {
        epicId: epic.id,
      });

      await expect(
        ctx.controller.deleteEpic({ params: { id: epic.id } }, { user }),
      ).rejects.toThrow(message);

      expect((await ctx.repos.quests.getById(quest.id)).epicId).toBe(epic.id);
      expect(await ctx.repos.epics.getById(epic.id)).toBeDefined();
    }
  });

  /**
   * The filing is a `filed` row in the link graph, and a save of the epic's
   * description re-syncs that same graph's mentions (#Q2626). The re-sync
   * deletes and rewrites only the rows with no relation: before it did, every
   * epic whose description was saved lost the folios it filed.
   */
  it("keeps the folios it files when its description is saved, mention included", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project);
    const folio = await createTestFolio(ctx.alepha, project);
    await ctx.controller.attachFolio(
      { params: { id: epic.id }, body: { folioId: folio.id } },
      { user },
    );

    await ctx.controller.updateEpic(
      {
        params: { id: epic.id },
        body: { description: `Plan in [[#F${folio.shortId}]].` },
      },
      { user },
    );
    await ctx.controller.updateEpic(
      { params: { id: epic.id }, body: { description: "Nothing linked." } },
      { user },
    );

    expect(await filedEpicOf(ctx.alepha, folio.id)).toBe(epic.id);
    const rows = await ctx.alepha
      .inject(TestEntityRepositories)
      .folioLinks.findMany({
        where: { fromType: { eq: "epic" }, fromId: { eq: String(epic.id) } },
      });
    expect(rows.map((row) => row.relation ?? "mention")).toEqual(["filed"]);
  });

  it("attaches and detaches a folio", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project);
    const folio = await createTestFolio(ctx.alepha, project);

    await ctx.controller.attachFolio(
      { params: { id: epic.id }, body: { folioId: folio.id } },
      { user },
    );
    expect(await filedEpicOf(ctx.alepha, folio.id)).toBe(epic.id);

    await ctx.controller.detachFolio(
      { params: { id: epic.id, folioId: folio.id } },
      { user },
    );
    expect(await filedEpicOf(ctx.alepha, folio.id)).toBeUndefined();
  });

  it("refuses to attach a folio from a different project", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const otherProject = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const epic = await createTestEpic(ctx.alepha, project);
    const foreignFolio = await createTestFolio(ctx.alepha, otherProject);

    await expect(
      ctx.controller.attachFolio(
        { params: { id: epic.id }, body: { folioId: foreignFolio.id } },
        { user },
      ),
    ).rejects.toThrow(BadRequestError);
  });

  it("refuses to mutate an epic for a non-member", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const epic = await createTestEpic(ctx.alepha, project);
    const stranger = strangerToken();

    await expect(
      ctx.controller.updateEpic(
        { params: { id: epic.id }, body: { title: "Hijacked" } },
        { user: stranger },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  /**
   * The gate is membership, not ownership — a plain member creates epics
   * exactly as they create the quests and folios an epic groups.
   */
  it("lets a plain member create, rename and mark an epic ready", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const member = await memberToken(ctx, project);

    const created = await ctx.controller.createEpic(
      {
        params: { projectId: project.id },
        body: { title: "Member's epic" },
      },
      { user: member },
    );
    expect(created.title).toBe("Member's epic");

    const renamed = await ctx.controller.updateEpic(
      { params: { id: created.id }, body: { title: "Renamed by member" } },
      { user: member },
    );
    expect(renamed.title).toBe("Renamed by member");

    const ready = await ctx.controller.setEpicStatus(
      { params: { id: created.id }, body: { status: "ready" } },
      { user: member },
    );
    expect(ready.status).toBe("ready");
  });

  it("lets a plain member attach a quest to an epic", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const member = await memberToken(ctx, project);

    const epic = await createTestEpic(ctx.alepha, project);
    const quest = await createTestQuest(ctx.alepha, project);

    const withQuest = await ctx.controller.attachQuest(
      { params: { id: epic.id }, body: { questId: quest.id } },
      { user: member },
    );

    expect(withQuest.questCount).toBe(1);
  });

  it("refs carry the status the badge counts, and only this project's", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);

    await createTestEpic(ctx.alepha, project, { status: "draft" });
    await createTestEpic(ctx.alepha, project, { status: "ready" });
    await createTestEpic(ctx.alepha, project, { status: "in_progress" });
    await createTestEpic(ctx.alepha, project, { status: "completed" });

    // A neighbouring project's draft epic must not leak into the badge.
    const other = await createTestProject(ctx.alepha);
    await createTestEpic(ctx.alepha, other, { status: "draft" });

    const refs = await ctx.controller.getEpicRefs(
      { params: { projectId: project.id } },
      { user },
    );

    expect(refs).toHaveLength(4);
    // The draft-epic badge is derived from this list client-side, so the
    // count it used to fetch is now a property of what comes back.
    expect(refs.filter((epic) => epic.status === "draft")).toHaveLength(1);
  });

  it("refs carry the four fields and NOT the description", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    await createTestEpic(ctx.alepha, project, { status: "draft" });

    const [ref] = await ctx.controller.getEpicRefs(
      { params: { projectId: project.id } },
      { user },
    );

    // The whole reason this action exists beside `getEpics`: the description
    // is `size: "rich"` and is 96% of the epic list's payload. A reader that
    // only needs `#7` must not pay for it on every project navigation.
    expect(Object.keys(ref!).sort()).toEqual([
      "id",
      "number",
      "status",
      "title",
    ]);
  });

  it("reads the epics it names only, each with its quests done (#Q5992)", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const named = await createTestEpic(ctx.alepha, project, {
      status: "ready",
    });
    await createTestEpic(ctx.alepha, project, { status: "draft" });

    const refs = await ctx.controller.getEpicRefs(
      {
        params: { projectId: project.id },
        query: { numbers: `${named.number},9999` },
      },
      { user },
    );

    expect(refs.map((it) => [it.number, it.status, it.progress])).toEqual([
      [named.number, "ready", { completed: 0, total: 0 }],
    ]);
  });

  it("refuses to read epic refs for a non-member", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);

    await expect(
      ctx.controller.getEpicRefs(
        { params: { projectId: project.id } },
        { user: strangerToken() },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("refuses to read a project's epics for a non-member", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const stranger = strangerToken();

    await expect(
      ctx.controller.getEpics(
        { params: { projectId: project.id } },
        { user: stranger },
      ),
    ).rejects.toThrow(ForbiddenError);
  });
});
