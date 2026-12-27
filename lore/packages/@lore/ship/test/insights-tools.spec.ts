import type { SigilForwarded } from "@alepha/lore/sigil";
import { ProjectController, ProjectSecurityService } from "@lore/core/api";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import {
  AnalyticsProvider,
  type AnalyticsRow,
  EventLogProvider,
  OrmAnalyticsProvider,
  OrmEventLogProvider,
} from "alepha/api/analytics";
import { RankService } from "alepha/api/organizations";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm, DatabaseProvider } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import { DeployAnalytics, LoreShipApi } from "../src/api/index.ts";
import { SigilIngestService, SigilTokenService } from "../src/api/index.ts";
import { LoreShipMcp } from "../src/mcp/index.ts";
import { ProjectErrorTools, InsightsTools } from "../src/mcp/index.ts";
import {
  appInstances,
  projectErrors,
  sigilErrorGroups,
  sigils,
} from "../src/schemas/index.ts";
import { createTestMemberByProjectId } from "../src/testing/index.ts";

/**
 * The error budget over MCP.
 *
 * These exist for one question `error_list` structurally cannot answer: is
 * this failure still happening, and in which app. The inbox merges apps on
 * purpose so a triage decision cannot fork; that merge is
 * exactly what makes it blind to "fixed in staging, still burning in prod".
 */

class Probe {
  sigils = $repository(sigils);
  instances = $repository(appInstances);
  errorGroups = $repository(sigilErrorGroups);
  projectErrors = $repository(projectErrors);
}

const setup = async (options?: { ormAnalytics?: boolean }) => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  if (options?.ormAnalytics) {
    alepha.with({ provide: AnalyticsProvider, use: OrmAnalyticsProvider });
    alepha.with({ provide: EventLogProvider, use: OrmEventLogProvider });
  }
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(AlephaMcp);
  alepha.with(LoreShipApi);
  alepha.with(LoreShipMcp);

  const probe = alepha.inject(Probe);
  const tokens = alepha.inject(SigilTokenService);
  const insightsTools = alepha.inject(InsightsTools);
  const projectErrorTools = alepha.inject(ProjectErrorTools);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  const violations = alepha.inject(RuntimeViolationRecorder);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      return fn();
    });

  const call = (tool: any, params: Record<string, unknown>) =>
    asUser(owner.id, () => tool.execute(params));

  const project = await asUser(owner.id, () =>
    projectApi.createProject({
      body: {
        title: "Insights",
        // Ingest keeps views only under Ship's tracking option.
        capabilities: [{ key: "ship", options: { track: true } }],
      },
    }),
  );
  const otherProject = await asUser(owner.id, () =>
    projectApi.createProject({ body: { title: "Elsewhere" } }),
  );

  const enrol = async (name: string) => {
    const minted = await tokens.mint(project.id);
    return await probe.sigils.create({
      projectId: project.id,
      name,
      tokenHash: minted.hash,
      tokenPrefix: minted.prefix,
      kinds: ["beacon", "vitals", "errors", "feedback"],
    });
  };

  /**
   * The same failure, seen by one app.
   */
  const reportError = async (
    sigilId: string,
    over: Record<string, unknown> = {},
  ) =>
    await probe.errorGroups.create({
      sigilId,
      fingerprint: "fp-shared",
      name: "TypeError",
      message: "Cannot read properties of undefined",
      stackSample: "TypeError\n    at cart",
      sourceUrl: "https://demo.example.com/cart",
      origin: "client",
      count: 3,
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      ...over,
    });

  /**
   * A deployed copy with its sigil, and one visit of one visitor through
   * the real ingest.
   */
  const copyWithVisit = async (
    app: string,
    env: string,
    visitors: string[],
  ) => {
    const sigil = await enrol(`${app}/${env}`);
    await probe.instances.create({
      projectId: project.id,
      app,
      env,
      sigilId: sigil.id,
    });
    for (const visitor of visitors) {
      await alepha.inject(SigilIngestService).absorb(sigil, {
        visitor,
        traffic: "human",
        views: [{ path: "/", entry: true }],
      } as SigilForwarded);
    }
    return sigil;
  };

  return {
    alepha,
    owner,
    probe,
    violations,
    copyWithVisit,
    project,
    otherProject,
    call,
    insightsTools,
    projectErrorTools,
    enrol,
    reportError,
  };
};

