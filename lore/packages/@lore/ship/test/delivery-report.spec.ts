import { ErrorForwardRegistry } from "@lore/core/api";
import { projects, type ReportsQuery } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AnalyticsProvider, OrmAnalyticsProvider } from "alepha/api/analytics";
import { UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, AlephaOrm } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import { appInstances } from "../src/api/entities/appInstances.ts";
import { deployments } from "../src/api/entities/deployments.ts";
import { projectErrors } from "../src/api/entities/projectErrors.ts";
import { LoreShipApi } from "../src/api/index.ts";
import { ProjectDeliveryReportService } from "../src/api/services/ProjectDeliveryReportService.ts";

class Repositories {
  projects = $repository(projects);
  projectErrors = $repository(projectErrors);
  instances = $repository(appInstances);
  deployments = $repository(deployments);
}

describe("ProjectDeliveryReportService", () => {
  const day = 86_400_000;
  /** The quest an error became, and when it was done, by error. */
  const quests = new Map<number, string | undefined>();

  let alepha: Alepha;
  let repos: Repositories;

  beforeEach(async () => {
    quests.clear();
    alepha = Alepha.create({
      env: { DATABASE_URL: ":memory:", LOG_LEVEL: "error" },
    })
      .with({ provide: AnalyticsProvider, use: OrmAnalyticsProvider })
      .with(AlephaOrm)
      .with(LoreShipApi);
    repos = alepha.inject(Repositories);
    alepha
      .inject(ErrorForwardRegistry)
      .register(async () =>
        [...quests].map(([errorId, completedAt]) => ({ errorId, completedAt })),
      );
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const seed = async () => {
    const owner = await alepha
      .inject(UserService)
      .createUser({ username: "report-owner" });
    const project = await repos.projects.create({
      title: "Delivery",
      createdBy: owner.id,
    });
    const now = alepha.inject(DateTimeProvider).nowMillis();
    const iso = (daysAgo: number) =>
      new Date(now - daysAgo * day).toISOString();
    const instances = new Map<string, string>();
    let fingerprint = 0;
    return {
      iso,
      deploy: async (app: string, daysAgo: number, patch: object = {}) => {
        if (!instances.has(app)) {
          const { id } = await repos.instances.create({
            projectId: project.id,
            app,
            env: "production",
          });
          instances.set(app, id);
        }
        const row = await repos.deployments.create({
          projectId: project.id,
          instanceId: instances.get(app)!,
          app,
          tag: "latest",
          sha256: "0".repeat(64),
          status: "succeeded",
          startedAt: iso(daysAgo),
          finishedAt: new Date(now - daysAgo * day + 30_000).toISOString(),
          ...patch,
        });
        await repos.deployments.updateById(row.id, { createdAt: iso(daysAgo) });
      },
      error: (daysAgo: number, patch: object = {}) =>
        repos.projectErrors.create({
          projectId: project.id,
          fingerprint: `f${++fingerprint}`,
          name: "TypeError",
          message: "boom",
          firstSeenAt: iso(daysAgo),
          lastSeenAt: iso(daysAgo),
          ...patch,
        }),
      report: (query: ReportsQuery = {}) =>
        alepha.inject(ProjectDeliveryReportService).report(project.id, query),
    };
  };

  it("counts the deploys that ended, per app over the whole period", async ({
    expect,
  }) => {
    const { deploy, iso, report } = await seed();
    await deploy("web", 1);
    await deploy("web", 50, { status: "failed" });
    await deploy("docs", 2);
    await deploy("docs", 1, { status: "running" });
    await deploy("web", 100);

    const data = await report({ from: iso(89), compare: true });

    expect(data.deploys).toMatchObject({ value: 3, previous: 1 });
    expect(data.failed).toBe(1);
    expect(data.apps).toEqual([
      { app: "web", deploys: 2, failed: 1, minutes: 0.5 },
      { app: "docs", deploys: 1, failed: 0, minutes: 0.5 },
    ]);
  });

  it("times an error from its first report to its quest's completion", async ({
    expect,
  }) => {
    const { error, iso, report } = await seed();
    const fixed = await error(4, { status: "resolved" });
    quests.set(fixed.id, iso(2));
    const underway = await error(3, { status: "quest:9" });
    quests.set(underway.id, undefined);
    // Back after its quest was done: open again, and not fixed.
    const back = await error(6, { count: 7 });
    quests.set(back.id, iso(5));
    await error(1, { status: "resolved" });

    const data = await report({ from: iso(10) });

    expect(data.opened.value).toBe(4);
    expect(data.fixed.value).toBe(1);
    expect(data.toFix.value).toBeCloseTo(2 * 1440);
    expect(data.open).toEqual({ count: 1, since: back.firstSeenAt });
    expect(data.errors.open.map((row) => row.id)).toEqual([back.id]);
    expect(
      Object.fromEntries(data.errors.seen.map((row) => [row.id, row.state])),
    ).toMatchObject({
      [fixed.id]: "fixed",
      [underway.id]: "quest",
      [back.id]: "open",
    });
    expect(data.errors.seen.map((row) => row.state)).toContain("resolved");
  });

  it("tells a crash from a runtime rule", async ({ expect }) => {
    const { error, report } = await seed();
    await error(1);
    await error(1, {
      name: "RuntimeViolation: db.slow-query",
      violation: {
        rule: "db.slow-query",
        measured: 900,
        limit: 500,
        unit: "ms",
        coldStart: false,
      },
    });

    expect((await report({ type: "crash" })).opened.value).toBe(1);
    const rules = await report({ type: "rule" });
    expect(rules.errors.open.map((row) => row.name)).toEqual(["db.slow-query"]);
  });
});
