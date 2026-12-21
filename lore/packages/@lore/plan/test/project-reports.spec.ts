import {
  ProjectAnalytics,
  ProjectAnalyticsController,
  ProjectController,
} from "@lore/core/api";
import type { ReportsQuery } from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  ProjectReportsController,
  ProjectReportsService,
  QuestController,
  QuestDraftService,
} from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import { WorkTestEntities } from "../src/testing/index.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

interface TestContext {
  alepha: Alepha;
  adminUserController: AdminUserController;
  projectController: ProjectController;
  questController: QuestController;
  reportsController: ProjectReportsController;
  fakeProvider: FakeProvider;
  repos: WorkTestEntities;
  now: () => number;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LorePlanApi);

  // Registered before `start()` so the draft tests below can write `epics`
  // rows directly, without the Plan capability's `epics` option.
  const repos = alepha.inject(WorkTestEntities);

  await alepha.start();

  return {
    alepha,
    adminUserController: alepha.inject(AdminUserController),
    projectController: alepha.inject(ProjectController),
    questController: alepha.inject(QuestController),
    reportsController: alepha.inject(ProjectReportsController),
    fakeProvider: alepha.inject(FakeProvider),
    repos,
    now: () => alepha.inject(DateTimeProvider).nowMillis(),
  };
};

async function createTestUser(
  ctx: TestContext,
  roles: string[] = ["user"],
): Promise<{ id: string; roles: string[] }> {
  const fakeUser = ctx.fakeProvider.generate(userDataSchema);
  const response = await ctx.adminUserController.createUser.fetch(
    { body: { ...fakeUser, roles } },
    { user: adminUser },
  );
  return { id: response.data.id, roles: response.data.roles };
}

async function createTestProject(
  ctx: TestContext,
  user: { id: string; roles: string[] },
): Promise<{ id: number; title: string }> {
  const response = await ctx.projectController.createProject.fetch(
    { body: { title: "Test Project" } },
    { user },
  );
  return { id: response.data.id, title: response.data.title };
}

async function createTestQuest(
  ctx: TestContext,
  user: { id: string; roles: string[] },
  projectId: number,
  overrides: Partial<{
    title: string;
    area: string;
    priority: "optional" | "low" | "medium" | "high";
    tags: string[];
  }> = {},
) {
  const response = await ctx.questController.createQuest.fetch(
    {
      body: {
        title: overrides.title ?? "Test Quest",
        description: "<p>Test description</p>",
        area: overrides.area ?? "core",
        priority: overrides.priority ?? "medium",
        tags: overrides.tags ?? [],
        projectId,
        objectives: [],
      },
    },
    { user },
  );
  return response.data;
}

/**
 * The figures the dashboard and Flow share, read off the service: no tab shows
 * them whole any more (#Q3016). Shaped like an action's answer so the specs read
 * the same.
 */
let reports: ProjectReportsService;
const overviewOf = async (
  request: { params: { id: number }; query?: Partial<ReportsQuery> },
  _options?: unknown,
) => ({
  data: await reports.overview(request.params.id, request.query ?? {}),
});
const questsOf = async (
  request: { params: { id: number }; query?: Partial<ReportsQuery> },
  _options?: unknown,
) => ({
  data: await reports.questsReport(request.params.id, request.query ?? {}),
});

