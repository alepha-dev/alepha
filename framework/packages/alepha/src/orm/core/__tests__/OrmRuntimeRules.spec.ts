import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { ormRulesOptions } from "alepha/orm";
import { describe, it } from "vitest";

import { OrmRuntimeRules } from "../providers/OrmRuntimeRules.ts";

/**
 * Exposes {@link OrmRuntimeRules.callSiteOf} and {@link OrmRuntimeRules.isOwnFrame}
 * and allows feeding synthetic stack traces (such as Bun's classless bundled
 * frames) through {@link OrmRuntimeRules.begin} / {@link OrmRuntimeRules.end}.
 */
class TestOrmRuntimeRules extends OrmRuntimeRules {
  public syntheticStacks: string[] = [];

  public testCallSiteOf = (site: Error) => this.callSiteOf(site);
  public testIsOwnFrame = (frame: string, ownFile?: string) =>
    this.isOwnFrame(frame, ownFile);

  protected override capture(): Error {
    const next = this.syntheticStacks.shift();
    if (next !== undefined) {
      const error = new Error();
      error.stack = next;
      return error;
    }
    return super.capture();
  }
}

const makeError = (frames: string[]): Error => {
  const error = new Error();
  error.stack = ["Error", ...frames].join("\n");
  return error;
};

