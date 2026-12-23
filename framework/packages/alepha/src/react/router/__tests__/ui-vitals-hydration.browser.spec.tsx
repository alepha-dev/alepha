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
      expect(violations[0]?.context?.action).toBe(
        'ui.slow-interaction /projects/:slug/issues click input[data-testid="issue-filter"]',
      );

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
      expect(recorder.of("ui.slow-interaction")[1]?.context?.action).toBe(
        'ui.slow-interaction /settings pointerdown div[role="tab"]',
      );
    } finally {
      await alepha.stop();
    }
  });

  it("resolves nearest safe ancestor for unlabelled child nodes and omits duplicate routePattern when target is absent", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaReactRouter);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(ReactRuntimeRules);

    await alepha.start();
    const nodes: HTMLElement[] = [];
    try {
      // 1. SVG path inside a button with data-testid resolves to the button (zero PII).
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/items/:id", "/items/secret-42"),
      );
      const saveBtn = document.createElement("button");
      saveBtn.setAttribute("data-testid", "save-btn");
      saveBtn.setAttribute("aria-label", "Secret Save Label");
      saveBtn.setAttribute("id", "private-btn-id");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      svg.appendChild(path);
      saveBtn.appendChild(svg);
      document.body.appendChild(saveBtn);
      nodes.push(saveBtn);

      FakePerformanceObserver.emit("event", [
        { name: "click", duration: 610, interactionId: 10, target: path },
      ]);

      // 2. Unlabelled span inside plain interactive button resolves to "button".
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/items/:id/edit", "/items/secret-42/edit"),
      );
      const plainBtn = document.createElement("button");
      const btnSpan = document.createElement("span");
      btnSpan.textContent = "Private Button Text";
      plainBtn.appendChild(btnSpan);
      document.body.appendChild(plainBtn);
      nodes.push(plainBtn);

      FakePerformanceObserver.emit("event", [
        { name: "click", duration: 580, interactionId: 11, target: btnSpan },
      ]);

      // 3. Unlabelled span inside ancestor with ARIA role resolves to that role.
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/items/:id/menu", "/items/secret-42/menu"),
      );
      const menuItem = document.createElement("div");
      menuItem.setAttribute("role", "menuitem");
      menuItem.setAttribute("aria-label", "Private Menu Action");
      const menuSpan = document.createElement("span");
      menuSpan.textContent = "Delete Secret";
      menuItem.appendChild(menuSpan);
      document.body.appendChild(menuItem);
      nodes.push(menuItem);

      FakePerformanceObserver.emit("event", [
        {
          name: "pointerdown",
          duration: 540,
          interactionId: 12,
          target: menuSpan,
        },
      ]);

      // 4. Unlabelled span with no labelled or interactive ancestor falls back to "span".
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/items/:id/plain", "/items/secret-42/plain"),
      );
      const wrapper = document.createElement("div");
      const plainSpan = document.createElement("span");
      plainSpan.textContent = "Just Text";
      wrapper.appendChild(plainSpan);
      document.body.appendChild(wrapper);
      nodes.push(wrapper);

      FakePerformanceObserver.emit("event", [
        { name: "click", duration: 530, interactionId: 13, target: plainSpan },
      ]);

      // 5. Missing target does not duplicate routePattern in context.action.
      alepha.store.set(
        "alepha.react.router.state",
        makeRouterState("/empty", "/empty"),
      );
      FakePerformanceObserver.emit("event", [
        { name: "keydown", duration: 520, interactionId: 14, target: null },
      ]);

      const violations = recorder.of("ui.slow-interaction");
      expect(violations).toHaveLength(5);

      expect(violations[0]?.context?.target).toBe(
        'button[data-testid="save-btn"]',
      );
      expect(violations[0]?.context?.action).toBe(
        'ui.slow-interaction /items/:id click button[data-testid="save-btn"]',
      );

      expect(violations[1]?.context?.target).toBe("button");
      expect(violations[1]?.context?.action).toBe(
        "ui.slow-interaction /items/:id/edit click button",
      );

      expect(violations[2]?.context?.target).toBe('div[role="menuitem"]');
      expect(violations[2]?.context?.action).toBe(
        'ui.slow-interaction /items/:id/menu pointerdown div[role="menuitem"]',
      );

      expect(violations[3]?.context?.target).toBe("span");
      expect(violations[3]?.context?.action).toBe(
        "ui.slow-interaction /items/:id/plain click span",
      );

      expect(violations[4]?.context?.target).toBe("/empty");
      expect(violations[4]?.context?.action).toBe(
        "ui.slow-interaction /empty keydown",
      );

      const serialized = JSON.stringify(violations);
      expect(serialized).not.toContain("secret-42");
      expect(serialized).not.toContain("Secret Save Label");
      expect(serialized).not.toContain("private-btn-id");
      expect(serialized).not.toContain("Private Button Text");
      expect(serialized).not.toContain("Private Menu Action");
      expect(serialized).not.toContain("Delete Secret");
      expect(serialized).not.toContain("Just Text");
    } finally {
      for (const node of nodes) {
        node.remove();
      }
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

  it("never adds up the shifts of two visits of a route pattern, nor of a long one", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaReactRouter);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(ReactRuntimeRules);
    await alepha.start();
    try {
      const open = async (pathname: string) => {
        const state = makeRouterState("/catalog/:id", pathname);
        alepha.store.set("alepha.react.router.state", state);
        await alepha.events.emit("react:transition:end", { state });
      };
      const shift = (startTime: number, value = 0.15) =>
        FakePerformanceObserver.emit("layout-shift", [
          { value, startTime, hadRecentInput: false },
        ]);

      // Two products, opened within a second of each other.
      await open("/catalog/1");
      shift(100);
      await open("/catalog/2");
      shift(500);
      // Back to the first, with nothing moving in between.
      await open("/catalog/1");
      shift(900);
      // The same page, for a long time.
      for (let i = 1; i <= 10; i++) shift(900 + i * 60_000);
      expect(recorder.of("ui.layout-shift")).toHaveLength(0);

      // A query change is the same visit: the burst goes on.
      shift(900_000);
      await open("/catalog/1?tab=reviews");
      shift(900_300);
      expect(recorder.of("ui.layout-shift")).toHaveLength(1);
      expect(recorder.of("ui.layout-shift")[0]?.measured).toBe(0.3);
    } finally {
      await alepha.stop();
    }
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
