import { $inject, Alepha, RuntimeRulesProvider } from "alepha";
import { $action, ServerProvider } from "alepha/server";
import { describe, expect, it } from "vitest";

import { sigilEnvelope } from "../../shared/schemas/sigilEnvelope.ts";
import { sigilFingerprintSource } from "../../shared/sigilFingerprint.ts";
import { SigilProxyController } from "../SigilProxyController.ts";
import { SigilServerErrors } from "../SigilServerErrors.ts";
import { SigilSinkProvider } from "../SigilSinkProvider.ts";

// #Q5305: a runtime rule violation reaches Lore as an error, set apart from
// a crash by its `violation` field and grouped by an action key.

class FakeSink extends SigilSinkProvider {
  public ingested: any[] = [];

  override async ingest(env: any) {
    this.ingested.push(env);
  }
}

class Api {
  rules = $inject(RuntimeRulesProvider);

  slow = $action({
    method: "GET",
    path: "/projects/:id",
    handler: () => {
      this.rules.judge({
        rule: "db.slow-query",
        options: { enabled: true, limit: 100, coldStartLimit: 200 },
        measured: 420,
        unit: "ms",
        stack: "Error\n    at ProjectService.load (projects.ts:12:3)",
        context: { op: "select", table: "projects", id: "abc" },
      });
      return "ok";
    },
  });
}

const make = () =>
  Alepha.create({
    env: {
      NODE_ENV: "production",
      APP_SECRET: "test-secret",
      SERVER_PORT: 0,
    },
  })
    .with({ provide: SigilSinkProvider, use: FakeSink })
    .with(Api);

describe("SigilServerErrors — runtime rule violations", () => {
  it("sends one violation as one report, with its measure and an action key", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await fetch(`${alepha.inject(ServerProvider).hostname}/api/projects/abc`);

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    // One report, although the framework also logged a warning for it.
    expect(sink.ingested).toHaveLength(1);
    const [report] = sink.ingested[0].errors;
    expect(report).toMatchObject({
      name: "RuntimeViolation: db.slow-query",
      origin: "server",
      action: "db.slow-query GET /api/projects/:id select projects",
      route: "GET /api/projects/:id",
      violation: {
        rule: "db.slow-query",
        measured: 420,
        limit: 200,
        unit: "ms",
        coldStart: true,
      },
    });
    expect(report.stack).toContain("ProjectService.load");
    // The context allowlist is not widened: the statement is in the action
    // key, the measure in `violation`, and only identifiers stay here.
    expect(report.context).toEqual({ id: "abc" });
    // The envelope accepts it.
    expect(() =>
      alepha.codec.validate(sigilEnvelope, { errors: [report] }),
    ).not.toThrow();
    await alepha.stop();
  });

  it("carries a violation's suspects when it names no route", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();
    alepha.inject(RuntimeRulesProvider).report({
      rule: "loop.blocked",
      measured: 300,
      limit: 200,
      unit: "ms",
      coldStart: false,
      context: { inFlight: 2, suspects: "GET /api/a, job nightly" },
    });
    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    await expect.poll(() => sink.ingested.length).toBe(1);
    expect(sink.ingested[0].errors[0]).toMatchObject({
      action: "loop.blocked",
      route: "GET /api/a, job nightly",
    });
    await alepha.stop();
  });

  it("groups the stalls the process did not run through apart, with no route (#Q6938)", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();
    alepha.inject(RuntimeRulesProvider).report({
      rule: "loop.blocked",
      measured: 419,
      limit: 200,
      unit: "ms",
      coldStart: false,
      context: {
        target: "process not running",
        inFlight: 2,
        cpuMs: 0,
        stack: "none",
      },
    });
    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    await expect.poll(() => sink.ingested.length).toBe(1);
    const [error] = sink.ingested[0].errors;
    expect(error).toMatchObject({
      action: "loop.blocked process not running",
      context: { cpuMs: "0" },
    });
    expect(error.route).toBeUndefined();
    await alepha.stop();
  });

  it("formats full-table db.unbounded-read violations without '0 over 0' (#Q5491)", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();
    alepha.inject(RuntimeRulesProvider).report({
      rule: "db.unbounded-read",
      route: "/api/items",
      method: "GET",
      measured: 73,
      limit: 0,
      unit: "rows",
      coldStart: false,
      context: { op: "select", table: "items", kind: "full-table" },
    });
    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    await expect.poll(() => sink.ingested.length).toBe(1);
    expect(sink.ingested[0].errors[0]).toMatchObject({
      name: "RuntimeViolation: db.unbounded-read",
      message: "full-table read without where or limit (73 rows)",
      violation: {
        rule: "db.unbounded-read",
        measured: 73,
        limit: 0,
        unit: "rows",
        coldStart: false,
      },
    });
    await alepha.stop();
  });

  it("groups on the action, never on the stack", () => {
    const a = sigilFingerprintSource(
      "RuntimeViolation: db.slow-query",
      "Error\n    at a (x.abc123.js:1:1)",
      "db.slow-query GET /api/projects/:id select projects",
    );
    const b = sigilFingerprintSource(
      "RuntimeViolation: db.slow-query",
      "Error\n    at b (y.def456.js:9:9)",
      "db.slow-query GET /api/projects/:id select projects",
    );
    expect(a).toBe(b);
  });

  it("turns the request rules off on the sigil's own intake, with a reason", () => {
    const alepha = Alepha.create({ env: { APP_SECRET: "test-secret" } });
    const controller = alepha.inject(SigilProxyController);
    const rules = controller.ingest.route.rules as Record<
      string,
      { enabled?: boolean; reason: string }
    >;
    expect(rules["request.slow-action"]).toMatchObject({ enabled: false });
    for (const override of Object.values(rules)) {
      expect(override.reason.length).toBeGreaterThan(0);
    }
  });

  it("groups on context.target when op/table are absent and formats below-limit violations", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    alepha.inject(RuntimeRulesProvider).report({
      rule: "cache.low-hit-rate",
      measured: 4.5,
      limit: 10,
      unit: "%",
      coldStart: false,
      below: true,
      context: { target: "users:byId" },
    });

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    await expect.poll(() => sink.ingested.length).toBe(1);
    const [report] = sink.ingested[0].errors;
    expect(report).toMatchObject({
      name: "RuntimeViolation: cache.low-hit-rate",
      action: "cache.low-hit-rate users:byId",
      message: "4.5 % under the minimum of 10 %",
    });
    // Non-allowlisted `target` stays out of transmitted context while still grouping.
    expect(report.context).toBeUndefined();

    await alepha.stop();
  });
});
