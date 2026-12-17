import { ProjectController, ProjectDashboardController } from "@lore/core/api";
import type { DashboardScope, ReportsQuery } from "@lore/core/schemas";
import { createPresetRanks, ReadCounter } from "@lore/core/testing";
import { ProjectReportsService } from "@lore/plan/api";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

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
});
