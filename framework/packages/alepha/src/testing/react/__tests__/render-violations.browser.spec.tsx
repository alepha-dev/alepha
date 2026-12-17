import { Alepha, RuntimeRulesProvider } from "alepha";
import { describe, it } from "vitest";

import { renderWithAlepha } from "../render.tsx";

describe("renderWithAlepha violations", () => {
  it("exposes violations recorder and passes expectNone when clean", async ({
    expect,
  }) => {
    const { violations, getByText } = await renderWithAlepha(
      <div>Clean view</div>,
    );
    expect(getByText("Clean view")).toBeDefined();
    expect(() => violations.expectNone()).not.toThrow();
  });

  it("captures violations raised on a default or pre-started Alepha instance", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const rules = alepha.inject(RuntimeRulesProvider);
    await alepha.start();

    const { violations, unmount } = await renderWithAlepha(
      <div>Started app</div>,
      { alepha, autoStart: false },
    );

    rules.report({
      rule: "ui.repeated-action",
      route: "/items",
      method: "GET",
      measured: 7,
      limit: 6,
      unit: "calls",
      coldStart: false,
      context: {},
    });

    const recorded = violations.expectOne("ui.repeated-action");
    expect(recorded.measured).toBe(7);
    expect(() => violations.expectNone()).toThrow(/ui\.repeated-action/);

    unmount();
    violations.clear();
    // Listener unsubscribed on unmount for externally started Alepha instances.
    rules.report({
      rule: "ui.layout-shift",
      route: "/items",
      measured: 0.4,
      limit: 0.25,
      unit: "score",
      coldStart: false,
      context: {},
    });
    expect(violations.violations).toHaveLength(0);
  });

  it("dispatches browser CustomEvent on window when a violation is reported", async ({
    expect,
  }) => {
    const received: unknown[] = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent).detail);
    };
    window.addEventListener(RuntimeRulesProvider.BROWSER_EVENT, listener);
    try {
      const alepha = Alepha.create().with(RuntimeRulesProvider);
      await renderWithAlepha(<div>Event check</div>, { alepha });
      const rules = alepha.inject(RuntimeRulesProvider);
      rules.report({
        rule: "ui.hydration-mismatch",
        route: "/home",
        measured: 1,
        limit: 0,
        unit: "count",
        coldStart: false,
        context: {},
      });
      expect(received).toHaveLength(1);
      expect((received[0] as { rule: string }).rule).toBe(
        "ui.hydration-mismatch",
      );
    } finally {
      window.removeEventListener(RuntimeRulesProvider.BROWSER_EVENT, listener);
    }
  });
});
