// @vitest-environment happy-dom
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { HttpClient, MemoryHttpClient } from "alepha/server";
import { BatchCollector } from "alepha/server/links";
import { describe, it } from "vitest";

import {
  $page,
  AlephaReactRouter,
  ReactPageProvider,
  ReactRuntimeRules,
  type ReactRouterState,
  reactRulesOptions,
} from "../index.browser.ts";

class FakeClockRules extends RuntimeRulesProvider {
  public clockMs = 5_000;

  public override now(): number {
    return this.clockMs;
  }
}

const makeRouterState = (
  match: string,
  pathname: string,
  rules?: Record<string, any>,
): ReactRouterState =>
  ({
    url: new URL(`http://localhost${pathname}`),
    name: match,
    params: {},
    query: {},
    layers: [
      {
        route: {
          name: match,
          path: match,
          match,
          ...(rules ? { rules } : {}),
        },
      },
    ],
  }) as unknown as ReactRouterState;

describe("ui.repeated-action (ReactRuntimeRules)", () => {
  it("flags >6 direct $action calls in 2s grouped by route pattern and action template (no concrete params/query) with ignoreColdStart", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
    alepha.with({ provide: HttpClient, use: MemoryHttpClient });
    alepha.with(AlephaReactRouter);

    const http = alepha.inject(HttpClient) as MemoryHttpClient;
    http.on("GET", "http://localhost/api/items/*", () => ({
      status: 200,
      body: { ok: true },
    }));

    const recorder = alepha.inject(RuntimeViolationRecorder);
    const rules = alepha.inject(RuntimeRulesProvider) as FakeClockRules;
    // Cold start is ON: ui.repeated-action must still fire (ignoreColdStart: true).
    rules.options.coldStart = true;
    alepha.inject(ReactRuntimeRules);

    await alepha.start();
    alepha.store.set(
      "alepha.react.router.state",
      makeRouterState("/projects/:slug/board", "/projects/secret-tenant/board"),
    );

    try {
      // 6 calls are within default limit (6).
      for (let i = 1; i <= 6; i++) {
        await http.fetchAction({
          host: "http://localhost",
          action: { method: "GET", path: "/api/items/:id" },
          config: {
            params: { id: `user-secret-${i}` },
            query: { token: `tok-${i}` },
          },
        });
      }
      expect(recorder.of("ui.repeated-action")).toHaveLength(0);

      // 7th call within 2s trips ui.repeated-action!
      await http.fetchAction({
        host: "http://localhost",
        action: { method: "GET", path: "/api/items/:id" },
        config: {
          params: { id: "user-secret-7" },
          query: { token: "tok-7" },
        },
      });

      const violations = recorder.of("ui.repeated-action");
      expect(violations).toHaveLength(1);
      expect(violations[0]?.measured).toBe(7);
      expect(violations[0]?.limit).toBe(6);
      expect(violations[0]?.route).toBe("/projects/:slug/board");
      expect(violations[0]?.context?.action).toBe(
        "ui.repeated-action /projects/:slug/board GET /api/items/:id",
      );
      // Verify zero concrete IDs, tenant slugs, or query values leak!
      const serialized = JSON.stringify(violations[0]);
      expect(serialized).not.toContain("secret-tenant");
      expect(serialized).not.toContain("user-secret");
      expect(serialized).not.toContain("tok-");
    } finally {
      await alepha.stop();
    }
  });

  it("catches batched calls via BatchCollector before dedupe() collapses identical payloads", async ({
    expect,
  }) => {
    class FakeBatchHttpClient extends HttpClient {
      protected override async transport(): Promise<Response> {
        return new Response(
          JSON.stringify([{ status: 200, body: { ok: true } }]),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
    }

    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
    alepha.with({ provide: HttpClient, use: FakeBatchHttpClient });
    alepha.with(AlephaReactRouter);

    const recorder = alepha.inject(RuntimeViolationRecorder);
    const collector = alepha.inject(BatchCollector);
    alepha.inject(ReactRuntimeRules);

    await alepha.start();
    alepha.store.set(
      "alepha.react.router.state",
      makeRouterState("/dashboard", "/dashboard"),
    );
    try {
      // 7 identical calls queued in the same tick -> BatchCollector dedupes them
      // to 1 entry on the wire, but client:request:before fires for all 7 first!
      const promises = Array.from({ length: 7 }, () =>
        collector.add({
          action: "getStats",
          route: { method: "GET", path: "/api/stats" } as any,
          params: {},
          query: {},
          directCall: async () => ({ ok: true }),
        }),
      );
      await Promise.all(promises);

      const violations = recorder.of("ui.repeated-action");
      expect(violations).toHaveLength(1);
      expect(violations[0]?.measured).toBe(7);
      expect(violations[0]?.route).toBe("/dashboard");
      expect(violations[0]?.context?.action).toBe(
        "ui.repeated-action /dashboard GET /api/stats",
      );
    } finally {
      await alepha.stop();
    }
  });

  it("expires calls outside windowMs and resets the rolling window on route navigation", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
    alepha.with({ provide: HttpClient, use: MemoryHttpClient });
    alepha.with(AlephaReactRouter);

    const http = alepha.inject(HttpClient) as MemoryHttpClient;
    http.on("GET", "http://localhost/api/feed", () => ({
      status: 200,
      body: [],
    }));

    const clock = alepha.inject(RuntimeRulesProvider) as FakeClockRules;
    const recorder = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(ReactRuntimeRules);
    const stateA = makeRouterState("/feed", "/feed");
    const stateB = makeRouterState("/settings", "/settings");
    await alepha.start();
    alepha.store.set("alepha.react.router.state", stateA);
    try {
      // 4 calls at t=5000
      for (let i = 0; i < 4; i++) {
        await http.fetchAction({
          host: "http://localhost",
          action: { method: "GET", path: "/api/feed" },
        });
      }
      // Advance past windowMs (2000ms) -> old 4 calls expire!
      clock.clockMs += 2500;
      for (let i = 0; i < 4; i++) {
        await http.fetchAction({
          host: "http://localhost",
          action: { method: "GET", path: "/api/feed" },
        });
      }
      expect(recorder.of("ui.repeated-action")).toHaveLength(0);

      // Navigate away and back -> resets rolling window!
      await alepha.events.emit("react:transition:begin", {
        previous: stateA,
        state: stateB,
      });
      alepha.store.set("alepha.react.router.state", stateA);

      for (let i = 0; i < 6; i++) {
        await http.fetchAction({
          host: "http://localhost",
          action: { method: "GET", path: "/api/feed" },
        });
      }
      expect(recorder.of("ui.repeated-action")).toHaveLength(0);
    } finally {
      await alepha.stop();
    }
  });

  it("honors $page.rules and per-call ClientRequestOptions.rules opt-out and enforces non-empty reason", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
    alepha.with({ provide: HttpClient, use: MemoryHttpClient });
    alepha.with(AlephaReactRouter);

    const http = alepha.inject(HttpClient) as MemoryHttpClient;
    http.on("GET", "http://localhost/api/poll", () => ({
      status: 200,
      body: { ok: true },
    }));

    const recorder = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(ReactRuntimeRules);
    alepha.store.get(reactRulesOptions);

    await alepha.start();
    try {
      // 1. $page.rules opt-out suppresses violations on that route.
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/live", "/live", {
          "ui.repeated-action": {
            enabled: false,
            reason: "Live dashboard polls multiple independent widgets",
          },
        }),
      );
      for (let i = 0; i < 8; i++) {
        await http.fetchAction({
          host: "http://localhost",
          action: { method: "GET", path: "/api/poll" },
        });
      }
      expect(recorder.of("ui.repeated-action")).toHaveLength(0);

      // 2. Per-call ClientRequestOptions.rules opt-out suppresses violations.
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/normal", "/normal"),
      );
      for (let i = 0; i < 8; i++) {
        await http.fetchAction({
          host: "http://localhost",
          action: { method: "GET", path: "/api/poll" },
          options: {
            rules: {
              "ui.repeated-action": {
                enabled: false,
                reason: "Deliberate polling widget",
              },
            },
          },
        });
      }
      expect(recorder.of("ui.repeated-action")).toHaveLength(0);

      // A single regular call after opted-out calls on the same route/action
      // must NOT trip the limit (opted-out calls don't pollute the window).
      await http.fetchAction({
        host: "http://localhost",
        action: { method: "GET", path: "/api/poll" },
      });
      expect(recorder.of("ui.repeated-action")).toHaveLength(0);

      // 3. Per-call opt-out WITHOUT reason throws!
      await expect(
        http.fetchAction({
          host: "http://localhost",
          action: { method: "GET", path: "/api/poll" },
          options: {
            rules: {
              "ui.repeated-action": {
                enabled: false,
                reason: "",
              },
            },
          },
        }),
      ).rejects.toThrow(/reason/i);
    } finally {
      await alepha.stop();
    }

    // 4. Browser-side $page registration also validates $page.rules reason!
    class BadPage {
      bad = $page({
        path: "/bad",
        rules: {
          "ui.repeated-action": {
            enabled: false,
            reason: "   ",
          },
        },
        component: () => null,
      });
    }
    const badAlepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    badAlepha.with(AlephaReactRouter);
    badAlepha.with(BadPage);
    badAlepha.inject(ReactPageProvider);
    await expect(badAlepha.start()).rejects.toThrow(/reason/i);
  });
});
