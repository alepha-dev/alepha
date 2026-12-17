import { ReadableStream } from "node:stream/web";

import {
  $hook,
  $inject,
  Alepha,
  RuntimeRulesProvider,
  type RuntimeUnit,
  RuntimeViolationRecorder,
} from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import {
  $action,
  $route,
  ServerProvider,
  ServerRouterProvider,
} from "alepha/server";
import { describe, it } from "vitest";

// #Q5304: the machinery of the runtime rules (#E215).

declare module "alepha" {
  interface RuntimeRules {
    "spec.rule": true;
  }
}

const RULE = {
  enabled: true,
  limit: 10,
  coldStartLimit: 100,
};

class Ends {
  public readonly ends: Array<{
    route: string;
    status: number;
    outcome: string;
    bytes?: number;
    streamed: boolean;
    unit: RuntimeUnit;
  }> = [];

  protected readonly onEnd = $hook({
    on: "server:response:end",
    handler: ({ route, status, outcome, bytes, streamed, unit }) => {
      this.ends.push({
        route: route.path,
        status,
        outcome,
        bytes,
        streamed,
        unit,
      });
    },
  });
}

class Api {
  router = $inject(ServerRouterProvider);
  rules = $inject(RuntimeRulesProvider);
  inFlightDuringHandler = 0;
  unitDuringHandler?: RuntimeUnit;

  hello = $action({
    method: "GET",
    path: "/hello",
    handler: () => {
      this.inFlightDuringHandler = this.router.inFlightRequests().size;
      this.unitDuringHandler = this.rules.currentUnit();
      return "hello";
    },
  });

  wide = $action({
    method: "GET",
    path: "/wide",
    rules: {
      "spec.rule": { limit: 1000, reason: "spec: a wider limit" },
    },
    handler: () => {
      this.judge(500);
      return "ok";
    },
  });

  off = $action({
    method: "GET",
    path: "/off",
    rules: {
      "spec.rule": { enabled: false, reason: "spec: turned off" },
    },
    handler: () => {
      this.judge(500);
      return "ok";
    },
  });

  judged = $action({
    method: "GET",
    path: "/judged",
    handler: () => {
      this.judge(50);
      return "ok";
    },
  });

  quiet = $action({
    method: "GET",
    path: "/quiet",
    silent: true,
    handler: () => {
      this.judge(500);
      return "ok";
    },
  });

  stream = $route({
    method: "GET",
    path: "/stream",
    handler: () =>
      // The web stream the router wraps; the route's body type is narrower.
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("abc"));
          controller.enqueue(new TextEncoder().encode("def"));
          controller.close();
        },
      }) as never,
  });

  protected judge(measured: number) {
    this.rules.judge({
      rule: "spec.rule",
      options: RULE,
      measured,
      unit: "ms",
      context: { kind: "spec" },
    });
  }
}

const boot = async () => {
  const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
    .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
    .with(Ends)
    .with(Api);
  const violations = alepha.inject(RuntimeViolationRecorder);
  await alepha.start();
  const hostname = alepha.inject(ServerProvider).hostname;
  return {
    alepha,
    hostname,
    violations,
    api: alepha.inject(Api),
    ends: alepha.inject(Ends).ends,
    warnings: () =>
      alepha
        .inject(MemoryDestinationProvider)
        .logs.filter((log) => log.level === "WARN")
        .map((log) => log.message),
  };
};

