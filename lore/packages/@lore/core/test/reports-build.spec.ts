import { projects } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AnalyticsProvider, OrmAnalyticsProvider } from "alepha/api/analytics";
import { UserService } from "alepha/api/users";
import { $repository, AlephaOrm } from "alepha/orm";
import { describe, it } from "vitest";

import {
  type BuildReport,
  buildReports,
} from "../src/api/entities/buildReports.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import type { ReportsQuery } from "../src/api/schemas/reportsQuerySchema.ts";
import { ProjectBuildReportService } from "../src/api/services/ProjectBuildReportService.ts";

class Repositories {
  projects = $repository(projects);
  reports = $repository(buildReports);
}

const MINUTE = 60_000;

describe("the Reports Build tab (#Q6818)", () => {
  const setup = async () => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: ":memory:", LOG_LEVEL: "error" },
    })
      .with({ provide: AnalyticsProvider, use: OrmAnalyticsProvider })
      .with(AlephaOrm)
      .with(LoreCoreApi);
    const repos = alepha.inject(Repositories);
    await alepha.start();
    const owner = await alepha
      .inject(UserService)
      .createUser({ username: "build-owner" });
    const project = await repos.projects.create({
      title: "Build",
      createdBy: owner.id,
    });
    return {
      alepha,
      push: (day: string, report: Partial<BuildReport> = {}) =>
        repos.reports.create({
          projectId: project.id,
          day,
          branch: "main",
          commitSha: "abcdef1",
          machine: "builder",
          durationMs: 10 * MINUTE,
          steps: [],
          apps: [],
          ...report,
        }),
      read: (query: ReportsQuery = {}) =>
        alepha.inject(ProjectBuildReportService).report(project.id, {
          from: "2026-06-08T00:00:00.000Z",
          to: "2026-06-14T23:59:59.999Z",
          compare: true,
          ...query,
        }),
    };
  };

  it("answers an empty report for a project that never pushed", async ({
    expect,
  }) => {
    const { alepha, read } = await setup();

    const report = await read();

    expect(report).toMatchObject({
      branches: [],
      apps: [],
      phases: [],
      runs: [],
    });
    expect(report).not.toHaveProperty("branch");
    expect(report).not.toHaveProperty("sizes");
    expect(report.verify.value).toBeUndefined();
    await alepha.stop();
  });

  it("gives an app's newest sizes and the period before's, from one branch", async ({
    expect,
  }) => {
    const { alepha, push, read } = await setup();
    const app = (clientJs: number) => [
      { app: "apps/web", clientJs, packed: 9 },
    ];
    await push("2026-06-02", { apps: app(50) });
    await push("2026-06-05", { apps: app(100) });
    await push("2026-06-09", { apps: app(110) });
    await push("2026-06-12", { apps: app(120) });
    await push("2026-06-13", { branch: "mobile/main", apps: app(999) });

    const report = await read();

    expect(report.branch).toBe("main");
    expect(report.branches.toSorted()).toEqual(["main", "mobile/main"]);
    expect(report.app).toBe("apps/web");
    expect(report.sizes?.clientJs).toMatchObject({ value: 120, previous: 100 });
    expect(
      report.sizes?.clientJs.series?.filter((it) => it.value !== undefined),
    ).toEqual([
      { date: "2026-06-09", value: 110 },
      { date: "2026-06-12", value: 120 },
    ]);
    // Not measured is absent, never 0.
    expect(report.sizes?.server.value).toBeUndefined();
    const other = await read({ branch: "mobile/main" });
    expect(other.sizes?.clientJs.value).toBe(999);
    expect(other.runs).toHaveLength(1);
    const alone = await read({ compare: false });
    expect(alone.sizes?.clientJs.previous).toBeUndefined();
    await alepha.stop();
  });

  it("takes the first app with sizes, or the one asked for, and its main build", async ({
    expect,
  }) => {
    const { alepha, push, read } = await setup();
    await push("2026-06-12", {
      apps: [
        { app: "apps/docs" },
        { app: "apps/web", build: "second build", clientJs: 5, packed: 7 },
        { app: "apps/web", clientJs: 10, packed: 20 },
        { app: "apps/admin", clientJs: 30, packed: 40 },
      ],
    });

    const report = await read();

    expect(report.apps).toEqual(["apps/web", "apps/admin"]);
    expect(report.sizes?.clientJs.value).toBe(10);
    expect((await read({ app: "apps/admin" })).sizes?.clientJs.value).toBe(30);
    // Every app's packed artifact, a second build left out.
    expect(report.runs[0]!.packed).toBe(60);
    expect(report.packed.value).toBe(60);
    await alepha.stop();
  });

  it("adds up a phase's steps, longest first, and leaves unknown steps to the whole", async ({
    expect,
  }) => {
    const { alepha, push, read } = await setup();
    await push("2026-06-12", {
      durationMs: 9 * MINUTE,
      steps: [
        { name: "lint", phase: "lint", durationMs: 0.1 * MINUTE },
        { name: "web test", phase: "test", durationMs: 4 * MINUTE },
        { name: "admin test", phase: "test", durationMs: 6 * MINUTE },
        { name: "later", phase: "deploy", durationMs: 20 * MINUTE },
        { name: "odd", durationMs: 20 * MINUTE },
      ],
    });

    const report = await read();

    expect(report.phases.map((it) => [it.phase, it.duration.value])).toEqual([
      ["test", 10],
      ["lint", 0.1],
    ]);
    expect(report.verify.value).toBe(9);
    // Durations alone: no app, so no sizes.
    expect(report).not.toHaveProperty("sizes");
    expect(report.runs[0]!.packed).toBeUndefined();
    await alepha.stop();
  });

  it("never joins nor compares two machines", async ({ expect }) => {
    const { alepha, push, read } = await setup();
    const run = (machine: string | undefined, minutes: number) => ({
      machine,
      durationMs: minutes * MINUTE,
      steps: [{ name: "test", phase: "test", durationMs: minutes * MINUTE }],
    });
    await push("2026-06-03", run("builder", 8));
    await push("2026-06-05", run("laptop", 30));
    await push("2026-06-09", run("builder", 9));
    await push("2026-06-10", run("laptop", 33));
    await push("2026-06-11", run(undefined, 50));
    await push("2026-06-12", run("builder", 10));

    const report = await read();

    expect(report.machine).toBe("builder");
    expect(report.verify).toMatchObject({ value: 10, previous: 8 });
    const lines = report.phases[0]!.lines.map((line) => [
      line.machine,
      line.points.flatMap((it) => (it.value === undefined ? [] : [it.value])),
    ]);
    expect(lines).toEqual([
      [undefined, [50]],
      ["builder", [9, 10]],
      ["laptop", [33]],
    ]);
    await alepha.stop();
  });
});
