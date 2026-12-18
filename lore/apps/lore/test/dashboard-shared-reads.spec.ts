import {
  MachineCommandTransport,
  ProjectCapabilityController,
  ProjectController,
  ProjectDashboardController,
} from "@lore/core/api";
import {
  accountProjects,
  accounts,
  type DashboardScope,
  hostJobs,
  landingBatches,
  landingBatchSources,
  projectRepositories,
  pullRequests,
  type ReportsQuery,
} from "@lore/core/schemas";
import {
  createPresetRanks,
  createTestMember,
  ReadCounter,
} from "@lore/core/testing";
import {
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
import {
  PersonaController,
  RequirementController,
  RunController,
  UseCaseController,
} from "@lore/plan-requirements/api";
import {
  EpicController,
  ProjectReportsService,
  ReleaseController,
} from "@lore/plan/api";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import {
  AlephaSecurity,
  JwtProvider,
  SecurityProvider,
  type UserAccountToken,
} from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

/**
 * The reports a board reads, counted per call: the measure #Q3490 is judged
 * on is how many times one board reads a series, not what it adds up to.
 */
class CountingReports extends ProjectReportsService {
  public readonly calls = new Map<string, number>();

  protected count(name: string): void {
    this.calls.set(name, (this.calls.get(name) ?? 0) + 1);
  }

  override async completedByDay(projectId: number, query: ReportsQuery) {
    this.count("completedByDay");
    return super.completedByDay(projectId, query);
  }

  override async createdByDay(projectId: number, query: ReportsQuery) {
    this.count("createdByDay");
    return super.createdByDay(projectId, query);
  }

  override async overview(projectId: number, query: ReportsQuery) {
    this.count("overview");
    return super.overview(projectId, query);
  }

  override async questsReport(projectId: number, query: ReportsQuery) {
    this.count("questsReport");
    return super.questsReport(projectId, query);
  }

  protected override async questsByArea(
    ...args: Parameters<ProjectReportsService["questsByArea"]>
  ) {
    this.count("questsByArea");
    return super.questsByArea(...args);
  }

  protected override async questsByPriority(
    ...args: Parameters<ProjectReportsService["questsByPriority"]>
  ) {
    this.count("questsByPriority");
    return super.questsByPriority(...args);
  }

  protected override async questsByTag(
    ...args: Parameters<ProjectReportsService["questsByTag"]>
  ) {
    this.count("questsByTag");
    return super.questsByTag(...args);
  }
}

const token = (id: string): UserAccountToken => ({ id, roles: ["user"] });

/**
 * One board resolution reads each report once (#Q3490): the flow tiles share
 * `completedByDay`, and Cycle time reads its median rather than a whole page.
 */
describe("dashboard shared reads", () => {
  let alepha: Alepha;
  let repos: TestEntityRepositories;
  let board: ProjectDashboardController;
  let reports: CountingReports;
  let dateTime: DateTimeProvider;
  let owner: UserAccountToken;
  let projectId: number;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with({ provide: ProjectReportsService, use: CountingReports });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    alepha.with(ReadCounter);
    alepha.inject(RuntimeViolationRecorder);
    repos = alepha.inject(TestEntityRepositories);
    await alepha.start();
    board = alepha.inject(ProjectDashboardController);
    reports = alepha.inject(ProjectReportsService) as CountingReports;
    dateTime = alepha.inject(DateTimeProvider);

    owner = token(crypto.randomUUID());
    await repos.users.create({ id: owner.id });
    const created = await alepha
      .inject(ProjectController)
      .createProject.fetch(
        { body: { title: `Shared ${crypto.randomUUID().slice(0, 8)}` } },
        { user: owner },
      );
    projectId = created.data.id;
    await createPresetRanks(alepha, projectId);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const complete = async (
    days: number,
    priority: "low" | "medium" | "high" = "medium",
  ) => {
    const project = await repos.projects.getOne({
      where: { id: { eq: projectId } },
    });
    const completedAt = dateTime.now().subtract(days, "day").toISOString();
    const acceptedAt = dateTime
      .now()
      .subtract(days + 1, "day")
      .toISOString();
    await createTestQuest(alepha, project, {
      acceptedAt,
      completedAt,
      priority,
    });
  };

  const add = async (metric: string, filters: Record<string, unknown> = {}) => {
    const scope: DashboardScope = { kind: "projects", projectIds: [projectId] };
    await board.addProjectDashboardCard.fetch(
      { params: { projectId }, body: { metric, scope, filters } },
      { user: owner },
    );
  };

  const load = async () => {
    reports.calls.clear();
    return (
      await board.getProjectDashboard.fetch(
        { params: { projectId } },
        { user: owner },
      )
    ).data;
  };

  describe("the flow tiles", () => {
    it("read completedByDay once between four tiles", async ({ expect }) => {
      await complete(1);
      await complete(3);
      for (const metric of [
        "burnup",
        "completedThisWeek",
        "completedPerWeek",
        "boardColumns",
      ]) {
        await add(metric);
      }

      const loaded = await load();

      expect(loaded.values.every((value) => value.ok)).toBe(true);
      expect(reports.calls.get("completedByDay")).toBe(1);
      expect(reports.calls.get("createdByDay")).toBe(1);
    });

    it("read again on the next load, never across requests", async ({
      expect,
    }) => {
      await add("completedThisWeek");
      await add("burnup");

      const before = await load();
      await complete(1);
      const after = await load();

      const thisWeek = (data: typeof before) =>
        data.values.find(
          (value) =>
            value.cardId ===
            data.cards.find((card) => card.metric === "completedThisWeek")!.id,
        )!.value;
      expect(thisWeek(before)).toBe(0);
      expect(thisWeek(after)).toBe(1);
      expect(reports.calls.get("completedByDay")).toBe(1);
    });
  });

  describe("needs you", () => {
    it("reads neither the Overview nor the Quests page, and agrees with both", async ({
      expect,
    }) => {
      const project = await repos.projects.getOne({
        where: { id: { eq: projectId } },
      });
      const longAgo = dateTime.now().subtract(30, "day").toISOString();
      // Two stale quests (accepted a month ago, still open) and one not started.
      await createTestQuest(alepha, project, { acceptedAt: longAgo });
      await createTestQuest(alepha, project, { acceptedAt: longAgo });
      await createTestQuest(alepha, project, { priority: "high" });
      await add("needsYou");

      const loaded = await load();

      expect(reports.calls.get("overview")).toBeUndefined();
      expect(reports.calls.get("questsReport")).toBeUndefined();

      const overview = await reports.overview(projectId, {});
      const page = await reports.questsReport(projectId, {});
      const figures = await reports.questAttention(projectId, {});
      expect(figures.attention).toEqual(overview.attention);
      expect(figures.aging).toEqual(page.aging);
      expect(overview.attention.staleQuests).toBe(2);
      expect(loaded.values[0]!.value).toBe(
        overview.attention.staleQuests +
          Math.min(1, overview.attention.notStartedQuests),
      );
    });
  });

  describe("cycle time", () => {
    it("reads neither the Overview nor the Quests page", async ({ expect }) => {
      await complete(1);
      await add("cycleTime");
      await add("cycleTime", { priority: "high" });

      await load();

      expect(reports.calls.get("overview")).toBeUndefined();
      expect(reports.calls.get("questsReport")).toBeUndefined();
    });

    it("agrees with the Quests page for one priority", async ({ expect }) => {
      await complete(1, "high");
      await complete(4, "high");
      await complete(2, "low");
      await add("cycleTime", { priority: "high" });

      const loaded = await load();
      const page = await reports.questsReport(projectId, {});

      const expected = page.cycleTimeByPriority.find(
        (row) => row.priority === "high",
      )!.medianHours;
      expect(loaded.values[0]!.value).toBe(Math.round(expected));
      expect(expected).toBeGreaterThan(0);
    });

    it("answers zero for a priority with no completed quest", async ({
      expect,
    }) => {
      await complete(1, "low");
      await add("cycleTime", { priority: "high" });

      const loaded = await load();

      expect(loaded.values[0]!.value).toBe(0);
      expect(loaded.values[0]!.empty).toBe("noData");
    });
  });

  describe("the reader's rank", () => {
    it("is read once for a computed board, however many waves it resolves in (#Q5337)", async ({
      expect,
    }) => {
      await complete(1);
      await complete(3);
      const counter = alepha.inject(ReadCounter);
      counter.reset();
      const violations = alepha.inject(RuntimeViolationRecorder);
      violations.clear();

      const loaded = await alepha
        .inject(RuntimeRulesProvider)
        .runUnit(
          { kind: "request", route: "/api/projects/:projectId/dashboard" },
          load,
        );

      expect(loaded.computed).toBe(true);
      // The gate on the route reads it once, the board once more: never
      // once per wave of the board.
      expect(counter.of("organization_members")).toBeLessThanOrEqual(2);
      violations.expectNone();
    });
  });

  describe("quest breakdown (#Q5395)", () => {
    it("reads only the requested dimension, shares per (projectId, by) via DashboardReadShare, and never calls questsReport", async ({
      expect,
    }) => {
      const project = await repos.projects.getOne({
        where: { id: { eq: projectId } },
      });
      const acceptedAt = dateTime.now().subtract(2, "day").toISOString();
      const completedAt = dateTime.now().subtract(1, "day").toISOString();
      await createTestQuest(alepha, project, {
        area: "lore/plan",
        priority: "high",
        tags: ["perf", "bug"],
        acceptedAt,
        completedAt,
      });
      await createTestQuest(alepha, project, {
        area: "lore/core",
        priority: "medium",
        tags: ["perf"],
      });

      await add("questBreakdown", { by: "area" });
      await add("questBreakdown", { by: "priority" });
      await add("questBreakdown", { by: "tag" });
      await add("questBreakdown", { by: "tag" });

      const counter = alepha.inject(ReadCounter);
      counter.reset();
      const loaded = await load();

      expect(reports.calls.get("questsReport")).toBeUndefined();
      // Both `by: "tag"` tiles share one underlying read via DashboardReadShare.
      expect(reports.calls.get("questsByArea")).toBe(1);
      expect(reports.calls.get("questsByPriority")).toBe(1);
      expect(reports.calls.get("questsByTag")).toBe(1);
      expect(counter.of("quests")).toBe(2);

      const report = await reports.questsReport(projectId, {});
      const valueOf = (by: string) => {
        const card = loaded.cards.find(
          (it) =>
            it.metric === "questBreakdown" &&
            (it.filters as { by?: string }).by === by,
        )!;
        return loaded.values.find((it) => it.cardId === card.id)!;
      };
      expect(valueOf("area").segments).toEqual(
        report.byArea.map((row) => ({
          label: row.area,
          value: row.completed + row.remaining,
        })),
      );
      expect(valueOf("priority").segments).toEqual(
        report.byPriority.map((row) => ({
          label: row.priority,
          value: row.completed + row.remaining,
        })),
      );
      expect(valueOf("tag").segments).toEqual(
        report.byTag.map((row) => ({
          label: row.tag,
          value: row.completed + row.remaining,
        })),
      );
    });

    it("resolves QuestBreakdownMetric (area, priority, tag) and questsReport with >1000 quests and zero runtime violations", async ({
      expect,
    }) => {
      const totalCompleted = 1050;
      const totalOpen = 10;
      const baseMs = dateTime.now().subtract(20, "day").valueOf();
      const batch: Array<
        Parameters<typeof repos.quests.createMany>[0][number]
      > = [];
      const priorities = ["high", "medium", "low"] as const;
      const areas = ["lore/plan", "lore/core", "alepha/orm"] as const;

      for (let i = 0; i < totalCompleted; i++) {
        const acceptedAt = new Date(baseMs + i * 60_000).toISOString();
        const completedAt = new Date(
          baseMs + i * 60_000 + 3_600_000,
        ).toISOString();
        batch.push({
          shortId: i + 1,
          projectId,
          createdBy: owner.id,
          title: `Completed ${i + 1}`,
          description: "",
          area: areas[i % areas.length]!,
          priority: priorities[i % priorities.length]!,
          tags: i % 2 === 0 ? ["perf", "bug"] : ["feat"],
          acceptedAt,
          completedAt,
          acceptedBy: owner.id,
          completedBy: owner.id,
          history: [],
        });
      }
      for (let i = 0; i < totalOpen; i++) {
        batch.push({
          shortId: totalCompleted + i + 1,
          projectId,
          createdBy: owner.id,
          title: `Open ${i + 1}`,
          description: "",
          area: "lore/plan",
          priority: "high",
          tags: ["perf"],
          history: [],
        });
      }
      for (let i = 0; i < batch.length; i += 200) {
        await repos.quests.createMany(batch.slice(i, i + 200));
      }

      await add("questBreakdown", { by: "area" });
      await add("questBreakdown", { by: "priority" });
      await add("questBreakdown", { by: "tag" });

      const rules = alepha.inject(RuntimeRulesProvider);
      rules.options.coldStart = false;
      const violations = alepha.inject(RuntimeViolationRecorder);
      violations.clear();

      const loaded = await rules.runUnit(
        { kind: "request", route: "/api/projects/:projectId/dashboard/values" },
        load,
      );
      violations.expectNone();

      const report = await rules.runUnit(
        { kind: "request", route: "/api/projects/:projectId/reports/quests" },
        () => reports.questsReport(projectId, {}),
      );
      violations.expectNone();

      expect(report.funnel.completed).toBe(totalCompleted);
      expect(report.funnel.todo).toBe(totalOpen);
      expect(report.byTag).toEqual([
        { tag: "perf", completed: 525, remaining: 10 },
        { tag: "bug", completed: 525, remaining: 0 },
        { tag: "feat", completed: 525, remaining: 0 },
      ]);
      expect(report.cycleTimeByPriority).toHaveLength(3);
      for (const row of report.cycleTimeByPriority) {
        expect(row.medianHours).toBe(1);
        expect(row.p85Hours).toBe(1);
      }
      for (const value of loaded.values) {
        expect(value.ok).toBe(true);
      }
      const tagCard = loaded.cards.find(
        (it) =>
          it.metric === "questBreakdown" &&
          (it.filters as { by?: string }).by === "tag",
      )!;
      expect(
        loaded.values.find((it) => it.cardId === tagCard.id)?.segments,
      ).toEqual([
        { label: "perf", value: 535 },
        { label: "bug", value: 525 },
        { label: "feat", value: 525 },
      ]);
    });
  });

  describe("release outlook, requirements, persona health, burn-up and attention (#Q5354)", () => {
    it("loads a full board over the SSE stream with no runtime violations and under db.too-many-queries", async ({
      expect,
    }) => {
      class BatchProbe {
        batches = $repository(landingBatches);
        sources = $repository(landingBatchSources);
        prs = $repository(pullRequests);
      }

      const fullAlepha = Alepha.create({
        env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
      });
      fullAlepha.with({ provide: ProjectReportsService, use: CountingReports });
      fullAlepha.with(AlephaOrm);
      fullAlepha.with(AlephaServer);
      fullAlepha.with(AlephaSecurity);
      fullAlepha.with(AlephaEmail);
      fullAlepha.with(AlephaApiUsers);
      bootLore(fullAlepha);
      const probe = fullAlepha.inject(BatchProbe);
      const violations = fullAlepha.inject(RuntimeViolationRecorder);
      const fullRepos = fullAlepha.inject(TestEntityRepositories);
      await fullAlepha.start();

      try {
        const dt = fullAlepha.inject(DateTimeProvider);
        const user = token(crypto.randomUUID());
        await fullRepos.users.create({ id: user.id });
        const created = await fullAlepha
          .inject(ProjectController)
          .createProject.fetch(
            { body: { title: `Full ${crypto.randomUUID().slice(0, 8)}` } },
            { user },
          );
        const pid = created.data.id;
        await createPresetRanks(fullAlepha, pid);
        const caps = fullAlepha.inject(ProjectCapabilityController);
        await caps.setCapability.fetch(
          {
            params: { projectId: pid, key: "plan" },
            body: {
              enabled: true,
              options: { epics: true, releases: true, requirements: true },
            },
          },
          { user },
        );
        await caps.setCapability.fetch(
          {
            params: { projectId: pid, key: "prompts" },
            body: { enabled: true },
          },
          { user },
        );

        const releaseApi = fullAlepha.inject(ReleaseController);
        const epicApi = fullAlepha.inject(EpicController);
        const personaApi = fullAlepha.inject(PersonaController);
        const useCaseApi = fullAlepha.inject(UseCaseController);
        const reqApi = fullAlepha.inject(RequirementController);
        const runApi = fullAlepha.inject(RunController);
        const dashApi = fullAlepha.inject(ProjectDashboardController);

        const rel = (
          await releaseApi.createRelease.fetch(
            { params: { projectId: pid }, body: { tag: "1.0.0" } },
            { user },
          )
        ).data;
        const epic = (
          await epicApi.createEpic.fetch(
            {
              params: { projectId: pid },
              body: { title: "Checkout" },
            },
            { user },
          )
        ).data;
        await epicApi.updateEpic.fetch(
          {
            params: { id: epic.id },
            body: { releaseId: rel.id },
          },
          { user },
        );
        const project = await fullRepos.projects.getOne({
          where: { id: { eq: pid } },
        });
        await createTestQuest(fullAlepha, project, {
          epicId: epic.id,
          acceptedAt: dt.now().subtract(2, "day").toISOString(),
          completedAt: dt.now().subtract(1, "day").toISOString(),
        });
        await createTestQuest(fullAlepha, project, {
          epicId: epic.id,
        });

        // 12 personas with use cases, runs, requirements, and one persona whose
        // covering epic completed a quest after its last run (scopeChanged).
        for (let i = 0; i < 12; i++) {
          const p = (
            await personaApi.createPersona.fetch(
              {
                params: { projectId: pid },
                body: { name: `Persona ${i + 1}` },
              },
              { user },
            )
          ).data;
          const uc = (
            await useCaseApi.createUseCase.fetch(
              {
                params: { projectId: pid },
                body: {
                  title: `Use case ${i + 1}`,
                  actors: [{ personaId: p.id }],
                  criteria: [{ text: `Criterion ${i + 1}` }],
                } as never,
              },
              { user },
            )
          ).data;
          if (i === 0) {
            await useCaseApi.linkUseCaseEpic.fetch(
              {
                params: { id: uc.id },
                body: { epicNumber: epic.number, linked: true },
              },
              { user },
            );
          }
          const req = (
            await reqApi.createRequirement.fetch(
              {
                params: { projectId: pid },
                body: {
                  statement: `Requirement ${i + 1}`,
                  priority: i % 2 === 0 ? "must" : "should",
                  targetReleaseId: rel.id,
                },
              },
              { user },
            )
          ).data;
          await reqApi.linkCriterion.fetch(
            {
              params: { projectId: pid },
              body: {
                useCaseNumber: uc.number,
                criterionKey: "C1",
                requirementNumber: req.number,
              },
            },
            { user },
          );
          await runApi.recordUseCaseRun.fetch(
            {
              params: { projectId: pid },
              body: {
                useCaseNumber: uc.number,
                by: "agent",
                env: "local",
                results: [{ key: "C1", result: "passed" }],
              },
            },
            { user },
          );
        }

        // Complete one more quest on the covering epic AFTER Persona 1's run.
        await dt.travel(5, "minute");
        await createTestQuest(fullAlepha, project, {
          epicId: epic.id,
          acceptedAt: dt.now().subtract(1, "minute").toISOString(),
          completedAt: dt.now().toISOString(),
        });

        // 10 recent landing batches with sources (Error 2913).
        const prRow = await probe.prs.create({
          id: crypto.randomUUID(),
          projectId: pid,
          repositoryId: 101,
          repository: "acme/web",
          externalId: 1,
          number: 1,
          title: "PR 1",
          url: "https://github.com/acme/web/pull/1",
          headRef: "lore/q1",
          headSha: "a".repeat(40),
          baseRef: "main",
          state: "merged",
          checks: "passing",
          review: "none",
        });
        for (let i = 0; i < 10; i++) {
          const batchId = crypto.randomUUID();
          await probe.batches.create({
            id: batchId,
            projectId: pid,
            status: "merged",
            runs: 1,
            createdAt: dt
              .now()
              .subtract(10 - i, "hour")
              .toISOString(),
          });
          await probe.sources.create({
            id: crypto.randomUUID(),
            projectId: pid,
            batchId,
            pullRequestId: prRow.id,
            headSha: prRow.headSha,
            outcome: "landed",
            questIds: [],
            epicIds: [],
          });
        }

        const addCard = (
          metric: string,
          scope: DashboardScope = { kind: "projects", projectIds: [pid] },
        ) =>
          dashApi.addProjectDashboardCard.fetch(
            {
              params: { projectId: pid },
              body: { metric, scope, filters: {} },
            },
            { user },
          );

        const rules = fullAlepha.inject(RuntimeRulesProvider);
        rules.options.coldStart = false;
        const counting = fullAlepha.inject(
          ProjectReportsService,
        ) as CountingReports;
        const jwt = fullAlepha.inject(JwtProvider);
        const realm = fullAlepha.inject(SecurityProvider).getRealms()[0]?.name;
        const signed = await jwt.create(
          { sub: user.id, roles: user.roles, aud: realm },
          realm,
          { header: { typ: jwt.accessTokenTyp } },
        );

        // First stream the computed multi-wave board (before adding stored cards)
        // to verify cross-wave DashboardReadShare reuse.
        counting.calls.clear();
        violations.clear();
        const computedResponse =
          await dashApi.streamProjectDashboardValues.fetch({
            params: { projectId: pid },
            headers: { authorization: `Bearer ${signed}` },
          } as never);
        expect(computedResponse.status).toBe(200);
        const computedSlots = [];
        for await (const event of computedResponse) {
          if (event.slots) computedSlots.push(...event.slots);
        }
        violations.expectNone();
        expect(computedSlots.length).toBeGreaterThan(0);
        expect(counting.calls.get("createdByDay") ?? 0).toBeLessThanOrEqual(1);
        expect(counting.calls.get("completedByDay") ?? 0).toBeLessThanOrEqual(
          1,
        );

        for (const metric of [
          "releaseOutlook",
          "releasesToPublish",
          "requirementCoverage",
          "requirementsToCover",
          "useCaseHealth",
          "personaHealth",
          "burnup",
          "completedPerWeek",
          "needsYou",
        ]) {
          await addCard(metric);
        }
        await addCard("releaseReadiness", {
          kind: "release",
          releaseId: rel.id,
        });

        counting.calls.clear();
        violations.clear();

        // Measure total DB statements across the SSE stream via server:response:end.
        let streamDbQueries = 0;
        const unhook = fullAlepha.events.on("server:response:end", (event) => {
          if (
            event.route.path === "/api/projects/:projectId/dashboard/values"
          ) {
            streamDbQueries = event.metrics.db?.count ?? 0;
          }
        });
        try {
          const response = await dashApi.streamProjectDashboardValues.fetch({
            params: { projectId: pid },
            headers: { authorization: `Bearer ${signed}` },
          } as never);
          expect(response.status).toBe(200);
          const values = [];
          for await (const event of response) {
            if (event.values) values.push(...event.values);
          }

          violations.expectNone();
          expect(streamDbQueries).toBeGreaterThan(0);
          expect(streamDbQueries).toBeLessThanOrEqual(60);
          expect(counting.calls.get("createdByDay")).toBe(1);
          expect(counting.calls.get("completedByDay")).toBe(1);
          expect(values.every((v) => v.ok)).toBe(true);

          const layout = (
            await dashApi.getProjectDashboard.fetch(
              { params: { projectId: pid }, query: { values: "false" } },
              { user },
            )
          ).data;
          const personaCard = layout.cards.find(
            (c) => c.metric === "personaHealth",
          )!;
          const personaValue = values.find((v) => v.cardId === personaCard.id)!;
          expect(personaValue.rows).toHaveLength(12);
          expect(personaValue.rows?.[0]?.badge).toBe("scopeChanged");
          expect(personaValue.rows?.[1]?.badge).toBeUndefined();
        } finally {
          unhook();
        }
      } finally {
        await fullAlepha.stop();
      }
    });
  });

  describe("job pull request attention fix-pr gating (#Q5566)", () => {
    it("streams dashboard values with prompts, connected repo, and agent host/account with zero sse.queries-per-event violations for both zero waiting PRs and a fixable waiting PR", async ({
      expect,
    }) => {
      class FixPrProbe {
        repositories = $repository(projectRepositories);
        prs = $repository(pullRequests);
        jobs = $repository(hostJobs);
        batches = $repository(landingBatches);
        sources = $repository(landingBatchSources);
        accounts = $repository(accounts);
        accountProjects = $repository(accountProjects);
      }

      const fullAlepha = Alepha.create({
        env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
      });
      fullAlepha.with({
        provide: MachineCommandTransport,
        use: ConnectedMachineTransport,
      });
      fullAlepha.with(AlephaOrm);
      fullAlepha.with(AlephaServer);
      fullAlepha.with(AlephaSecurity);
      fullAlepha.with(AlephaEmail);
      fullAlepha.with(AlephaApiUsers);
      bootLore(fullAlepha);
      fullAlepha.with(ReadCounter);
      const probe = fullAlepha.inject(FixPrProbe);
      const violations = fullAlepha.inject(RuntimeViolationRecorder);
      const fullRepos = fullAlepha.inject(TestEntityRepositories);
      await registerTestMachines(fullAlepha);
      await fullAlepha.start();

      try {
        const dt = fullAlepha.inject(DateTimeProvider);
        const counter = fullAlepha.inject(ReadCounter);
        const user = token(crypto.randomUUID());
        await fullRepos.users.create({ id: user.id });
        const created = await fullAlepha
          .inject(ProjectController)
          .createProject.fetch(
            { body: { title: `FixPr ${crypto.randomUUID().slice(0, 8)}` } },
            { user },
          );
        const pid = created.data.id;
        await createPresetRanks(fullAlepha, pid);
        const caps = fullAlepha.inject(ProjectCapabilityController);
        await caps.setCapability.fetch(
          {
            params: { projectId: pid, key: "plan" },
            body: {
              enabled: true,
              options: { epics: true, releases: true, requirements: true },
            },
          },
          { user },
        );
        await caps.setCapability.fetch(
          {
            params: { projectId: pid, key: "prompts" },
            body: { enabled: true },
          },
          { user },
        );

        await fullRepos.projects.updateById(pid, {
          repositoryUrl: "https://github.com/acme/web",
        });
        await probe.repositories.create({
          projectId: pid,
          codeProvider: "github",
          baseUrl: "https://github.com",
          installationId: 42,
          repositoryId: 101,
          owner: "acme",
          name: "web",
          fullPath: "acme/web",
          defaultBranch: "main",
          connectedBy: user.id,
          connectedAt: dt.nowISOString(),
        });
        const machine = await createTestMachine(fullAlepha, {
          slug: "agent-host-1",
          projectId: pid,
          createdBy: user.id,
          runners: {
            tools: [
              {
                kind: "agent",
                name: "claude",
                found: true,
                signedIn: true,
                version: "2",
              },
            ],
          },
        });
        const account = await probe.accounts.create({
          projectId: pid,
          createdBy: user.id,
          name: "claude-default",
          provider: "claude",
          capabilities: ["agent"],
          config: { kind: "subscription" },
          status: "active",
        });
        await probe.accountProjects.create({
          accountId: account.id,
          projectId: pid,
          createdBy: user.id,
          defaultFor: ["agent"],
        });

        const releaseApi = fullAlepha.inject(ReleaseController);
        const dashApi = fullAlepha.inject(ProjectDashboardController);
        const rel = (
          await releaseApi.createRelease.fetch(
            { params: { projectId: pid }, body: { tag: "1.0.0" } },
            { user },
          )
        ).data;
        const proj = await fullRepos.projects.getOne({
          where: { id: { eq: pid } },
        });
        await createTestQuest(fullAlepha, proj, {
          acceptedAt: dt.now().subtract(2, "day").toISOString(),
          completedAt: dt.now().subtract(1, "day").toISOString(),
        });

        const rules = fullAlepha.inject(RuntimeRulesProvider);
        rules.options.coldStart = false;
        const jwt = fullAlepha.inject(JwtProvider);
        const realm = fullAlepha.inject(SecurityProvider).getRealms()[0]?.name;
        const signFor = (accountToken: UserAccountToken) =>
          jwt.create(
            { sub: accountToken.id, roles: accountToken.roles, aud: realm },
            realm,
            { header: { typ: jwt.accessTokenTyp } },
          );
        const ownerBearer = await signFor(user);

        // 0. Computed default board with zero waiting PRs: zero runtime
        //    violations and no fix-pr lookups.
        counter.reset();
        violations.clear();
        const computedRes = await dashApi.streamProjectDashboardValues.fetch({
          params: { projectId: pid },
          headers: { authorization: `Bearer ${ownerBearer}` },
        } as never);
        expect(computedRes.status).toBe(200);
        for await (const _event of computedRes) {
          // drain stream
        }
        violations.expectNone();
        expect(counter.of("project_repositories")).toBeLessThanOrEqual(1);
        expect(counter.of("machines")).toBe(0);
        expect(counter.of("accounts")).toBe(0);
        expect(counter.of("account_projects")).toBe(0);

        for (const metric of [
          "releaseOutlook",
          "releasesToPublish",
          "requirementCoverage",
          "requirementsToCover",
          "useCaseHealth",
          "personaHealth",
          "burnup",
          "completedPerWeek",
          "needsYou",
        ]) {
          await dashApi.addProjectDashboardCard.fetch(
            {
              params: { projectId: pid },
              body: {
                metric,
                scope: { kind: "projects", projectIds: [pid] },
                filters: {},
              },
            },
            { user },
          );
        }
        await dashApi.addProjectDashboardCard.fetch(
          {
            params: { projectId: pid },
            body: {
              metric: "releaseReadiness",
              scope: { kind: "release", releaseId: rel.id },
              filters: {},
            },
          },
          { user },
        );

        const streamBoard = async (bearer: string) => {
          counter.reset();
          violations.clear();
          const response = await dashApi.streamProjectDashboardValues.fetch({
            params: { projectId: pid },
            headers: { authorization: `Bearer ${bearer}` },
          } as never);
          expect(response.status).toBe(200);
          const values = [];
          for await (const event of response) {
            if (event.values) values.push(...event.values);
          }
          violations.expectNone();
          expect(values.every((v) => v.ok)).toBe(true);
          return values;
        };

        // 1. Zero waiting PRs: fix-pr lookups (choices, activeWriteJobs,
        //    security.holds) are skipped and project_repositories is read once.
        await streamBoard(ownerBearer);
        expect(counter.of("project_repositories")).toBeLessThanOrEqual(1);
        expect(counter.of("machines")).toBe(0);
        expect(counter.of("accounts")).toBe(0);
        expect(counter.of("account_projects")).toBe(0);
        expect(counter.of("host_jobs")).toBe(0);

        const layout = (
          await dashApi.getProjectDashboard.fetch(
            { params: { projectId: pid }, query: { values: "false" } },
            { user },
          )
        ).data;
        const needsYouCard = layout.cards.find((c) => c.metric === "needsYou")!;

        // 1b. Waiting PR that is not fix-eligible (stale draft left by ended job):
        //     still skips agentJobs.choices (machines/accounts) and keeps zero violations.
        await probe.prs.create({
          id: crypto.randomUUID(),
          projectId: pid,
          codeProvider: "github",
          baseUrl: "https://github.com",
          repositoryId: 101,
          repository: "acme/web",
          externalId: 9041,
          number: 41,
          title: "PR #41 unfinished draft",
          url: "https://github.com/acme/web/pull/41",
          headRef: "lore/job-41",
          headSha: "c".repeat(40),
          baseRef: "main",
          state: "draft",
          checks: "failing",
          review: "none",
          mergeableState: "dirty",
          githubUpdatedAt: dt.now().subtract(4, "hour").toISOString(),
        });
        await probe.jobs.create({
          projectId: pid,
          machineId: machine.id,
          kind: "agent",
          status: "succeeded",
          input: {
            prompt: "work",
            timeoutSeconds: 1800,
            source: { mode: "write", branch: "lore/job-41" },
          },
          queuedAt: dt.now().subtract(5, "hour").toISOString(),
          endedAt: dt.now().subtract(4, "hour").toISOString(),
        });
        const draftValues = await streamBoard(ownerBearer);
        expect(counter.of("project_repositories")).toBeLessThanOrEqual(1);
        expect(counter.of("machines")).toBe(0);
        expect(counter.of("accounts")).toBe(0);
        expect(counter.of("account_projects")).toBe(0);
        const draftNeedsYou = draftValues.find(
          (v) => v.cardId === needsYouCard.id,
        )!;
        const draftPrRow = draftNeedsYou.rows?.find((row) => row.id === "#41");
        expect(draftPrRow).toBeDefined();
        expect(draftPrRow?.action).toBeUndefined();

        // 2. Fixable waiting PR (skipped job PR with failing checks + dirty):
        //    stream still clears sse.queries-per-event, attaches fixPr action,
        //    and avoids duplicate project_repositories / security.holds reads.
        const pr = await probe.prs.create({
          id: crypto.randomUUID(),
          projectId: pid,
          codeProvider: "github",
          baseUrl: "https://github.com",
          repositoryId: 101,
          repository: "acme/web",
          externalId: 9042,
          number: 42,
          title: "PR #42 needs fix",
          url: "https://github.com/acme/web/pull/42",
          headRef: "lore/job-42",
          headSha: "b".repeat(40),
          baseRef: "main",
          state: "open",
          checks: "failing",
          review: "none",
          mergeableState: "dirty",
        });
        await probe.jobs.create({
          projectId: pid,
          machineId: machine.id,
          kind: "agent",
          status: "succeeded",
          input: {
            prompt: "work",
            timeoutSeconds: 1800,
            source: { mode: "write", branch: pr.headRef },
          },
          queuedAt: dt.now().subtract(2, "hour").toISOString(),
          endedAt: dt.now().subtract(1, "hour").toISOString(),
        });
        const batchId = crypto.randomUUID();
        await probe.batches.create({
          id: batchId,
          projectId: pid,
          status: "merged",
          runs: 1,
          createdAt: dt.now().subtract(30, "minute").toISOString(),
        });
        await probe.sources.create({
          id: crypto.randomUUID(),
          projectId: pid,
          batchId,
          pullRequestId: pr.id,
          headSha: pr.headSha,
          outcome: "skipped",
          reason: "rebase conflict",
          skippedAt: dt.now().subtract(20, "minute").toISOString(),
          questIds: [],
          epicIds: [],
        });

        const ownerValues = await streamBoard(ownerBearer);
        expect(counter.of("project_repositories")).toBeLessThanOrEqual(1);
        expect(counter.of("organization_members")).toBeLessThanOrEqual(2);
        const ownerNeedsYou = ownerValues.find(
          (v) => v.cardId === needsYouCard.id,
        )!;
        const prRow = ownerNeedsYou.rows?.find((row) => row.id === "#42");
        expect(prRow?.action).toMatchObject({
          kind: "fixPr",
          projectId: pid,
          number: 42,
        });

        // 3. Viewer holding machine:read without quest:update: preloaded grants
        //    from NeedsYouMetric omit the fixPr action and skip agentJobs.choices.
        const viewerUser = token(crypto.randomUUID());
        await fullRepos.users.create({ id: viewerUser.id });
        await createTestMember(fullAlepha, proj, viewerUser.id, {
          rank: "viewer",
        });
        const viewerValues = await streamBoard(await signFor(viewerUser));
        expect(counter.of("machines")).toBe(0);
        expect(counter.of("accounts")).toBe(0);
        const viewerNeedsYou = viewerValues.find(
          (v) => v.cardId === needsYouCard.id,
        )!;
        const viewerPrRow = viewerNeedsYou.rows?.find(
          (row) => row.id === "#42",
        );
        expect(viewerPrRow).toBeDefined();
        expect(viewerPrRow?.action).toBeUndefined();
      } finally {
        await fullAlepha.stop();
      }
    });
  });
});