describe("Lore MCP — insights", () => {
  it("reads one copy by app and env over a custom window, with the v2 analytics", async () => {
    const { project, call, insightsTools, copyWithVisit } = await setup();
    await copyWithVisit("demo", "production", ["alice"]);
    await copyWithVisit("demo", "staging", ["bob", "carol"]);
    const today = new Date().toISOString().slice(0, 10);

    const res = await call(insightsTools.insights_read, {
      project: project.id,
      app: "demo",
      from: today,
      to: today,
      grain: "hour",
      segments: ["analytics"],
    });
    expect(res.range).toBe("custom");
    expect(res.analytics).toMatchObject({
      visitors: 1,
      visits: 1,
      views: 1,
      visitorsSpanApps: false,
    });
    expect(res.analytics.timeline).toHaveLength(24);

    const staging = await call(insightsTools.insights_read, {
      project: project.id,
      app: "demo",
      env: "staging",
      segments: ["analytics"],
    });
    expect(staging.analytics.visitors).toBe(2);

    const whole = await call(insightsTools.insights_read, {
      project: project.id,
      segments: ["analytics"],
    });
    expect(whole.analytics.visitors).toBe(3);
    expect(whole.analytics.visitorsSpanApps).toBe(true);
  });

  it("narrows every number and leaderboard to one page, and widens a board with limit", async () => {
    const { alepha, project, call, insightsTools, enrol } = await setup();
    const sigil = await enrol("blog");
    const visit = (visitor: string, path: string) =>
      alepha.inject(SigilIngestService).absorb(sigil, {
        visitor,
        traffic: "human",
        views: [{ path, entry: true }],
      } as SigilForwarded);
    await visit("alice", "/blog/first");
    await visit("bob", "/pricing");
    await visit("carol", "/pricing");
    await visit("dave", "/about");

    const page = await call(insightsTools.insights_read, {
      project: project.id,
      path: "/blog/first",
      segments: ["analytics"],
    });
    expect(page.analytics).toMatchObject({ visitors: 1, visits: 1, views: 1 });
    expect(
      page.analytics.leaderboards.path.map((row: any) => row.value),
    ).toEqual(["/blog/first"]);
    expect(
      page.analytics.leaderboards.entry.map((row: any) => row.value),
    ).toEqual(["/blog/first"]);

    const whole = await call(insightsTools.insights_read, {
      project: project.id,
      segments: ["analytics"],
    });
    expect(whole.analytics.visitors).toBe(4);
    expect(whole.analytics.leaderboards.path).toHaveLength(3);

    const top = await call(insightsTools.insights_read, {
      project: project.id,
      limit: 1,
      segments: ["analytics"],
    });
    expect(top.analytics.leaderboards.path).toEqual([
      expect.objectContaining({ value: "/pricing", visitors: 2 }),
    ]);
  });

  it("refuses an app that has no copy by that name", async () => {
    const { project, call, insightsTools } = await setup();
    await expect(
      call(insightsTools.insights_read, {
        project: project.id,
        app: "nope",
      }),
    ).rejects.toThrow();
  });

  it("should keep apps apart, where the errors inbox merges them", async () => {
    /*
      The whole reason this tool exists. One fingerprint, two apps:
      the inbox is right to show a single row — the decision must not fork —
      and that is precisely why it cannot answer "is production still
      affected". These groups can.
    */
    const { project, call, insightsTools, enrol, reportError } = await setup();
    const staging = await enrol("demo-staging");
    const production = await enrol("demo-production");
    await reportError(staging.id);
    await reportError(production.id);

    const res = await call(insightsTools.insights_read, {
      project: project.id,
      segments: ["errors"],
    });

    expect(res.errorGroups).toHaveLength(2);
    expect(res.errorGroups.map((g: any) => g.sigilLabel).sort()).toEqual([
      "demo-production",
      "demo-staging",
    ]);
    // Named, not a uuid: an answer an operator can act on without a lookup.
    expect(res.errorGroups[0].fingerprint).toBe("fp-shared");
  });

  it("should return only the segments asked for", async () => {
    // The analytics segment is the largest and the least often needed. A
    // caller checking whether a bug is live should not pay for a timeline.
    const { project, call, insightsTools, enrol, reportError } = await setup();
    await reportError((await enrol("demo-production")).id);

    const res = await call(insightsTools.insights_read, {
      project: project.id,
      segments: ["errors"],
    });

    expect(res.errorGroups).toBeDefined();
    expect(res.vitals).toBeUndefined();
    expect(res.analytics).toBeUndefined();
  });

  it("should return all three segments by default", async () => {
    const { project, call, insightsTools, enrol, reportError } = await setup();
    await reportError((await enrol("demo-production")).id);

    const res = await call(insightsTools.insights_read, {
      project: project.id,
    });

    expect(res.errorGroups).toBeDefined();
    expect(res.vitals).toBeDefined();
    expect(res.analytics).toBeDefined();
  });

  it("should refuse a project the caller is not a member of", async () => {
    // Every other Lore surface is membership-gated; an analytics read that was
    // not would be the one way to enumerate another project's traffic.
    const { insightsTools, otherProject, alepha } = await setup();
    const users = alepha.inject(UserService);
    const stranger = await users.createUser({ username: "stranger" });

    await expect(
      alepha.context.run(() => {
        alepha.store.set(currentUserAtom, {
          id: stranger.id,
          roles: ["user"],
        });
        return insightsTools.insights_read.execute({
          project: otherProject.id,
        });
      }),
    ).rejects.toThrow();
  });

  it("skips analytics and vitals queries for segments=['errors'] and passes RuntimeViolationRecorder.expectNone() for both errors-only and full reads (#Q5429)", async () => {
    const {
      alepha,
      violations,
      project,
      call,
      insightsTools,
      copyWithVisit,
      reportError,
    } = await setup({ ormAnalytics: true });
    const sigil = await copyWithVisit("demo", "production", ["alice"]);
    await reportError(sigil.id);

    const runtimeRules = alepha.inject(RuntimeRulesProvider);
    runtimeRules.options.coldStart = false;
    const database = alepha.inject(DatabaseProvider);

    // 1. Verify `segments: ["errors"]` skips analytics and vitals SQL queries.
    const tables: string[] = [];
    const originalRun = database.run.bind(database);
    database.run = (async (statement: any, schema: any, meta?: any) => {
      if (meta?.table) {
        tables.push(meta.table);
      }
      return await originalRun(statement, schema, meta);
    }) as typeof database.run;
    try {
      const errorsOnly = await call(insightsTools.insights_read, {
        project: project.id,
        segments: ["errors"],
      });
      expect(errorsOnly.errorGroups).toHaveLength(1);
      expect(errorsOnly.analytics).toBeUndefined();
      expect(errorsOnly.vitals).toBeUndefined();
      expect(
        tables.filter(
          (table) =>
            table.startsWith("analytics_sigil_pageviews") ||
            table.startsWith("analytics_sigil_views") ||
            table.startsWith("analytics_sigil_vitals") ||
            table === "sigil_visits" ||
            table === "sigil_sessions",
        ),
      ).toEqual([]);
    } finally {
      database.run = originalRun;
    }

    // 2. Verify runtime rules with the real unmodified DatabaseProvider stack:
    // both errors-only and full-segment reads must raise no violations.
    violations.clear();
    await runtimeRules.runUnit({ kind: "request", route: "POST /mcp" }, () =>
      call(insightsTools.insights_read, {
        project: project.id,
        segments: ["errors"],
      }),
    );
    violations.expectNone();

    const today = new Date().toISOString().slice(0, 10);
    const full = await runtimeRules.runUnit(
      { kind: "request", route: "POST /mcp" },
      () =>
        call(insightsTools.insights_read, {
          project: project.id,
          from: today,
          to: today,
        }),
    );

    expect(full.errorGroups).toHaveLength(1);
    expect(full.vitals).toBeDefined();
    expect(full.analytics).toMatchObject({
      visitors: 1,
      visits: 1,
      views: 1,
    });
    violations.expectNone();
  });

  it("reads each leaderboard once per tier when a bound falls inside a day bucket (#Q6138)", async () => {
    const { alepha, violations, project, call, insightsTools, copyWithVisit } =
      await setup({ ormAnalytics: true });
    // v2 starts today, so the older days of the window are read from
    // `sigil_views`, people and bots alike.
    const sigil = await copyWithVisit("demo", "production", ["alice"]);
    const day = (ago: number) =>
      new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const { dataset } = alepha.inject(DeployAnalytics).views;
    const provider = alepha.inject(AnalyticsProvider);
    const view = (hour: string, path: string, traffic: string) => ({
      hour,
      sigilId: sigil.id,
      path,
      country: "FR",
      referrer: "direct",
      campaign: "none",
      device: "desktop",
      traffic,
      browser: "chrome",
      os: "macos",
      auth: "anon",
      count: 1,
      engaged: 0,
      entries: 1,
    });
    await provider.record(dataset, [
      // Before the window's bound, in the day that bound cuts: once folded
      // into its day it is counted, since the day is read whole.
      view(`${day(40)}T03`, "/early", "human"),
      view(`${day(40)}T09`, "/late", "bot"),
      view(`${day(39)}T09`, "/late", "human"),
    ] as unknown as AnalyticsRow[]);
    await provider.rollup(dataset, 0, day(30));

    const runtimeRules = alepha.inject(RuntimeRulesProvider);
    runtimeRules.options.coldStart = false;
    const database = alepha.inject(DatabaseProvider);
    const tables: string[] = [];
    const run = database.run.bind(database);

    for (const to of [`${day(39)}T18:30:00.000Z`, undefined]) {
      const read = () =>
        runtimeRules.runUnit({ kind: "request", route: "POST /mcp" }, () =>
          call(insightsTools.insights_read, {
            project: project.id,
            from: `${day(40)}T06:30:00.000Z`,
            ...(to ? { to } : {}),
            grain: "day",
            traffic: "all",
          }),
        );

      // The rules first, on the real provider: they tell statements apart by
      // their call site, which the counting wrapper below would hide.
      violations.clear();
      const res = await read();
      violations.expectNone();

      tables.length = 0;
      database.run = (async (statement: any, schema: any, meta?: any) => {
        if (meta?.table) tables.push(meta.table);
        return await run(statement, schema, meta);
      }) as typeof database.run;
      try {
        await read();
      } finally {
        database.run = run;
      }
      // Nine leaderboards, and the timeline's own reads: one, or one for
      // people and one for bots when v2 covers a part of the window.
      const reads = (tier: string) =>
        tables.filter((table) => table === `analytics_sigil_views_${tier}`)
          .length;
      expect(reads("rolled")).toBe(to ? 10 : 11);
      expect(reads("raw")).toBe(to ? 10 : 11);
      expect(res.analytics.leaderboards.path).toEqual(
        to
          ? [
              { value: "/late", visitors: null, views: 2 },
              { value: "/early", visitors: null, views: 1 },
            ]
          : [
              { value: "/", visitors: 1, views: 1 },
              { value: "/late", visitors: null, views: 2 },
              { value: "/early", visitors: null, views: 1 },
            ],
      );
      expect(res.analytics.views).toBe(to ? 3 : 4);
    }
  });

  it("reads one copy over both sigil_views and the v2 log in 45 statements at most, two of them to find the copy (#Q6387)", async () => {
    const { alepha, project, call, insightsTools, copyWithVisit } = await setup(
      { ormAnalytics: true },
    );
    // Two apps, their v2 log starting today; the older days of the window
    // are read from `sigil_views`, in both of its tiers.
    const demo = await copyWithVisit("demo", "production", ["alice", "bob"]);
    const other = await copyWithVisit("other", "production", ["carol"]);
    const day = (ago: number) =>
      new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const { dataset } = alepha.inject(DeployAnalytics).views;
    const provider = alepha.inject(AnalyticsProvider);
    const view = (
      sigilId: string,
      hour: string,
      path: string,
      traffic: string,
    ) => ({
      hour,
      sigilId,
      path,
      country: "FR",
      referrer: "direct",
      campaign: "none",
      device: "desktop",
      traffic,
      browser: "chrome",
      os: "macos",
      auth: "anon",
      count: 1,
      engaged: 0,
      entries: 1,
    });
    await provider.record(dataset, [
      view(demo.id, `${day(40)}T09`, "/old", "human"),
      view(demo.id, `${day(5)}T09`, "/recent", "human"),
      view(demo.id, `${day(5)}T10`, "/recent", "bot"),
      view(other.id, `${day(5)}T09`, "/elsewhere", "human"),
    ] as unknown as AnalyticsRow[]);
    await provider.rollup(dataset, 0, day(30));

    // Every statement passes through `measured`, raw ones included.
    const database = alepha.inject(DatabaseProvider) as any;
    const measured = database.measured.bind(database);
    let statements = 0;
    database.measured = (fn: any, site: any) => {
      if (!site?.cached) statements++;
      return measured(fn, site);
    };
    // As in one HTTP request, where a gate asked twice answers once.
    const count = async (params: Record<string, unknown>) => {
      const run = () =>
        call(insightsTools.insights_read, {
          project: project.id,
          from: day(45),
          traffic: "all",
          grain: "day",
          ...params,
        });
      await run();
      statements = 0;
      const result = await run();
      return { result, statements };
    };

    const whole = await count({});
    const copy = await count({ app: "demo" });
    expect(copy.statements).toBeLessThanOrEqual(45);
    expect(copy.statements - whole.statements).toBeLessThanOrEqual(2);

    expect(copy.result.analytics).toMatchObject({
      visitors: 2,
      visits: 2,
      views: 5,
    });
    expect(copy.result.analytics.leaderboards.path).toEqual([
      { value: "/", visitors: 2, views: 2 },
      { value: "/recent", visitors: null, views: 2 },
      { value: "/old", visitors: null, views: 1 },
    ]);
    expect(copy.result.analytics.leaderboards.browser).toEqual([
      // The two visits: `SigilForwarded` without a user agent.
      { value: "other", visitors: 2, views: 2 },
      { value: "chrome", visitors: null, views: 3 },
    ]);
    expect(whole.result.analytics).toMatchObject({ visitors: 3, views: 7 });
  });

  it("asks app:read before saying whether a copy exists, and refuses one without a sigil (#Q6387)", async () => {
    const { alepha, probe, owner, project, otherProject, call, insightsTools } =
      await setup();
    await probe.instances.create({
      projectId: project.id,
      app: "bare",
      env: "production",
    });
    await expect(
      call(insightsTools.insights_read, { project: project.id, app: "bare" }),
    ).rejects.toThrow("bare/production has no sigil");
    await expect(
      call(insightsTools.insights_read, { project: project.id, app: "nope" }),
    ).rejects.toThrow("App not found");
    // Another project's copy is no copy of this one.
    await expect(
      call(insightsTools.insights_read, {
        project: otherProject.id,
        app: "bare",
      }),
    ).rejects.toThrow("App not found");

    // A member whose rank does not read apps learns nothing of their names.
    const member = await alepha
      .inject(UserService)
      .createUser({ username: "member" });
    await alepha
      .inject(RankService)
      .save(
        await alepha
          .inject(ProjectSecurityService)
          .organizationIdOf(project.id),
        { key: "no-apps", name: "No apps", permissions: ["project:read"] },
        owner,
      );
    await createTestMemberByProjectId(alepha, project.id, member.id, {
      rank: "no-apps",
    });
    for (const app of ["bare", "nope"]) {
      await expect(
        alepha.context.run(() => {
          alepha.store.set(currentUserAtom, { id: member.id, roles: ["user"] });
          return insightsTools.insights_read.execute({
            project: project.id,
            app,
          });
        }),
      ).rejects.toThrow(/app:read|permission/i);
    }
  });
});