describe("OrmRuntimeRules Bun classless bundle stack parsing (#Q5362)", () => {
  it("skips Bun classless bundled ORM frames and returns the app caller", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(TestOrmRuntimeRules);

    const site = makeError([
      "    at begin (/app/server/bun/D7_EVcs3.js:6:5072)",
      "    at statement (/app/server/bun/D7_EVcs3.js:8:2393)",
      "    at findMany (/app/server/bun/D7_EVcs3.js:8:27785)",
      "    at findOne (/app/server/bun/D7_EVcs3.js:8:30195)",
      "    at landDue (/app/server/bun/BXtt5AWd.js:108:24599)",
      "    at async sweep (/app/server/bun/BXtt5AWd.js:108:25100)",
    ]);

    const { key, stack } = rules.testCallSiteOf(site);
    expect(key).toBe("at landDue (/app/server/bun/BXtt5AWd.js:108:24599)");
    expect(stack.split("\n")[0]?.trim()).toBe(
      "at landDue (/app/server/bun/BXtt5AWd.js:108:24599)",
    );
    expect(stack).not.toContain("at begin");
    expect(stack).not.toContain("at findMany");
  });

  it("does not skip an application method in another chunk that shares a repository method name", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(TestOrmRuntimeRules);

    const site = makeError([
      "    at capture (/app/server/bun/D7_EVcs3.js:6:5012)",
      "    at begin (/app/server/bun/D7_EVcs3.js:6:5072)",
      "    at statement (/app/server/bun/D7_EVcs3.js:8:2393)",
      "    at updateMany (/app/server/bun/D7_EVcs3.js:8:31000)",
      "    at clear (/app/server/bun/BXtt5AWd.js:210:1200)",
      "    at landBatch (/app/server/bun/BXtt5AWd.js:210:900)",
    ]);

    const { key } = rules.testCallSiteOf(site);
    expect(key).toBe("at clear (/app/server/bun/BXtt5AWd.js:210:1200)");
  });

  it("skips Bun traced query bridges (run, <anonymous>, node:async_hooks, overlay, runInSpan, startSpan) back to guard", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(TestOrmRuntimeRules);

    const site = makeError([
      "    at begin (/app/server/bun/D7_EVcs3.js:6:5072)",
      "    at statement (/app/server/bun/D7_EVcs3.js:8:2393)",
      "    at run (/app/server/bun/D7_EVcs3.js:8:45123)",
      "    at <anonymous> (/app/server/bun/TR_chunk.js:1:2345)",
      "    at run (node:async_hooks:144:29)",
      "    at overlay (/app/server/bun/CORE_chunk.js:3:1200)",
      "    at runInSpan (/app/server/bun/TR_chunk.js:1:2200)",
      "    at startSpan (/app/server/bun/TR_chunk.js:1:1800)",
      "    at guard (/app/server/bun/D7_EVcs3.js:8:45201)",
      "    at findMany (/app/server/bun/D7_EVcs3.js:8:27785)",
      "    at listProjects (/app/server/bun/BXtt5AWd.js:50:1200)",
    ]);

    const { key } = rules.testCallSiteOf(site);
    expect(key).toBe("at listProjects (/app/server/bun/BXtt5AWd.js:50:1200)");
    expect(rules.testIsOwnFrame("    at run (node:async_hooks:144:29)")).toBe(
      true,
    );
  });

  it("does not skip an application anonymous callback wrapped inside tracer.span", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(TestOrmRuntimeRules);

    const site = makeError([
      "    at begin (/app/server/bun/D7_EVcs3.js:6:5072)",
      "    at statement (/app/server/bun/D7_EVcs3.js:8:2393)",
      "    at findMany (/app/server/bun/D7_EVcs3.js:8:27785)",
      "    at <anonymous> (/app/server/bun/BXtt5AWd.js:99:12)",
      "    at run (node:async_hooks:144:29)",
      "    at overlay (/app/server/bun/CORE_chunk.js:3:1200)",
      "    at runInSpan (/app/server/bun/TR_chunk.js:1:2200)",
      "    at startSpan (/app/server/bun/TR_chunk.js:1:1800)",
      "    at span (/app/server/bun/TR_chunk.js:1:1500)",
      "    at myHandler (/app/server/bun/BXtt5AWd.js:98:5)",
    ]);

    const { key } = rules.testCallSiteOf(site);
    expect(key).toBe("at <anonymous> (/app/server/bun/BXtt5AWd.js:99:12)");
  });

  it("skips atomicBatch, runAtomicBatch, executeEach, executeAt, and runTransaction frames on Bun", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(TestOrmRuntimeRules);

    const site = makeError([
      "    at begin (/app/server/bun/D7_EVcs3.js:6:5072)",
      "    at execute (/app/server/bun/D7_EVcs3.js:9:1234)",
      "    at executeAt (/app/server/bun/D7_EVcs3.js:9:2400)",
      "    at executeEach (/app/server/bun/D7_EVcs3.js:9:2345)",
      "    at <anonymous> (/app/server/bun/D7_EVcs3.js:9:2210)",
      "    at run (node:async_hooks:144:29)",
      "    at nest (/app/server/bun/CORE_chunk.js:3:1200)",
      "    at runTransaction (/app/server/bun/D7_EVcs3.js:9:500)",
      "    at runAtomicBatch (/app/server/bun/D7_EVcs3.js:9:2200)",
      "    at atomicBatch (/app/server/bun/D7_EVcs3.js:9:2100)",
      "    at commitEntries (/app/server/bun/BXtt5AWd.js:44:880)",
    ]);

    const { key } = rules.testCallSiteOf(site);
    expect(key).toBe("at commitEntries (/app/server/bun/BXtt5AWd.js:44:880)");
  });

  it("handles single-file Bun bundles where ORM and app share one file URL", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(TestOrmRuntimeRules);

    const site = makeError([
      "    at begin (/$bunfs/root/app:100:12)",
      "    at statement (/$bunfs/root/app:200:8)",
      "    at async findMany (/$bunfs/root/app:300:10)",
      "    at async findOne (/$bunfs/root/app:350:10)",
      "    at async landDue (/$bunfs/root/app:9000:15)",
    ]);

    const { key } = rules.testCallSiteOf(site);
    expect(key).toBe("at async landDue (/$bunfs/root/app:9000:15)");
  });

  it("tracks multiple ORM chunks when OrmRuntimeRules and Repository split across chunks, and handles V8 [as ...] aliases", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(TestOrmRuntimeRules);

    const splitSite = makeError([
      "    at capture (/app/server/bun/chunk-A.js:1:100)",
      "    at begin (/app/server/bun/chunk-A.js:1:200)",
      "    at statement (/app/server/bun/chunk-B.js:4:300)",
      "    at guard (/app/server/bun/chunk-B.js:4:400)",
      "    at findMany (/app/server/bun/chunk-B.js:4:500)",
      "    at clear (/app/server/bun/app.js:90:10)",
    ]);
    expect(rules.testCallSiteOf(splitSite).key).toBe(
      "at clear (/app/server/bun/app.js:90:10)",
    );

    const v8AliasSite = makeError([
      "    at OrmRuntimeRules.begin (/app/dist/index.js:1:100)",
      "    at PostgresDatabaseProvider.fn [as execute] (/app/dist/index.js:2:200)",
      "    at Repository.findMany [as findMany] (/app/dist/index.js:3:300)",
      "    at ProjectService.list (/app/dist/app.js:10:5)",
    ]);
    expect(rules.testCallSiteOf(v8AliasSite).key).toBe(
      "at ProjectService.list (/app/dist/app.js:10:5)",
    );
  });

  it("separates distinct Bun bundled call sites in db.repeated-query while still catching a loop at one call site", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with({
      provide: OrmRuntimeRules,
      use: TestOrmRuntimeRules,
    });
    const violations = alepha.inject(RuntimeViolationRecorder);
    const runtimeRules = alepha.inject(RuntimeRulesProvider);
    runtimeRules.options.coldStart = false;
    alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.repeated-query": { ...current["db.repeated-query"], limit: 3 },
      "db.slow-query": { ...current["db.slow-query"], enabled: false },
      "db.too-many-queries": {
        ...current["db.too-many-queries"],
        enabled: false,
      },
      "db.unbounded-read": { ...current["db.unbounded-read"], enabled: false },
    }));
    await alepha.start();

    const ormRules = alepha.inject(TestOrmRuntimeRules);
    const bunStack = (caller: string) =>
      [
        "Error",
        "    at begin (/app/server/bun/D7_EVcs3.js:6:5072)",
        "    at statement (/app/server/bun/D7_EVcs3.js:8:2393)",
        "    at findMany (/app/server/bun/D7_EVcs3.js:8:27785)",
        "    at findOne (/app/server/bun/D7_EVcs3.js:8:30195)",
        `    at ${caller}`,
      ].join("\n");

    // Two distinct call sites querying `projects` 3 times each (6 total > limit 3):
    // must NOT collapse onto `begin` and must NOT trip db.repeated-query.
    for (let i = 0; i < 3; i++) {
      ormRules.syntheticStacks.push(
        bunStack("landDue (/app/server/bun/BXtt5AWd.js:108:24599)"),
      );
      ormRules.syntheticStacks.push(
        bunStack("policyOf (/app/server/bun/BXtt5AWd.js:108:29012)"),
      );
    }
    await runtimeRules.runUnit(
      { kind: "job", route: "pull-requests.landing-wait" },
      async () => {
        for (let i = 0; i < 6; i++) {
          const site = ormRules.begin("select", "projects");
          ormRules.end(site, 1);
        }
      },
    );
    violations.expectNone("db.repeated-query");

    // One call site in a loop (4 times > limit 3): MUST still be caught,
    // naming the app caller instead of `begin`.
    for (let i = 0; i < 4; i++) {
      ormRules.syntheticStacks.push(
        bunStack("loopCaller (/app/server/bun/BXtt5AWd.js:120:100)"),
      );
    }
    await runtimeRules.runUnit(
      { kind: "job", route: "pull-requests.landing-wait" },
      async () => {
        for (let i = 0; i < 4; i++) {
          const site = ormRules.begin("select", "projects");
          ormRules.end(site, 1);
        }
      },
    );
    const violation = violations.expectOne("db.repeated-query");
    expect(violation).toMatchObject({
      measured: 4,
      limit: 3,
      context: { op: "select", table: "projects" },
    });
    expect(violation.stack).toContain(
      "at loopCaller (/app/server/bun/BXtt5AWd.js:120:100)",
    );
    expect(violation.stack).not.toContain("at begin");

    await alepha.stop();
  });

  it("skips bundled Bun analytics/eventLog frames in a separate chunk to attribute to the app caller (#Q5396)", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(TestOrmRuntimeRules);

    const analyticsSite = makeError([
      "    at begin (/app/server/bun/chunk-orm.js:6:5072)",
      "    at execute (/app/server/bun/chunk-orm.js:8:1200)",
      "    at run (/app/server/bun/chunk-orm.js:8:1800)",
      "    at readOne (/app/server/bun/chunk-analytics.js:12:400)",
      "    at query (/app/server/bun/chunk-analytics.js:12:100)",
      "    at query (/app/server/bun/chunk-analytics.js:10:50)",
      "    at resolveAll (/app/server/bun/chunk-app.js:50:12)",
    ]);
    expect(rules.testCallSiteOf(analyticsSite).key).toBe(
      "at resolveAll (/app/server/bun/chunk-app.js:50:12)",
    );

    const eventLogSite = makeError([
      "    at begin (/app/server/bun/chunk-orm.js:6:5072)",
      "    at execute (/app/server/bun/chunk-orm.js:8:1200)",
      "    at run (/app/server/bun/chunk-orm.js:8:1800)",
      "    at readEventLog (/app/server/bun/chunk-analytics.js:20:300)",
      "    at query (/app/server/bun/chunk-analytics.js:20:100)",
      "    at query (/app/server/bun/chunk-analytics.js:18:50)",
      "    at topPages (/app/server/bun/chunk-app.js:88:14)",
    ]);
    expect(rules.testCallSiteOf(eventLogSite).key).toBe(
      "at topPages (/app/server/bun/chunk-app.js:88:14)",
    );
  });

  it("attributes Bun classless $eventLog.query frames to distinct callers without collapsing onto query (#Q5429)", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with({
      provide: OrmRuntimeRules,
      use: TestOrmRuntimeRules,
    });
    const violations = alepha.inject(RuntimeViolationRecorder);
    const runtimeRules = alepha.inject(RuntimeRulesProvider);
    runtimeRules.options.coldStart = false;
    alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.repeated-query": { ...current["db.repeated-query"], limit: 10 },
      "db.slow-query": { ...current["db.slow-query"], enabled: false },
      "db.too-many-queries": {
        ...current["db.too-many-queries"],
        enabled: false,
      },
      "db.unbounded-read": { ...current["db.unbounded-read"], enabled: false },
    }));
    await alepha.start();

    const ormRules = alepha.inject(TestOrmRuntimeRules);

    // Production Bun stack shape where `readEventLog` is absent and both
    // `OrmEventLogProvider.query` and `EventLogPrimitive.query` sit in the app
    // bundle chunk (`BwMOI4vR.js`) above the app caller.
    const eventLogBunStack = (caller: string) =>
      [
        "Error",
        "    at begin (/app/server/bun/chunk-orm.js:6:5072)",
        "    at execute (/app/server/bun/chunk-orm.js:8:1200)",
        "    at run (/app/server/bun/chunk-orm.js:8:1800)",
        "    at query (/app/server/bun/BwMOI4vR.js:26:2648)",
        "    at query (/app/server/bun/BwMOI4vR.js:1:51865)",
        `    at ${caller}`,
      ].join("\n");

    // Split-chunk case: `readEventLog` + `OrmEventLogProvider.query` in one
    // chunk, `EventLogPrimitive.query` in another, app caller in a third.
    const splitPrimitiveSite = makeError([
      "    at begin (/app/server/bun/chunk-orm.js:6:5072)",
      "    at execute (/app/server/bun/chunk-orm.js:8:1200)",
      "    at run (/app/server/bun/chunk-orm.js:8:1800)",
      "    at readEventLog (/app/server/bun/chunk-provider.js:20:300)",
      "    at query (/app/server/bun/chunk-provider.js:20:100)",
      "    at query (/app/server/bun/chunk-primitive.js:10:50)",
      "    at groupLog (/app/server/bun/chunk-app.js:855:79886)",
    ]);
    expect(ormRules.testCallSiteOf(splitPrimitiveSite).key).toBe(
      "at groupLog (/app/server/bun/chunk-app.js:855:79886)",
    );

    // Application method named `query` (or `clear`) in the same app bundle
    // chunk as `readEventLog` + `Provider.query` + `Primitive.query` must stay
    // blamed rather than skipped via poisoned `ownFiles`.
    const appQuerySite = makeError([
      "    at begin (/app/server/bun/chunk-orm.js:6:5072)",
      "    at execute (/app/server/bun/chunk-orm.js:8:1200)",
      "    at run (/app/server/bun/chunk-orm.js:8:1800)",
      "    at readEventLog (/app/server/bun/BwMOI4vR.js:20:300)",
      "    at query (/app/server/bun/BwMOI4vR.js:26:2648)",
      "    at query (/app/server/bun/BwMOI4vR.js:1:51865)",
      "    at query (/app/server/bun/BwMOI4vR.js:900:12)",
      "    at handler (/app/server/bun/BwMOI4vR.js:910:5)",
    ]);
    expect(ormRules.testCallSiteOf(appQuerySite).key).toBe(
      "at query (/app/server/bun/BwMOI4vR.js:900:12)",
    );

    const appClearSite = makeError([
      "    at begin (/app/server/bun/chunk-orm.js:6:5072)",
      "    at execute (/app/server/bun/chunk-orm.js:8:1200)",
      "    at run (/app/server/bun/chunk-orm.js:8:1800)",
      "    at readEventLog (/app/server/bun/BwMOI4vR.js:20:300)",
      "    at query (/app/server/bun/BwMOI4vR.js:26:2648)",
      "    at query (/app/server/bun/BwMOI4vR.js:1:51865)",
      "    at clear (/app/server/bun/BwMOI4vR.js:900:12)",
      "    at handler (/app/server/bun/BwMOI4vR.js:910:5)",
    ]);
    expect(ormRules.testCallSiteOf(appClearSite).key).toBe(
      "at clear (/app/server/bun/BwMOI4vR.js:900:12)",
    );

    // Direct provider query (single `at query` above `readOne`) still blames
    // the caller above `query`.
    const directAnalyticsSite = makeError([
      "    at begin (/app/server/bun/chunk-orm.js:6:5072)",
      "    at execute (/app/server/bun/chunk-orm.js:8:1200)",
      "    at run (/app/server/bun/chunk-orm.js:8:1800)",
      "    at readOne (/app/server/bun/BwMOI4vR.js:20:300)",
      "    at query (/app/server/bun/BwMOI4vR.js:26:2648)",
      "    at readDashboard (/app/server/bun/BwMOI4vR.js:855:10)",
    ]);
    expect(ormRules.testCallSiteOf(directAnalyticsSite).key).toBe(
      "at readDashboard (/app/server/bun/BwMOI4vR.js:855:10)",
    );

    // 2 calls from `readLog` + 9 calls from `groupLog` (11 > limit 10):
    // must NOT collapse onto `at query` and must raise no db.repeated-query.
    for (let i = 0; i < 2; i++) {
      ormRules.syntheticStacks.push(
        eventLogBunStack("readLog (/app/server/bun/BwMOI4vR.js:855:76200)"),
      );
    }
    for (let i = 0; i < 9; i++) {
      ormRules.syntheticStacks.push(
        eventLogBunStack("groupLog (/app/server/bun/BwMOI4vR.js:855:79886)"),
      );
    }
    await runtimeRules.runUnit(
      { kind: "request", route: "POST /mcp" },
      async () => {
        for (let i = 0; i < 11; i++) {
          const site = ormRules.begin(
            "select",
            "analytics_sigil_pageviews_events",
          );
          ormRules.end(site, 1);
        }
      },
    );
    violations.expectNone("db.repeated-query");

    // 11 calls from `groupLog` alone MUST still trigger db.repeated-query and
    // blame `groupLog`, never `query`.
    for (let i = 0; i < 11; i++) {
      ormRules.syntheticStacks.push(
        eventLogBunStack("groupLog (/app/server/bun/BwMOI4vR.js:855:79886)"),
      );
    }
    await runtimeRules.runUnit(
      { kind: "request", route: "POST /mcp" },
      async () => {
        for (let i = 0; i < 11; i++) {
          const site = ormRules.begin(
            "select",
            "analytics_sigil_pageviews_events",
          );
          ormRules.end(site, 1);
        }
      },
    );
    const violation = violations.expectOne("db.repeated-query");
    expect(violation.stack).toContain(
      "at groupLog (/app/server/bun/BwMOI4vR.js:855:79886)",
    );
    expect(violation.stack).not.toContain(
      "at query (/app/server/bun/BwMOI4vR.js:26:2648)",
    );

    await alepha.stop();
  });
});
