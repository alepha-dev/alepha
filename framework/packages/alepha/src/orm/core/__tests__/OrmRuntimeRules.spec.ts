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

  it("keeps an app's function given to runUnit, with every pass of its loop as one place (#Q6739)", async ({
    expect,
  }) => {
    const rules = Alepha.create().inject(TestOrmRuntimeRules);
    const pass = (loop: string) =>
      rules.testCallSiteOf(
        makeError([
          "    at findMany (/app/node_modules/alepha/dist/orm/index.bun.js:9:1)",
          `    at ${loop} (/app/src/jobs.ts:12:7)`,
          "    at <anonymous> (/app/node_modules/alepha/dist/core/index.js:3:1)",
          "    at runUnit (/app/node_modules/alepha/dist/core/index.js:3:9)",
          "    at start (/app/src/main.ts:4:2)",
        ]),
      ).key;

    expect(pass("<anonymous>")).toBe("at <anonymous> (/app/src/jobs.ts:12:7)");
    expect(pass("async <anonymous>")).toBe(pass("<anonymous>"));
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
    expect(key).toBe("at landDue (/$bunfs/root/app:9000:15)");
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

/**
 * Moves only when a spec says so.
 */
class ManualRuleClock extends RuntimeRulesProvider {
  public at = 0;

  public override now(): number {
    return this.at;
  }
}

describe("db.stalled (#Q6456)", () => {
  const boot = async () => {
    const alepha = Alepha.create().with({
      provide: RuntimeRulesProvider,
      use: ManualRuleClock,
    });
    const rules = alepha.inject(OrmRuntimeRules);
    const violations = alepha.inject(RuntimeViolationRecorder);
    const clock = alepha.inject(ManualRuleClock);
    clock.options.coldStart = false;
    await alepha.start();
    /**
     * Each statement as `shape: [sent at, answered at]`, in ms.
     */
    const play = (statements: Array<[string, number, number]>) => {
      const sites = new Map<number, ReturnType<typeof rules.begin>>();
      statements
        .flatMap(([shape, sentAt, endedAt], index) => [
          { at: sentAt, order: 1, index, shape, sentAt },
          { at: endedAt, order: 0, index, shape, sentAt },
        ])
        .toSorted((a, b) => a.at - b.at || a.order - b.order)
        .forEach(({ at, order, index, shape, sentAt }) => {
          clock.at = at;
          if (order === 1) {
            const [op, table] = shape.split(" ");
            const site = rules.begin(op, table);
            sites.set(index, site);
            rules.sent(site);
          } else {
            rules.end(sites.get(index)!, at - sentAt);
          }
        });
    };
    return { alepha, clock, rules, violations, play };
  };

  it("reports unrelated statements held up together once, and none of them as a slow query", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    play([
      ["insert job_cron_claims", 0, 702],
      ["select club", 40, 703],
      ["select club", 60, 703],
      ["select parameters", 90, 704],
      // Asked during it, and answered with the rest: too short to count.
      ["select payments", 400, 704],
    ]);
    const violation = violations.expectOne("db.stalled");
    expect(violation).toMatchObject({
      measured: 702,
      limit: 500,
      unit: "ms",
      coldStart: false,
      context: {
        target: "database",
        statements: 4,
        shapes: "insert job_cron_claims, select club, select parameters",
        oldest: "insert job_cron_claims",
      },
    });
    expect(violation.context.oldestAt).toContain("OrmRuntimeRules.spec.ts");
    // One error whatever was held up: nothing in it tells two stalls apart.
    expect(violation.route).toBeUndefined();
    expect(violation.stack).toBeUndefined();
    violations.expectNone("db.slow-query");
    await alepha.stop();
  });

  it("still reports a statement slow by itself, with its call site, quick ones beside it", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    play([
      ["select bookings", 0, 900],
      ["select club", 100, 104],
      ["select parameters", 880, 902],
    ]);
    const violation = violations.expectOne("db.slow-query");
    expect(violation).toMatchObject({
      measured: 900,
      context: { op: "select", table: "bookings" },
    });
    expect(violation.stack).toContain("OrmRuntimeRules.spec.ts");
    violations.expectNone("db.stalled");
    await alepha.stop();
  });

  it("reports slow statements in parallel that end apart, each by itself", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    play([
      ["select bookings", 0, 700],
      ["select payments", 0, 900],
      ["select players", 0, 1400],
    ]);
    expect(
      violations.of("db.slow-query").map((it) => it.context.table),
    ).toEqual(["bookings", "payments", "players"]);
    violations.expectNone("db.stalled");
    await alepha.stop();
  });

  it("reports one shape run several times at once as the slow query it is", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    play([
      ["select bookings", 0, 700],
      ["select bookings", 0, 701],
    ]);
    expect(violations.of("db.slow-query")).toHaveLength(2);
    violations.expectNone("db.stalled");
    await alepha.stop();
  });

  it("reports statements answered apart once when an insert is among them: an insert has nothing to search for", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    play([
      ["insert job_executions", 0, 617],
      ["insert job_executions", 0, 720],
      ["select registration_guarantees", 0, 842],
      ["select bookings", 0, 1356],
    ]);
    expect(violations.expectOne("db.stalled")).toMatchObject({
      measured: 1356,
      context: {
        statements: 4,
        shapes:
          "insert job_executions, select registration_guarantees, select bookings",
      },
    });
    violations.expectNone("db.slow-query");
    await alepha.stop();
  });

  it("reports one insert held up several times as a stall", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    play([
      ["insert job_cron_claims", 0, 683],
      ["insert job_cron_claims", 0, 684],
      ["insert job_cron_claims", 5, 800],
    ]);
    expect(violations.expectOne("db.stalled").context.statements).toBe(3);
    violations.expectNone("db.slow-query");
    await alepha.stop();
  });

  it("still reports an insert slow by itself", async ({ expect }) => {
    const { alepha, violations, play } = await boot();
    play([
      ["insert events", 0, 900],
      ["select club", 100, 120],
    ]);
    expect(violations.expectOne("db.slow-query").context.table).toBe("events");
    violations.expectNone("db.stalled");
    await alepha.stop();
  });

  it("keeps the slow statements that follow a stall in it, and no later one", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    play([
      ["insert job_cron_claims", 0, 900],
      ["select activities", 0, 1000],
      // The same job's next read, then the one after it.
      ["select products", 1003, 2000],
      ["select categories", 2900, 3600],
      // The stall is over: this one is slow by itself.
      ["select bookings", 5000, 5700],
    ]);
    expect(violations.expectOne("db.stalled").measured).toBe(1000);
    expect(violations.expectOne("db.slow-query").context.table).toBe(
      "bookings",
    );
    await alepha.stop();
  });

  it("reports a stall again when it lasts over a minute", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    play(
      Array.from({ length: 70 }, (_, second) => [
        ["insert claims", second * 1000, second * 1000 + 900] as const,
        ["select club", second * 1000, second * 1000 + 900] as const,
      ])
        .flat()
        .map(([shape, sentAt, endedAt]) => [shape, sentAt, endedAt]),
    );
    expect(violations.of("db.stalled")).toHaveLength(2);
    violations.expectNone("db.slow-query");
    await alepha.stop();
  });

  it("never names a slow statement under the unit whose statement ended last", async ({
    expect,
  }) => {
    const { alepha, clock, rules, violations } = await boot();
    const runtimeRules = alepha.inject(RuntimeRulesProvider);
    // A job's final row: sent outside its unit.
    const row = rules.begin("update", "job_executions");
    rules.sent(row);
    await runtimeRules.runUnit({ kind: "job", route: "reminders" }, () => {
      const read = rules.begin("select", "bookings");
      rules.sent(read);
      clock.at = 700;
      rules.end(row, 700);
      clock.at = 1400;
      rules.end(read, 1400);
    });
    expect(
      violations
        .of("db.slow-query")
        .map((it) => [it.context.table, it.route, it.coldStart]),
    ).toEqual([
      ["job_executions", undefined, false],
      ["bookings", "reminders", false],
    ]);
    await alepha.stop();
  });

  it("reports each statement again when it is turned off", async ({
    expect,
  }) => {
    const { alepha, violations, play } = await boot();
    alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.stalled": { ...current["db.stalled"], enabled: false },
    }));
    play([
      ["select club", 0, 700],
      ["select parameters", 0, 700],
    ]);
    expect(violations.of("db.slow-query")).toHaveLength(2);
    violations.expectNone("db.stalled");
    await alepha.stop();
  });

  it("does not wait forever for a statement that never comes back", async ({
    expect,
  }) => {
    const { alepha, clock, rules, violations, play } = await boot();
    rules.sent(rules.begin("select", "lost"));
    play([["select bookings", 1000, 1700]]);
    violations.expectNone("db.slow-query");
    clock.at = 61_000;
    play([["select club", 61_000, 61_002]]);
    expect(violations.expectOne("db.slow-query").context.table).toBe(
      "bookings",
    );
    await alepha.stop();
  });

  it("keeps a slow statement with its own request when another one's end judges it", async ({
    expect,
  }) => {
    const { alepha, clock, rules, violations } = await boot();
    const seen: Array<[unknown, unknown]> = [];
    alepha.events.on("runtime:rule:violated", ({ context }) => {
      seen.push([context.table, alepha.context.get("context")]);
    });
    const [first, second] = [
      rules.begin("select", "bookings"),
      rules.begin("select", "payments"),
    ];
    rules.sent(first);
    rules.sent(second);
    clock.at = 700;
    alepha.context.run(() => rules.end(first, 700), { context: "request-1" });
    violations.expectNone("db.slow-query");
    clock.at = 900;
    alepha.context.run(() => rules.end(second, 900), { context: "request-2" });
    expect(seen).toEqual([
      ["bookings", "request-1"],
      ["payments", "request-2"],
    ]);
    await alepha.stop();
  });
});
