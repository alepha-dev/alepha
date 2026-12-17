import {
  Alepha,
  RuntimeRulesProvider,
  type RuntimeUnit,
  RuntimeViolationRecorder,
} from "alepha";
import { describe, it } from "vitest";

describe("Alepha.isWorkerd", () => {
  it("returns false on Node/Bun and stays distinct from Vercel serverless", ({
    expect,
  }) => {
    const plain = Alepha.create();
    expect(plain.isWorkerd()).toBe(false);
    expect(plain.isServerless()).toBe(false);

    const vercel = Alepha.create({ env: { VERCEL_REGION: "cdg1" } });
    expect(vercel.isWorkerd()).toBe(false);
    expect(vercel.isServerless()).toBe(true);
  });

  it("detects globalThis.Cloudflare and Cloudflare-Workers userAgent", ({
    expect,
  }) => {
    const scope = globalThis as {
      Cloudflare?: unknown;
      navigator?: { userAgent?: string };
    };
    const prevCloudflare = scope.Cloudflare;
    const prevNavDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "navigator",
    );

    try {
      scope.Cloudflare = {};
      const a = Alepha.create();
      expect(a.isWorkerd()).toBe(true);
      expect(a.isServerless()).toBe(true);

      delete scope.Cloudflare;
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { userAgent: "Cloudflare-Workers" },
      });
      const b = Alepha.create();
      expect(b.isWorkerd()).toBe(true);
      expect(b.isServerless()).toBe(true);
    } finally {
      if (prevCloudflare === undefined) {
        delete scope.Cloudflare;
      } else {
        scope.Cloudflare = prevCloudflare;
      }
      if (prevNavDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavDesc);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });
});

describe("RuntimeRulesProvider", () => {
  it("matches exclude patterns on page units as well as request units", ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(RuntimeRulesProvider);
    const options = {
      enabled: true,
      limit: 100,
      exclude: ["/admin/*", "/health"],
    };

    const excludedPage = rules.createUnit({
      kind: "page",
      route: "/admin/users",
    });
    const excludedExact = rules.createUnit({
      kind: "page",
      route: "/health",
    });
    const normalPage = rules.createUnit({
      kind: "page",
      route: "/projects/:id",
    });

    expect(rules.limitOf("ui.slow-interaction", options, excludedPage)).toBe(
      undefined,
    );
    expect(rules.limitOf("ui.slow-interaction", options, excludedExact)).toBe(
      undefined,
    );
    expect(rules.limitOf("ui.slow-interaction", options, normalPage)).toBe(100);
  });

  it("honors ignoreColdStart even during warmup or vite dev", ({ expect }) => {
    const alepha = Alepha.create({ env: { VITE_ALEPHA_DEV: "true" } });
    const rules = alepha.inject(RuntimeRulesProvider);
    const recorder = alepha.inject(RuntimeViolationRecorder);

    const pageUnit = rules.createUnit({
      kind: "page",
      route: "/projects/:id",
    });
    expect(pageUnit.coldStart).toBe(true);

    const options = {
      enabled: true,
      limit: 200,
      coldStartLimit: 1000,
    };

    // Without ignoreColdStart, vite dev suppresses cold-start violations.
    expect(
      rules.judge({
        rule: "ui.slow-interaction",
        options,
        measured: 300,
        unit: "ms",
        runtimeUnit: pageUnit,
      }),
    ).toBeUndefined();

    // With ignoreColdStart, limit is applied immediately and coldStart is false.
    const violation = rules.judge({
      rule: "ui.slow-interaction",
      options,
      measured: 300,
      unit: "ms",
      runtimeUnit: pageUnit,
      ignoreColdStart: true,
    });
    expect(violation).toMatchObject({
      rule: "ui.slow-interaction",
      route: "/projects/:id",
      measured: 300,
      limit: 200,
      coldStart: false,
    });
    expect(recorder.expectOne("ui.slow-interaction")).toBe(violation);
  });

  it("supports lower-bound (below) judging and formats warn logs", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(RuntimeRulesProvider);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();

    const options = { enabled: true, limit: 10 };

    // At or above minimum -> no violation
    expect(
      rules.judge({
        rule: "cache.low-hit-rate",
        options,
        measured: 10,
        unit: "%",
        below: true,
      }),
    ).toBeUndefined();
    expect(
      rules.judge({
        rule: "cache.low-hit-rate",
        options,
        measured: 42,
        unit: "%",
        below: true,
      }),
    ).toBeUndefined();

    // Below minimum -> violation with below: true
    const violation = rules.judge({
      rule: "cache.low-hit-rate",
      options,
      measured: 4.5,
      unit: "%",
      below: true,
      context: { target: "users" },
    });
    expect(violation).toMatchObject({
      rule: "cache.low-hit-rate",
      measured: 4.5,
      limit: 10,
      unit: "%",
      below: true,
      context: { target: "users" },
    });
    expect(recorder.expectOne("cache.low-hit-rate").below).toBe(true);
    expect(() => recorder.expectNone("cache.low-hit-rate")).toThrow(
      /4\.5 % under 10/,
    );
    await alepha.stop();
  });

  it("tracks per-unit subrequests via recordSubrequest and invokes onUnitEnd once", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(RuntimeRulesProvider);
    await alepha.start();

    // Outside a unit, recordSubrequest is a safe no-op.
    rules.recordSubrequest("http");
    expect(rules.getSubrequests()).toBeUndefined();

    const ended: Array<{
      route: string;
      counts: ReturnType<RuntimeRulesProvider["getSubrequests"]>;
    }> = [];
    const unsubscribe = rules.onUnitEnd((unit: RuntimeUnit) => {
      ended.push({
        route: unit.route,
        counts: rules.getSubrequests(unit),
      });
    });

    await rules.runUnit({ kind: "job", route: "sync" }, async () => {
      rules.recordSubrequest("http");
      rules.recordSubrequest("http", 2);
      rules.recordSubrequest("kv");
      rules.recordSubrequest("d1", 0);
      expect(rules.getSubrequests()).toEqual({
        total: 4,
        byKind: { http: 3, kv: 1 },
      });
    });

    expect(ended).toEqual([
      {
        route: "sync",
        counts: { total: 4, byKind: { http: 3, kv: 1 } },
      },
    ]);

    unsubscribe();

    // Calling endUnit twice on the same unit runs listeners only once.
    let calls = 0;
    rules.onUnitEnd(() => {
      calls += 1;
    });
    const manual = rules.createUnit({ kind: "request", route: "/x" });
    rules.endUnit(manual);
    rules.endUnit(manual);
    expect(calls).toBe(1);

    await alepha.stop();
  });
});