describe("runtime rules", () => {
  describe("server:response:end", () => {
    it("fires once for a buffered body, with its size", async ({ expect }) => {
      const { alepha, hostname, ends, api } = await boot();
      expect(await (await fetch(`${hostname}/api/hello`)).text()).toBe("hello");
      expect(ends).toHaveLength(1);
      expect(ends[0]).toMatchObject({
        route: "/api/hello",
        status: 200,
        outcome: "sent",
        bytes: 5,
        streamed: false,
      });
      expect(api.inFlightDuringHandler).toBe(1);
      expect(api.unitDuringHandler).toBe(ends[0].unit);
      expect(alepha.inject(ServerRouterProvider).inFlightRequests().size).toBe(
        0,
      );
      await alepha.stop();
    });

    it("fires at the end of a stream, counting its bytes", async ({
      expect,
    }) => {
      const { alepha, hostname, ends } = await boot();
      const response = await fetch(`${hostname}/stream`, {
        headers: { "accept-encoding": "identity" },
      });
      expect(await response.text()).toBe("abcdef");
      await expect.poll(() => ends.length).toBe(1);
      expect(ends[0]).toMatchObject({
        route: "/stream",
        outcome: "sent",
        bytes: 6,
        streamed: true,
      });
      await alepha.stop();
    });
  });

  describe("server:response:end, edge cases", () => {
    it("ends a HEAD request's dropped stream as sent", async ({ expect }) => {
      const { alepha, hostname, ends } = await boot();
      const response = await fetch(`${hostname}/stream`, { method: "HEAD" });
      expect(response.status).toBe(200);
      await expect.poll(() => ends.length).toBe(1);
      expect(ends[0]).toMatchObject({ outcome: "sent", streamed: false });
      expect(alepha.inject(ServerRouterProvider).inFlightRequests().size).toBe(
        0,
      );
      await alepha.stop();
    });
  });

  describe("judging", () => {
    it("judges a route's first hit against the cold-start limit", async ({
      expect,
    }) => {
      const { alepha, hostname, violations } = await boot();
      await fetch(`${hostname}/api/judged`);
      violations.expectNone("spec.rule");
      await fetch(`${hostname}/api/judged`);
      const violation = violations.expectOne("spec.rule");
      expect(violation).toMatchObject({
        rule: "spec.rule",
        route: "/api/judged",
        method: "GET",
        measured: 50,
        limit: 10,
        unit: "ms",
        coldStart: false,
        context: { kind: "spec" },
      });
      await alepha.stop();
    });

    it("applies a primitive's override, and leaves silent routes alone", async ({
      expect,
    }) => {
      const { alepha, hostname, violations } = await boot();
      alepha.inject(RuntimeRulesProvider).options.coldStart = false;
      await fetch(`${hostname}/api/wide`);
      await fetch(`${hostname}/api/off`);
      await fetch(`${hostname}/api/quiet`);
      expect(violations.violations).toEqual([]);
      await alepha.stop();
    });

    it("logs one warning per rule and route, and fires on every occurrence", async ({
      expect,
    }) => {
      const { alepha, hostname, violations, warnings } = await boot();
      alepha.inject(RuntimeRulesProvider).options.coldStart = false;
      await fetch(`${hostname}/api/judged`);
      await fetch(`${hostname}/api/judged`);
      expect(violations.of("spec.rule")).toHaveLength(2);
      expect(
        warnings().filter((message) => message.includes("spec.rule")),
      ).toHaveLength(1);
      await alepha.stop();
    });

    it("times with the real clock, which travel() does not move", async ({
      expect,
    }) => {
      const { alepha } = await boot();
      const rules = alepha.inject(RuntimeRulesProvider);
      const before = rules.now();
      await alepha.inject(DateTimeProvider).travel(60_000);
      expect(rules.now() - before).toBeLessThan(10_000);
      await alepha.stop();
    });

    it("sets coldStart only when coldStartLimit applies and not overridden (#Q5491)", async ({
      expect,
    }) => {
      const { alepha, violations } = await boot();
      const rules = alepha.inject(RuntimeRulesProvider);

      // Rule with coldStartLimit on a cold unit -> coldStart: true.
      await rules.runUnit({ kind: "request", route: "/api/cold-with" }, () => {
        rules.judge({
          rule: "spec.rule",
          options: { enabled: true, limit: 10, coldStartLimit: 100 },
          measured: 150,
          unit: "ms",
        });
      });
      // Rule without coldStartLimit on a cold unit -> coldStart: false.
      await rules.runUnit(
        { kind: "request", route: "/api/cold-without" },
        () => {
          rules.judge({
            rule: "spec.rule",
            options: { enabled: true, limit: 10 },
            measured: 150,
            unit: "ms",
          });
        },
      );
      // Rule with coldStartLimit overridden by a per-route limit -> coldStart: false.
      await rules.runUnit(
        {
          kind: "request",
          route: "/api/cold-overridden",
          overrides: {
            "spec.rule": { limit: 50, reason: "spec override" },
          },
        },
        () => {
          rules.judge({
            rule: "spec.rule",
            options: { enabled: true, limit: 10, coldStartLimit: 100 },
            measured: 150,
            unit: "ms",
          });
        },
      );

      const recorded = violations.of("spec.rule");
      expect(recorded).toHaveLength(3);
      expect(recorded[0]).toMatchObject({
        route: "/api/cold-with",
        limit: 100,
        coldStart: true,
      });
      expect(recorded[1]).toMatchObject({
        route: "/api/cold-without",
        limit: 10,
        coldStart: false,
      });
      expect(recorded[2]).toMatchObject({
        route: "/api/cold-overridden",
        limit: 50,
        coldStart: false,
      });
      await alepha.stop();
    });

    it("formats full-table db.unbounded-read warnings cleanly (#Q5491)", async ({
      expect,
    }) => {
      const { alepha, warnings } = await boot();
      const rules = alepha.inject(RuntimeRulesProvider);
      rules.report({
        rule: "db.unbounded-read",
        route: "/api/items",
        method: "GET",
        measured: 0,
        limit: 0,
        unit: "rows",
        coldStart: false,
        context: { op: "select", table: "items", kind: "full-table" },
      });
      const warn = warnings().find((message) =>
        message.includes("db.unbounded-read"),
      );
      expect(warn).toBe(
        "Runtime rule db.unbounded-read: full-table read without where or limit (0 rows)",
      );
      await alepha.stop();
    });
  });

  describe("overrides", () => {
    it("refuses an override without a reason", ({ expect }) => {
      class Bad {
        bad = $action({
          method: "GET",
          path: "/bad",
          rules: { "spec.rule": { limit: 1 } as never },
          handler: () => "ok",
        });
      }
      expect(() =>
        Alepha.create({ env: { SERVER_PORT: 0 } }).with(Bad),
      ).toThrow(/has no reason/);
    });
  });
});
