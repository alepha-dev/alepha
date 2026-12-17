// @vitest-environment happy-dom
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { WebVitalsCollector, type WebVital } from "alepha/vitals";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  AlephaReactRouter,
  isHydrationMismatchError,
  ReactRuntimeRules,
  type ReactRouterState,
  reactRulesOptions,
} from "../index.browser.ts";

type ObserverCallback = (list: { getEntries: () => any[] }) => void;

class FakePerformanceObserver {
  public static supportedEntryTypes = [
    "paint",
    "largest-contentful-paint",
    "layout-shift",
    "event",
    "navigation",
  ];
  public static instances: Array<{
    type?: string;
    cb: ObserverCallback;
    disconnected: boolean;
  }> = [];

  protected entry: {
    type?: string;
    cb: ObserverCallback;
    disconnected: boolean;
  };

  constructor(cb: ObserverCallback) {
    this.entry = { cb, disconnected: false };
    FakePerformanceObserver.instances.push(this.entry);
  }

  public observe(options: { type?: string }): void {
    this.entry.type = options.type;
  }

  public disconnect(): void {
    this.entry.disconnected = true;
  }

  public static emit(type: string, entries: any[]): void {
    for (const inst of FakePerformanceObserver.instances) {
      if (!inst.disconnected && inst.type === type) {
        inst.cb({ getEntries: () => entries });
      }
    }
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

describe("ui.slow-interaction, ui.layout-shift, and ui.hydration-mismatch", () => {
  const originalPO = globalThis.PerformanceObserver;

  beforeEach(() => {
    FakePerformanceObserver.instances = [];
    (globalThis as any).PerformanceObserver = FakePerformanceObserver;
  });

  afterEach(() => {
    (globalThis as any).PerformanceObserver = originalPO;
  });

  it("emits ui.slow-interaction (>500ms) with route pattern and safe target metadata only (zero PII), deduped per page load", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaReactRouter);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = true;
    alepha.inject(ReactRuntimeRules);
    alepha.store.get(reactRulesOptions);

    await alepha.start();
    try {
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState(
          "/projects/:slug/issues",
          "/projects/secret-org/issues",
        ),
      );

      const input = document.createElement("input");
      input.setAttribute("data-testid", "issue-filter");
      input.setAttribute("aria-label", "Private secret label");
      input.setAttribute("id", "user-42-secret-id");
      input.value = "sensitive-user-input@example.com";
      input.textContent = "Private text content";

      // Fast/moderate interaction (<= 500ms) does not fire.
      FakePerformanceObserver.emit("event", [
        { name: "click", duration: 240, interactionId: 1, target: input },
      ]);
      expect(recorder.of("ui.slow-interaction")).toHaveLength(0);

      // Slow interaction (> 500ms) fires immediately with safe metadata only.
      FakePerformanceObserver.emit("event", [
        { name: "click", duration: 640, interactionId: 2, target: input },
      ]);
      // Second slow interaction on the same route pattern is deduped per page load.
      FakePerformanceObserver.emit("event", [
        { name: "keydown", duration: 780, interactionId: 3, target: input },
      ]);

      const violations = recorder.of("ui.slow-interaction");
      expect(violations).toHaveLength(1);
      expect(violations[0]?.measured).toBe(640);
      expect(violations[0]?.limit).toBe(500);
      expect(violations[0]?.unit).toBe("ms");
      expect(violations[0]?.route).toBe("/projects/:slug/issues");
      expect(violations[0]?.context?.target).toBe(
        'input[data-testid="issue-filter"]',
      );
      expect(violations[0]?.context?.eventType).toBe("click");

      // Zero PII or concrete pathname leakage!
      const serialized = JSON.stringify(violations[0]);
      expect(serialized).not.toContain("secret-org");
      expect(serialized).not.toContain("sensitive-user-input");
      expect(serialized).not.toContain("Private secret label");
      expect(serialized).not.toContain("Private text content");
      expect(serialized).not.toContain("user-42-secret-id");

      // Different route pattern with ARIA role (no data-testid) reports separately.
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/settings", "/settings"),
      );
      const tab = document.createElement("div");
      tab.setAttribute("role", "tab");
      tab.textContent = "Secret Tab Text";
      FakePerformanceObserver.emit("event", [
        { name: "pointerdown", duration: 560, interactionId: 4, target: tab },
      ]);
      expect(recorder.of("ui.slow-interaction")).toHaveLength(2);
      expect(recorder.of("ui.slow-interaction")[1]?.context?.target).toBe(
        'div[role="tab"]',
      );
    } finally {
      await alepha.stop();
    }
  });

  it("emits ui.layout-shift (>0.25) live on CLS accumulation while preserving WebVitalsCollector sink behavior", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaReactRouter);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(ReactRuntimeRules);

    await alepha.start();
    try {
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/catalog/:category", "/catalog/shoes-123"),
      );

      // Shifts with hadRecentInput are ignored; sub-threshold shift does not fire.
      FakePerformanceObserver.emit("layout-shift", [
        { value: 0.4, hadRecentInput: true },
        { value: 0.15, hadRecentInput: false },
      ]);
      expect(recorder.of("ui.layout-shift")).toHaveLength(0);

      // Cumulative CLS crosses 0.25 (0.15 + 0.16 = 0.31) -> fires!
      FakePerformanceObserver.emit("layout-shift", [
        { value: 0.16, hadRecentInput: false },
      ]);
      // Further shifts on the same route pattern are deduped per page load.
      FakePerformanceObserver.emit("layout-shift", [
        { value: 0.2, hadRecentInput: false },
      ]);

      const violations = recorder.of("ui.layout-shift");
      expect(violations).toHaveLength(1);
      expect(violations[0]?.measured).toBe(0.31);
      expect(violations[0]?.limit).toBe(0.25);
      expect(violations[0]?.unit).toBe("score");
      expect(violations[0]?.route).toBe("/catalog/:category");
      expect(JSON.stringify(violations[0])).not.toContain("shoes-123");
    } finally {
      await alepha.stop();
    }

    // Verify existing WebVitalsCollector sink still receives finalized vitals.
    const finalized: WebVital[] = [];
    const collector = new WebVitalsCollector(
      (v) => finalized.push(v),
      undefined,
      () => "/home",
    );
    collector.observe();
    FakePerformanceObserver.emit("layout-shift", [
      { value: 0.12, hadRecentInput: false },
    ]);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(finalized.some((v) => v.metric === "cls" && v.value === 0.12)).toBe(
      true,
    );
    collector.disconnect();
  });

  it("emits ui.hydration-mismatch for React #418/#422/#423/#425 and dev messages using live router state, deduped per route", async ({
    expect,
  }) => {
    expect(
      isHydrationMismatchError(new Error("Minified React error #418; ...")),
    ).toBe(true);
    expect(
      isHydrationMismatchError(new Error("https://react.dev/errors/422")),
    ).toBe(true);
    expect(
      isHydrationMismatchError(new Error("Minified React error #423")),
    ).toBe(true);
    expect(
      isHydrationMismatchError(new Error("Minified React error #425")),
    ).toBe(true);
    expect(
      isHydrationMismatchError(
        new Error("Text content does not match server-rendered HTML."),
      ),
    ).toBe(true);
    expect(isHydrationMismatchError(new Error("Network timeout"))).toBe(false);

    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaReactRouter);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(ReactRuntimeRules);

    await alepha.start();
    try {
      const initialBootState = makeRouterState("/", "/");
      const liveState = makeRouterState(
        "/users/:id/profile",
        "/users/private-user-99/profile",
      );
      alepha.store.set("alepha.react.router.state", liveState);

      // Non-hydration recoverable error does not emit ui.hydration-mismatch.
      await alepha.events.emit("react:render:recovered", {
        error: new Error("Suspense boundary retry failed"),
        state: initialBootState,
      });
      expect(recorder.of("ui.hydration-mismatch")).toHaveLength(0);

      // Hydration mismatch emitted even with stale ev.state attributes to LIVE router state!
      await alepha.events.emit("react:render:recovered", {
        error: new Error(
          "Minified React error #418; visit https://react.dev/errors/418",
        ),
        state: initialBootState,
      });
      // Repeated mismatch on same route pattern is deduped per page load.
      await alepha.events.emit("react:render:recovered", {
        error: new Error("Hydration failed because the UI did not match."),
        state: initialBootState,
      });

      const violations = recorder.of("ui.hydration-mismatch");
      expect(violations).toHaveLength(1);
      expect(violations[0]?.measured).toBe(1);
      expect(violations[0]?.limit).toBe(0);
      expect(violations[0]?.route).toBe("/users/:id/profile");
      expect(violations[0]?.context?.action).toBe(
        "ui.hydration-mismatch /users/:id/profile",
      );
      expect(JSON.stringify(violations[0])).not.toContain("private-user-99");
    } finally {
      await alepha.stop();
    }
  });
});