describe("ProjectReportsController", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
    reports = ctx.alepha.inject(ProjectReportsService);
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  describe("getReportsOverview", () => {
    /**
     * Builds a project with quests in mixed lifecycle states: one
     * completed (accepted + completed), one accepted-only, one brand-new.
     * Reports is unlocked by `createTestProject`.
     */
    const setupReportsProject = async () => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);

      // Completed quest — accepted then completed.
      const done = await createTestQuest(ctx, owner, project.id, {
        title: "Completed Quest",
        area: "core",
      });
      await ctx.questController.acceptQuest.fetch(
        { params: { id: done.id } },
        { user: owner },
      );
      await ctx.questController.completeQuest.fetch(
        { params: { id: done.id }, body: {} },
        { user: owner },
      );

      // Accepted-only quest.
      const accepted = await createTestQuest(ctx, owner, project.id, {
        title: "Accepted Quest",
        area: "core",
      });
      await ctx.questController.acceptQuest.fetch(
        { params: { id: accepted.id } },
        { user: owner },
      );

      // Brand-new quest.
      await createTestQuest(ctx, owner, project.id, {
        title: "New Quest",
        area: "frontend",
      });

      return {
        projectId: project.id,
        owner,
        controller: ctx.reportsController,
      };
    };

    it("getReportsOverview returns KPIs, burn-up and attention counts", async ({
      expect,
    }) => {
      const c = await setupReportsProject();
      const res = await overviewOf(
        { params: { id: c.projectId } },
        { user: c.owner },
      );
      expect(res.data.kpis.totalQuests).toBeGreaterThanOrEqual(3);
      expect(res.data.kpis.openQuests).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(res.data.burnup)).toBe(true);
      expect(res.data.attention).toHaveProperty("staleQuests");
    });

    it("getReportsQuests returns the funnel, breakdowns and aging list", async ({
      expect,
    }) => {
      const ctx = await setupReportsProject();
      const res = await questsOf(
        { params: { id: ctx.projectId } },
        { user: ctx.owner },
      );
      expect(
        res.data.funnel.todo +
          res.data.funnel.inProgress +
          res.data.funnel.completed,
      ).toBeGreaterThanOrEqual(3);
      expect(Array.isArray(res.data.byArea)).toBe(true);
      expect(Array.isArray(res.data.aging)).toBe(true);
    });

    /**
     * The tag breakdown (#Q2083), and the property that separates it from
     * every other breakdown on the page.
     *
     * ⚠️ A quest carries SEVERAL tags, so it is counted once per tag and the
     * rows do not sum to the project's quest count. `byArea` and
     * `byPriority` partition the project; this one deliberately does not,
     * which is why the section says so under its heading.
     */
    it("getReportsQuests counts a quest under each of its tags", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);

      const both = await createTestQuest(ctx, owner, project.id, {
        title: "Tagged twice",
        area: "core",
        tags: ["bug", "regression"],
      });
      await ctx.questController.acceptQuest.fetch(
        { params: { id: both.id } },
        { user: owner },
      );
      await ctx.questController.completeQuest.fetch(
        { params: { id: both.id }, body: {} },
        { user: owner },
      );

      await createTestQuest(ctx, owner, project.id, {
        title: "Still open",
        area: "core",
        tags: ["bug"],
      });

      // No tags at all: it must not become an "Unassigned" bar the way an
      // area does. A quest with no tag belongs to no tag.
      await createTestQuest(ctx, owner, project.id, {
        title: "Untagged",
        area: "core",
      });

      const res = await questsOf(
        { params: { id: project.id } },
        { user: owner },
      );

      const byTag = Object.fromEntries(
        res.data.byTag.map((row) => [row.tag, row]),
      );

      // The completed quest is counted under BOTH of its tags.
      expect(byTag.bug).toEqual({ tag: "bug", completed: 1, remaining: 1 });
      expect(byTag.regression).toEqual({
        tag: "regression",
        completed: 1,
        remaining: 0,
      });
      // Three quests, four tag-counts: the overlap this axis is for.
      expect(res.data.byTag).toHaveLength(2);
      const counted = res.data.byTag.reduce(
        (sum, row) => sum + row.completed + row.remaining,
        0,
      );
      expect(counted).toBe(3);
    });
  });

  /**
   * The figures #Q2994 corrected: each one counted something other than what
   * its label said, and the dashboard showed the same numbers.
   */
  describe("what the figures count", () => {
    const hour = 3_600_000;
    const day = 24 * hour;

    const finished = async (
      owner: { id: string; roles: string[] },
      projectId: number,
      title: string,
    ) => {
      const quest = await createTestQuest(ctx, owner, projectId, { title });
      await ctx.questController.acceptQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );
      await ctx.questController.completeQuest.fetch(
        { params: { id: quest.id }, body: {} },
        { user: owner },
      );
      return quest;
    };

    const overview = async (
      owner: { id: string; roles: string[] },
      projectId: number,
    ) =>
      (await overviewOf({ params: { id: projectId } }, { user: owner })).data;

    it("active members are the ones who touched a quest, not the organization", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const row = await ctx.repos.projects.getOne({
        where: { id: { eq: project.id } },
      });
      const idle = await createTestUser(ctx);
      await ctx.repos.organizationMembers.create({
        organizationId: row.organizationId!,
        userId: idle.id,
        rank: "member",
      });

      await createTestQuest(ctx, owner, project.id);

      expect((await overview(owner, project.id)).kpis.activeMembers).toBe(1);
    });

    it("a held quest is neither in progress, stale nor aging", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const held = await createTestQuest(ctx, owner, project.id);
      await ctx.repos.quests.updateById(held.id, {
        acceptedAt: new Date(ctx.now() - 30 * day).toISOString(),
        acceptedBy: owner.id,
        heldAt: new Date(ctx.now() - day).toISOString(),
        heldBy: owner.id,
      });

      const data = await overview(owner, project.id);
      expect(data.kpis.openQuests).toBe(0);
      expect(data.kpis.heldQuests).toBe(1);
      expect(data.attention.staleQuests).toBe(0);

      const quests = await questsOf(
        { params: { id: project.id } },
        { user: owner },
      );
      expect(quests.data.funnel).toMatchObject({
        todo: 0,
        inProgress: 0,
        held: 1,
      });
      expect(quests.data.aging).toEqual([]);
    });

    it("a held to-do quest is not counted as not started", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      await createTestQuest(ctx, owner, project.id);
      const held = await createTestQuest(ctx, owner, project.id);
      await ctx.repos.quests.updateById(held.id, {
        heldAt: new Date(ctx.now()).toISOString(),
        heldBy: owner.id,
      });

      const data = await overview(owner, project.id);
      expect(data.attention.notStartedQuests).toBe(1);
    });

    it("an assigned to-do quest is not started and not unassigned either (#Q4824)", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      await createTestQuest(ctx, owner, project.id);
      const planned = await createTestQuest(ctx, owner, project.id);
      await ctx.questController.assignQuest.fetch(
        { params: { id: planned.id }, body: { userId: owner.id } },
        { user: owner },
      );

      const data = await overview(owner, project.id);
      expect(data.attention).toMatchObject({
        notStartedQuests: 2,
        unassignedQuests: 1,
        assignedNotStartedQuests: 1,
      });
      expect(data.kpis.openQuests).toBe(0);
    });

    it("cycle time is a median with p85 beside it, one old quest moves only p85", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const now = ctx.now();
      for (const hours of [10, 10, 10, 1000]) {
        const quest = await finished(owner, project.id, `${hours}h`);
        await ctx.repos.quests.updateById(quest.id, {
          acceptedAt: new Date(now - hours * hour).toISOString(),
          completedAt: new Date(now).toISOString(),
        });
      }

      const { kpis } = await overview(owner, project.id);
      expect(kpis.medianCycleTimeHours).toBeCloseTo(10);
      expect(kpis.p85CycleTimeHours).toBeCloseTo(1000);
    });

    it("hold time is out of cycle time", async ({ expect }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const now = ctx.now();
      const quest = await finished(owner, project.id, "Waited");
      const at = (ago: number) => new Date(now - ago * hour).toISOString();
      await ctx.repos.quests.updateById(quest.id, {
        acceptedAt: at(100),
        completedAt: at(0),
        history: [
          { at: at(90), by: owner.id, action: "held" },
          { at: at(30), by: owner.id, action: "unheld" },
        ],
      });

      const { kpis } = await overview(owner, project.id);
      expect(kpis.medianCycleTimeHours).toBeCloseTo(40);
    });

    it("the burn-up is 90 calendar days, zero-filled, carrying older totals", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const quest = await finished(owner, project.id, "Long ago");
      const at = new Date(ctx.now() - 200 * day).toISOString();
      await ctx.repos.quests.updateById(quest.id, { completedAt: at });

      const { burnup } = await overview(owner, project.id);
      expect(burnup).toHaveLength(90);
      expect(burnup[0]?.completed).toBe(1);
      expect(burnup.at(-1)?.completed).toBe(1);
      const dates = burnup.map((point) => Date.parse(point.date));
      for (let index = 1; index < dates.length; index++) {
        expect(dates[index]! - dates[index - 1]!).toBe(day);
      }
    });

    it("draws nothing for a project with no quest", async ({ expect }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);

      expect((await overview(owner, project.id)).burnup).toEqual([]);
    });
  });

  /**
   * The Flow tab's report (#Q5974).
   */
  describe("getReportsFlow", () => {
    const day = 86_400_000;
    const minute = 60_000;

    const seed = async () => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const now = ctx.now();
      const iso = (ago: number) => new Date(now - ago).toISOString();
      /**
       * A quest accepted `cycle` minutes before it was completed, `ago` ago.
       */
      const done = async (
        cycle: number,
        ago = 0,
        patch: Record<string, unknown> = {},
      ) => {
        const quest = await createTestQuest(ctx, owner, project.id);
        await ctx.repos.quests.updateById(quest.id, {
          createdAt: iso(ago + (cycle + 60) * minute),
          acceptedAt: iso(ago + cycle * minute),
          acceptedBy: owner.id,
          completedAt: iso(ago),
          completedBy: owner.id,
          ...patch,
        });
        return quest;
      };
      const report = async (query: ReportsQuery = {}) =>
        (
          await ctx.reportsController.getReportsFlow.fetch(
            { params: { id: project.id }, query },
            { user: owner },
          )
        ).data;
      return { owner, projectId: project.id, iso, done, report };
    };

    it("measures the period and the one before it, in minutes", async ({
      expect,
    }) => {
      const { iso, done, report } = await seed();
      await done(10);
      await done(30);
      await done(20, 9 * day);

      const data = await report({ from: iso(6 * day), compare: true });

      expect(data.period).toMatchObject({ grain: "day", days: 7 });
      expect(data.completed).toMatchObject({ value: 2, previous: 1 });
      expect(data.cycle.value).toBeCloseTo(20);
      expect(data.cycle.previous).toBeCloseTo(20);
      expect(data.cycleP85).toBeCloseTo(30);
      expect(data.lead.value).toBeCloseTo(80);
      expect(data.completed.series).toHaveLength(7);
      expect(data.completed.series?.at(-1)?.value).toBe(2);
      expect(
        data.completed.before?.reduce((sum, it) => sum + (it.value ?? 0), 0),
      ).toBe(1);
      // A day nobody finished anything has no median, which is not a zero.
      expect(data.cycle.series?.[0]).not.toHaveProperty("value");
    });

    it("spreads the times over the buckets, with the previous period's", async ({
      expect,
    }) => {
      const { iso, done, report } = await seed();
      await done(2);
      await done(200);
      await done(200, 9 * day);

      const compared = await report({ from: iso(6 * day), compare: true });
      const alone = await report({ from: iso(6 * day) });

      const of = (key: string) => compared.spread.find((it) => it.key === key);
      expect(of("under5m")).toEqual({ key: "under5m", quests: 1, before: 0 });
      expect(of("under4h")).toEqual({ key: "under4h", quests: 1, before: 1 });
      expect(alone.spread.every((it) => it.before === undefined)).toBe(true);
    });

    it("starts lead time when the quest was ready", async ({ expect }) => {
      const { iso, done, report } = await seed();
      // Born a draft or released by its epic, both stamp `readyAt`.
      await done(10, 0, {
        createdAt: iso(5 * day),
        readyAt: iso(40 * minute),
      });

      const data = await report({ from: iso(day) });

      expect(data.lead.value).toBeCloseTo(40);
      expect(data.cycle.value).toBeCloseTo(10);
    });

    it("ranks what was completed, a release under its tag", async ({
      expect,
    }) => {
      const { iso, done, report, projectId } = await seed();
      const release = await ctx.repos.releases.create({
        projectId,
        number: 1,
        tag: "1.2.0",
        title: "Twelve",
      });
      await done(10, 0, {
        area: "api",
        tags: ["bug", "ui"],
        size: 2,
        releaseId: release.id,
      });
      await done(20, 0, { area: "api", tags: ["bug"], size: 2 });
      await done(90, 0, { area: "web", tags: [], size: 5 });

      const { by } = await report({ from: iso(day) });

      expect(by.area.map((row) => [row.key, row.quests])).toEqual([
        ["api", 2],
        ["web", 1],
      ]);
      expect(by.area[0]?.minutes).toBeCloseTo(15);
      expect(by.tag.map((row) => [row.key, row.quests])).toEqual([
        ["bug", 2],
        ["ui", 1],
      ]);
      expect(by.size[0]).toMatchObject({ key: "2", quests: 2 });
      expect(by.release).toContainEqual(
        expect.objectContaining({
          key: String(release.id),
          label: "1.2.0",
          quests: 1,
        }),
      );
      expect(by.release).toContainEqual(
        expect.objectContaining({ key: "", quests: 2 }),
      );
    });

    it("lists the open quests, the oldest first, and the slowest done", async ({
      expect,
    }) => {
      const { owner, projectId, iso, done, report } = await seed();
      await done(10);
      const slow = await done(500);
      const open = async (patch: Record<string, unknown>) => {
        const quest = await createTestQuest(ctx, owner, projectId);
        await ctx.repos.quests.updateById(quest.id, patch);
        return quest.shortId;
      };
      const recent = await open({
        acceptedAt: iso(day),
        acceptedBy: owner.id,
      });
      const old = await open({
        acceptedAt: iso(30 * day),
        acceptedBy: owner.id,
        heldAt: iso(day),
      });
      const waiting = await open({ createdAt: iso(3 * day) });
      await open({ draftAt: iso(day) });

      const data = await report({ from: iso(6 * day) });

      expect(data.open.value).toBe(3);
      expect([data.inProgress, data.toDo]).toEqual([2, 1]);
      expect(data.quests.inProgress.map((it) => it.shortId)).toEqual([
        old,
        recent,
      ]);
      expect(data.quests.inProgress[0]?.state).toBe("held");
      expect(data.quests.toDo[0]).toMatchObject({ shortId: waiting });
      expect(data.quests.toDo[0]?.minutes).toBeCloseTo(3 * 1440, 0);
      expect(data.quests.slowest[0]).toMatchObject({ shortId: slow.shortId });
      // The line ends on what is open now, a draft counted nowhere.
      expect(data.open.series?.at(-1)?.value).toBe(3);
    });

    it("narrows every part to a filter", async ({ expect }) => {
      const { iso, done, report } = await seed();
      await done(10, 0, { size: 1, area: "api" });
      await done(10, 0, { size: 3, area: "web" });

      const data = await report({ from: iso(day), size: 3 });

      expect(data.completed.value).toBe(1);
      expect(data.by.area.map((row) => row.key)).toEqual(["web"]);
    });
  });

  /**
   * The Releases tab's report (#Q5975).
   */
  describe("getReportsReleases", () => {
    const day = 86_400_000;

    const seed = async () => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const iso = (daysAgo: number) =>
        new Date(ctx.now() - daysAgo * day).toISOString();
      const release = (
        number: number,
        tag: string,
        patch: Record<string, unknown> = {},
      ) =>
        ctx.repos.releases.create({
          projectId: project.id,
          number,
          tag,
          title: tag,
          ...patch,
        });
      const quest = async (patch: Record<string, unknown>) => {
        const row = await createTestQuest(ctx, owner, project.id);
        await ctx.repos.quests.updateById(row.id, patch);
        return row;
      };
      const report = async (query: ReportsQuery = {}) =>
        (
          await ctx.reportsController.getReportsReleases.fetch(
            { params: { id: project.id }, query },
            { user: owner },
          )
        ).data;
      return { owner, projectId: project.id, iso, release, quest, report };
    };

    it("reads the open release and what the period published", async ({
      expect,
    }) => {
      const { iso, release, quest, report } = await seed();
      await release(1, "1.0.0", {
        createdAt: iso(40),
        releasedAt: iso(20),
        completed: 9,
        total: 9,
      });
      await release(2, "1.1.0", {
        createdAt: iso(10),
        releasedAt: iso(3),
        completed: 4,
        total: 4,
      });
      const next = await release(3, "1.2.0", { createdAt: iso(3) });
      await quest({ releaseId: next.id, completedAt: iso(0) });
      await quest({ releaseId: next.id });
      await quest({ releaseId: next.id, shelvedAt: iso(0) });

      const data = await report({ from: iso(13), compare: true });

      expect(data.release).toMatchObject({ name: "1.2.0", done: 1, total: 2 });
      expect(data.picked).toBeUndefined();
      expect(data.published).toMatchObject({ value: 1, previous: 1 });
      expect(data.latest).toBe("1.1.0");
      expect(data.size).toMatchObject({ value: 4, previous: 9 });
      expect(data.largest).toEqual({ name: "1.1.0", quests: 4 });
      // The chart is the last ones published, whatever the period.
      expect(data.recent.map((row) => row.name)).toEqual(["1.0.0", "1.1.0"]);
      // The open one first, then this period's, then the one before's.
      expect(data.releases.map((row) => row.name)).toEqual([
        "1.2.0",
        "1.1.0",
        "1.0.0",
      ]);
      expect(data.releases[1]?.minutes).toBeCloseTo(7 * 1440, 0);
    });

    it("turns every figure to the release picked", async ({ expect }) => {
      const { owner, projectId, iso, release, quest, report } = await seed();
      const picked = await release(1, "1.0.0", {
        createdAt: iso(40),
        releasedAt: iso(20),
        completed: 2,
        total: 2,
      });
      await release(2, "1.1.0");
      const epic = {
        projectId,
        description: "",
        status: "completed" as const,
        startedAt: iso(30),
        completedAt: iso(28),
      };
      await ctx.repos.epics.create({
        ...epic,
        number: 1,
        title: "In it",
        releaseId: picked.id,
      });
      await ctx.repos.epics.create({ ...epic, number: 2, title: "Elsewhere" });
      for (const ago of [25, 22]) {
        await quest({
          releaseId: picked.id,
          acceptedAt: iso(ago + 1),
          acceptedBy: owner.id,
          completedAt: iso(ago),
        });
      }

      const data = await report({ from: iso(6), releaseId: picked.id });

      expect(data.release?.name).toBe("1.0.0");
      expect(data.picked?.cycle.value).toBeCloseTo(1440);
      // Its own axis: from its first quest to its last, adding up.
      expect(data.picked?.done.points.map((point) => point.value)).toEqual([
        1, 1, 1, 2,
      ]);
      expect(data.epicsCompleted.value).toBe(1);
      expect(data.epicMinutes).toBeCloseTo(2 * 1440);
      expect(data.epics.map((row) => row.title)).toEqual(["In it"]);
      expect(data.releases).toHaveLength(1);
    });

    it("lists the epics in progress first, a draft one never", async ({
      expect,
    }) => {
      const { projectId, iso, quest, report } = await seed();
      const epic = (number: number, title: string, patch: object) =>
        ctx.repos.epics.create({
          projectId,
          number,
          title,
          description: "",
          status: "in_progress",
          ...patch,
        });
      await epic(1, "Done", {
        status: "completed",
        startedAt: iso(9),
        completedAt: iso(1),
      });
      const running = await epic(2, "Running", { startedAt: iso(10) });
      await epic(3, "Draft", { status: "draft" });
      await epic(4, "Long gone", {
        status: "completed",
        startedAt: iso(90),
        completedAt: iso(80),
      });
      await quest({ epicId: running.id, completedAt: iso(1) });
      await quest({ epicId: running.id });

      const { epics } = await report({ from: iso(13) });

      expect(epics.map((row) => row.title)).toEqual(["Running", "Done"]);
      expect(epics[0]).toMatchObject({ done: 1, total: 2 });
      expect(epics[0]?.minutes).toBeCloseTo(10 * 1440, 0);
    });
  });

  /**
   * The Support tab's report (#Q3006).
   */
  describe("getReportsTeam", () => {
    it("reports load and contribution per member, by name, folding an empty channel", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);

      const late = await createTestQuest(ctx, owner, project.id);
      await ctx.questController.acceptQuest.fetch(
        { params: { id: late.id } },
        { user: owner },
      );
      await ctx.repos.quests.updateById(late.id, {
        dueAt: "2000-01-01T00:00:00.000Z",
      });

      const activity = ctx.alepha.inject(ProjectAnalytics).activity;
      const day = new Date(ctx.now()).toISOString().slice(0, 10);
      const point = (over: { type: string; action: string; channel: string }) =>
        activity.record({
          project: String(project.id),
          actor: owner.id,
          count: 1,
          ...over,
        });
      await point({ type: "folio", action: "update", channel: "mcp" });
      await point({ type: "feedback", action: "accept", channel: "web" });
      await point({ type: "app", action: "deploy", channel: "" });

      const { data } = await ctx.reportsController.getReportsTeam.fetch(
        { params: { id: project.id }, query: { from: `${day}T00:00:00.000Z` } },
        { user: owner },
      );

      const member = data.members.find((row) => row.userId === owner.id)!;
      expect(member).toMatchObject({
        wip: 1,
        held: 0,
        overdue: 1,
        folioRevisions: 1,
        feedbackTriaged: 1,
        deploys: 1,
        agentWrites: 1,
      });
      // A channel nobody recorded never reads as a person at the keyboard.
      expect(data.channels.map((row) => row.channel)).toContain("unknown");
      expect(Object.keys(member)).not.toContain("rank");

      // The grid counts the same writes, whichever cell the clock lands in.
      expect(data.heatmap).toHaveLength(7);
      expect(
        data.heatmap.flat().reduce((sum, n) => sum + n, 0),
      ).toBeGreaterThan(2);
    });

    it("counts a member's assigned quests apart from their load, with the oldest wait (#Q4824)", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const started = await createTestQuest(ctx, owner, project.id);
      await ctx.questController.acceptQuest.fetch(
        { params: { id: started.id } },
        { user: owner },
      );
      const planned = await createTestQuest(ctx, owner, project.id);
      await ctx.questController.assignQuest.fetch(
        { params: { id: planned.id }, body: { userId: owner.id } },
        { user: owner },
      );
      // Assigned three days ago: the wait counts from that history row.
      const row = await ctx.repos.quests.getById(planned.id);
      await ctx.repos.quests.updateById(planned.id, {
        history: (row.history ?? []).map((entry) =>
          entry.action === "assigned"
            ? {
                ...entry,
                at: new Date(ctx.now() - 3 * 86_400_000).toISOString(),
              }
            : entry,
        ),
      });

      const { data } = await ctx.reportsController.getReportsTeam.fetch(
        { params: { id: project.id }, query: {} },
        { user: owner },
      );

      expect(data.members.find((m) => m.userId === owner.id)).toMatchObject({
        wip: 1,
        assigned: 1,
        assignedWaitDays: 3,
      });
    });

    it("reads MCP calls per tool for this project alone", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const calls = ctx.alepha.inject(ProjectAnalytics).mcpCalls;
      const call = (tool: string, outcome: string, target: string) =>
        calls.record({
          tool,
          outcome,
          actor: owner.id,
          project: target,
          count: 1,
        });
      await call("quest_get", "ok", String(project.id));
      await call("quest_get", "refused", String(project.id));
      await call("quest_get", "ok", String(project.id + 1));
      await call("quest_list", "error", "none");

      const { data } = await ctx.reportsController.getReportsTeam.fetch(
        { params: { id: project.id }, query: {} },
        { user: owner },
      );

      expect(data.mcp).toEqual([
        { tool: "quest_get", ok: 1, refused: 1, error: 0 },
      ]);
      expect(data).not.toHaveProperty("automations");
    });

    it("pins the explorer to the project, and refuses a stranger", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const stranger = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const explorer = ctx.alepha.inject(ProjectAnalyticsController);

      const { data } = await explorer.listProjectDatasets.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      );

      expect(data.map((row) => row.name).toSorted()).toEqual([
        "mcp_calls",
        "project_activity",
      ]);
      for (const dataset of data) {
        expect(Object.keys(dataset.dimensions.properties ?? {})).not.toContain(
          "project",
        );
      }
      await expect(
        explorer.listProjectDatasets.fetch(
          { params: { projectId: project.id } },
          { user: stranger },
        ),
      ).rejects.toThrow();
    });
  });

  /**
   * The Feedback tab's report (#Q5976).
   */
  describe("getReportsFeedback", () => {
    const hour = 3_600_000;

    const seed = async () => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const iso = (hoursAgo: number) =>
        new Date(ctx.now() - hoursAgo * hour).toISOString();
      let shortId = 0;
      const send = async (patch: object = {}, ago = 0) => {
        const row = await ctx.repos.feedback.create({
          projectId: project.id,
          shortId: ++shortId,
          title: `r${shortId}`,
          description: "d",
          status: "pending",
          ...patch,
        });
        await ctx.repos.feedback.updateById(row.id, { createdAt: iso(ago) });
        return row;
      };
      const quest = async (feedbackId: number, patch: object = {}) => {
        const row = await createTestQuest(ctx, owner, project.id);
        await ctx.repos.quests.updateById(row.id, { feedbackId, ...patch });
        return row;
      };
      const report = async (query: ReportsQuery = {}) =>
        (
          await ctx.reportsController.getReportsFeedback.fetch(
            { params: { id: project.id }, query },
            { user: owner },
          )
        ).data;
      return { iso, send, quest, report };
    };

    const from = (hostPath: string) => ({
      source: {
        hostUrl: `https://app.example${hostPath}`,
        hostPath,
        userAgent: "",
      },
    });

    it("measures the answer and the wait, period against period", async ({
      expect,
    }) => {
      const { iso, send, quest, report } = await seed();
      const shipped = await send({ status: "accepted", triagedAt: iso(6) }, 10);
      await quest(shipped.id, { completedAt: iso(2) });
      await send({ status: "rejected", triagedAt: iso(4) }, 6);
      await send({}, 1);
      await send({ status: "rejected", triagedAt: iso(8 * 24) }, 8 * 24 + 1);

      const data = await report({ from: iso(6 * 24), compare: true });

      expect(data.received).toMatchObject({ value: 3, previous: 1 });
      expect(data.answered.value).toBeCloseTo(180);
      expect(data.answered.previous).toBeCloseTo(60);
      expect(data.waiting).toBe(1);
      expect(data.shipping.value).toBeCloseTo(480);
      expect(data.steps).toEqual({
        received: 3,
        accepted: 1,
        withQuest: 1,
        shipped: 1,
      });
      expect(
        data.shipped.reduce((sum, point) => sum + (point.value ?? 0), 0),
      ).toBe(1);
    });

    it("ships a feedback once every quest it became is done", async ({
      expect,
    }) => {
      const { iso, send, quest, report } = await seed();
      const row = await send({ status: "accepted" }, 5);
      await quest(row.id, { completedAt: iso(1) });
      const second = await quest(row.id);

      expect((await report()).steps).toMatchObject({
        withQuest: 1,
        shipped: 0,
      });

      await ctx.repos.quests.updateById(second.id, { completedAt: iso(0) });

      expect((await report()).steps.shipped).toBe(1);
    });

    it("ranks pages and areas, and narrows to one", async ({ expect }) => {
      const { send, quest, report } = await seed();
      const first = await send({
        status: "accepted",
        ...from("/orders/12/edit"),
      });
      await send(from("/orders/77"));
      await send(from("/"));
      await send();
      await quest(first.id, { area: "api" });

      const { by, pages } = await report();
      const one = await report({ page: "orders/:id" });
      const api = await report({ area: "api" });

      expect(by.page.map((row) => [row.key, row.received])).toEqual([
        ["orders/:id", 2],
        ["/", 1],
        ["", 1],
      ]);
      expect(by.area).toContainEqual(
        expect.objectContaining({ key: "api", received: 1 }),
      );
      expect(pages).toEqual(["orders/:id", "/"]);
      expect(one.received.value).toBe(2);
      // The filter's options stay whole while it narrows.
      expect(one.pages).toEqual(["orders/:id", "/"]);
      expect(api.received.value).toBe(1);
    });

    it("lists what still waits, the oldest first", async ({ expect }) => {
      const { iso, send, quest, report } = await seed();
      const filed = await send({ status: "accepted" }, 100 * 24);
      await quest(filed.id);
      await send({}, 1);
      await send({ status: "accepted" }, 3);
      await send({ status: "rejected" }, 9);
      const done = await send({ status: "accepted" }, 9);
      await quest(done.id, { completedAt: iso(0) });

      const { open } = await report({ from: iso(24) });

      // The first came long before the period: it still waits.
      expect(open.map((row) => [row.shortId, row.state])).toEqual([
        [1, "accepted"],
        [3, "noQuest"],
        [2, "waiting"],
      ]);
    });
  });

  /**
   * The query every report takes (#Q2995).
   */
  describe("a period, filters and thresholds", () => {
    const day = 24 * 3_600_000;

    const seed = async () => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);
      const now = ctx.now();
      const iso = (ago: number) => new Date(now - ago * day).toISOString();
      const done = async (
        title: string,
        ago: number,
        hours: number,
        overrides: Parameters<typeof createTestQuest>[3] = {},
      ) => {
        const quest = await createTestQuest(ctx, owner, project.id, {
          title,
          ...overrides,
        });
        await ctx.questController.acceptQuest.fetch(
          { params: { id: quest.id } },
          { user: owner },
        );
        await ctx.questController.completeQuest.fetch(
          { params: { id: quest.id }, body: {} },
          { user: owner },
        );
        await ctx.repos.quests.updateById(quest.id, {
          acceptedAt: new Date(
            now - ago * day - hours * 3_600_000,
          ).toISOString(),
          completedAt: iso(ago),
        });
        return quest;
      };
      await done("recent", 2, 10, { area: "api", tags: ["bug"] });
      await done("recent too", 3, 20, { area: "ui", priority: "high" });
      await done("before", 12, 100, { area: "api" });
      await done("long ago", 200, 500, { area: "api" });
      return { owner, projectId: project.id, iso };
    };

    it("narrows every period figure to the period", async ({ expect }) => {
      const { owner, projectId, iso } = await seed();

      const res = await overviewOf(
        { params: { id: projectId }, query: { from: iso(7), to: iso(0) } },
        { user: owner },
      );

      expect(res.data.period.completed).toBe(2);
      expect(res.data.period.medianCycleTimeHours).toBeCloseTo(15);
      // A snapshot, not a period figure.
      expect(res.data.kpis.completedQuests).toBe(4);
      expect(res.data.previous).toBeUndefined();
    });

    it("compare returns the period of the same length before it", async ({
      expect,
    }) => {
      const { owner, projectId, iso } = await seed();

      const res = await overviewOf(
        {
          params: { id: projectId },
          query: { from: iso(7), to: iso(0), compare: true },
        },
        { user: owner },
      );

      expect(res.data.previous?.completed).toBe(1);

      const wider = await overviewOf(
        {
          params: { id: projectId },
          query: { from: iso(10), to: iso(0), compare: true },
        },
        { user: owner },
      );
      expect(wider.data.previous?.completed).toBe(1);
      expect(wider.data.previous?.medianCycleTimeHours).toBeCloseTo(100);

      const quests = await questsOf(
        {
          params: { id: projectId },
          query: { from: iso(10), to: iso(0), compare: true },
        },
        { user: owner },
      );
      expect(quests.data.previous?.completed).toBe(1);
    });

    it("has nothing to compare with when the period has no start", async ({
      expect,
    }) => {
      const { owner, projectId } = await seed();

      const res = await overviewOf(
        { params: { id: projectId }, query: { compare: true } },
        { user: owner },
      );

      expect(res.data.previous).toBeUndefined();
    });

    it("applies the Work filters, a tag included", async ({ expect }) => {
      const { owner, projectId } = await seed();
      const fetch = async (query: Record<string, unknown>) =>
        (
          await overviewOf(
            { params: { id: projectId }, query },
            { user: owner },
          )
        ).data.kpis.completedQuests;

      expect(await fetch({ area: "api" })).toBe(3);
      expect(await fetch({ tag: "bug" })).toBe(1);
      expect(await fetch({ priority: "high" })).toBe(1);
      expect(await fetch({ memberId: owner.id })).toBe(4);
      expect(await fetch({ memberId: crypto.randomUUID() })).toBe(0);
    });

    it("keeps the filters beside the draft scope", async ({ expect }) => {
      const { owner, projectId } = await seed();
      const parked = await createTestQuest(ctx, owner, projectId);
      const draft = await ctx.repos.epics.create({
        projectId,
        number: 1,
        title: "Draft",
        description: "",
        status: "draft",
      });
      await ctx.repos.quests.updateById(parked.id, {
        epicId: draft.id,
        acceptedBy: owner.id,
      });
      await ctx.alepha.inject(QuestDraftService).draftEpic(draft.id);

      const res = await overviewOf(
        { params: { id: projectId }, query: { memberId: owner.id } },
        { user: owner },
      );

      expect(res.data.kpis.totalQuests).toBe(4);
    });

    it("draws the burn-up at the grain asked for", async ({ expect }) => {
      const { owner, projectId, iso } = await seed();

      const res = await overviewOf(
        {
          params: { id: projectId },
          query: { from: iso(70), to: iso(0), grain: "week" },
        },
        { user: owner },
      );

      expect(res.data.burnup.length).toBeLessThanOrEqual(12);
      expect(res.data.burnup.at(-1)?.completed).toBe(4);
    });

    it("reads thresholds from the query", async ({ expect }) => {
      const { owner, projectId, iso } = await seed();
      const open = await createTestQuest(ctx, owner, projectId);
      await ctx.repos.quests.updateById(open.id, {
        acceptedAt: iso(5),
        acceptedBy: owner.id,
      });

      const stale = async (staleDays?: number) =>
        (
          await overviewOf(
            {
              params: { id: projectId },
              query: staleDays ? { staleDays } : {},
            },
            { user: owner },
          )
        ).data.attention.staleQuests;

      expect(await stale()).toBe(0);
      expect(await stale(3)).toBe(1);

      const report = await questsOf(
        { params: { id: projectId }, query: { top: 1, agingLimit: 1 } },
        { user: owner },
      );
      expect(report.data.byArea).toHaveLength(1);
      expect(report.data.aging).toHaveLength(1);
    });
  });

  /**
   * The parity of `questScope`'s `draftAt IS NULL` with the backlog gate it
   * replaced (#Q4374): the gate's own fixtures, read through the draft
   * status, give the gate's own counts. A quest is filed into the draft epic
   * by a raw write and stamped by `QuestDraftService.draftEpic`, the
   * statement marking an epic draft runs.
   */
  describe("drafts, as the backlog gate counted them", () => {
    const setupEpicProject = async () => {
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);

      const unfiled = await createTestQuest(ctx, owner, project.id, {
        title: "Unfiled Quest",
      });
      const parked = await createTestQuest(ctx, owner, project.id, {
        title: "Parked Quest",
      });
      const released = await createTestQuest(ctx, owner, project.id, {
        title: "Released Quest",
      });

      const draftEpic = await ctx.repos.epics.create({
        projectId: project.id,
        number: 1,
        title: "Draft Epic",
        description: "",
        status: "draft",
      });
      const activeEpic = await ctx.repos.epics.create({
        projectId: project.id,
        number: 2,
        title: "Ready Epic",
        description: "",
        status: "ready",
      });

      await ctx.repos.quests.updateById(parked.id, { epicId: draftEpic.id });
      await ctx.repos.quests.updateById(released.id, { epicId: activeEpic.id });
      await ctx.alepha.inject(QuestDraftService).draftEpic(draftEpic.id);

      return { projectId: project.id, owner, unfiled, released };
    };

    it("excludes draft-epic quests from the KPI totals without hiding unfiled ones", async ({
      expect,
    }) => {
      const c = await setupEpicProject();

      const res = await overviewOf(
        { params: { id: c.projectId } },
        { user: c.owner },
      );

      // Three quests exist; exactly one sits in a draft epic, and it is the
      // one draft. The unfiled one was the gate's trap (`epic_id NOT IN (1)`
      // is SQL NULL for it): a column of the quest's own row has none.
      expect(res.data.kpis.totalQuests).toBe(2);
    });

    it("still counts a completed quest whose epic was parked back to draft", async ({
      expect,
    }) => {
      // Completed work is history. Nothing stops an owner flipping a `done`
      // epic back to `draft`, and if that made finished quests drafts the
      // flip would retroactively erase them from member credit and from the
      // burn-up — rewriting the record of work that actually happened.
      //
      // The shelved-quest exemption `questScope` relies on does NOT carry
      // over here: only a `todo` quest can be shelved, so a shelved quest is
      // never a completed one, whereas a completed quest can sit in a
      // draft epic quite happily.
      const owner = await createTestUser(ctx);
      const project = await createTestProject(ctx, owner);

      const done = await createTestQuest(ctx, owner, project.id, {
        title: "Finished Quest",
      });
      await ctx.questController.acceptQuest.fetch(
        { params: { id: done.id } },
        { user: owner },
      );
      await ctx.questController.completeQuest.fetch(
        { params: { id: done.id }, body: {} },
        { user: owner },
      );

      const parkedEpic = await ctx.repos.epics.create({
        projectId: project.id,
        number: 1,
        title: "Redrafted Epic",
        description: "",
        status: "draft",
      });
      await ctx.repos.quests.updateById(done.id, { epicId: parkedEpic.id });
      // What marking the epic draft writes: nothing, on a completed quest.
      expect(
        await ctx.alepha.inject(QuestDraftService).draftEpic(parkedEpic.id),
      ).toEqual([]);

      const overview = await overviewOf(
        { params: { id: project.id } },
        { user: owner },
      );

      expect(overview.data.kpis.completedQuests).toBe(1);
      // The burn-up is cumulative, so the last point carries the total.
      const last = overview.data.burnup[overview.data.burnup.length - 1];
      expect(last?.completed).toBe(1);
    });

    it("keeps the funnel consistent with the KPI totals", async ({
      expect,
    }) => {
      const c = await setupEpicProject();

      const res = await questsOf(
        { params: { id: c.projectId } },
        { user: c.owner },
      );

      // Same two quests, both `todo`: the draft is out of every bucket.
      expect(res.data.funnel.todo).toBe(2);
      expect(res.data.funnel.inProgress).toBe(0);
      expect(res.data.funnel.completed).toBe(0);
    });
  });
});
