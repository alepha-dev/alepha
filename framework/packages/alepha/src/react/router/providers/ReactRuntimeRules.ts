import {
  $hook,
  $inject,
  $store,
  Alepha,
  type RuntimeRuleOverrides,
  RuntimeRulesProvider,
  type RuntimeUnit,
} from "alepha";
import type { ClientRequestOptions } from "alepha/server";
import { WebVitalsCollector, type WebVitalLiveSample } from "alepha/vitals";

import { reactRulesOptions } from "../atoms/reactRulesOptions.ts";
import { isHydrationMismatchError } from "../helpers/isHydrationMismatch.ts";
import type { ReactRouterState } from "./ReactPageProvider.ts";

/**
 * Browser-side React runtime rules (`alepha.react.rules.options`):
 *
 * - `ui.repeated-action`: hooks `client:request:before` (before
 *   `BatchCollector.dedupe()`) to catch `$action` fetch N+1s and refetch storms.
 * - `ui.slow-interaction`: live INP via `WebVitalsCollector`, with safe
 *   non-PII target metadata (`tag` + `data-testid` or ARIA `role` only).
 * - `ui.layout-shift`: live CLS via `WebVitalsCollector`, the largest burst
 *   of shifts of one visit to a page.
 * - `ui.hydration-mismatch`: React SSR hydration mismatches from
 *   `react:render:recovered` using live router state.
 *
 * All violations are attributed strictly to the active React route pattern
 * (`layer.route?.match`, fallback `"unknown"`) - never concrete URLs, query
 * strings, or user input text - and deduplicated in memory per page load.
 */
export class ReactRuntimeRules {
  protected readonly alepha = $inject(Alepha);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly rules = $store(reactRulesOptions);

  /**
   * Rolling call timestamps per `<routePattern> <METHOD /api/path-template>`.
   * Cleared on route navigation.
   */
  protected readonly actionCalls = new Map<string, number[]>();

  /**
   * Cookieless per-page-load dedup set for `(rule, routePattern)` pairs.
   */
  protected readonly reportedPageRules = new Set<string>();

  protected vitalsCollector?: WebVitalsCollector;

  /**
   * The pathname on screen, only compared with the next one: two pages of one
   * route pattern are two visits. Never reported.
   */
  protected pathname?: string;

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      if (!this.alepha.isBrowser()) {
        return;
      }
      this.startVitalsObserver();
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      this.vitalsCollector?.disconnect();
      this.vitalsCollector = undefined;
      this.actionCalls.clear();
      this.reportedPageRules.clear();
    },
  });

  protected readonly onClientRequestBefore = $hook({
    on: "client:request:before",
    handler: ({ route, options }) => {
      if (!this.alepha.isBrowser()) {
        return;
      }
      const rule = this.rules["ui.repeated-action"];
      if (!rule.enabled) {
        return;
      }

      const method = (route.method ?? "GET").toUpperCase();
      const actionTemplate = `${method} ${route.path}`;

      const callRules = (options as ClientRequestOptions | undefined)?.rules;
      if (callRules) {
        this.runtimeRules.assertOverrides(
          `client call '${actionTemplate}'`,
          callRules,
        );
      }

      const active = this.activeRoute();
      const overrides: RuntimeRuleOverrides | undefined =
        active.overrides || callRules
          ? { ...active.overrides, ...callRules }
          : undefined;

      // Opted-out calls must not pollute the shared rolling window for other
      // callers on the same route and action template.
      if (overrides?.["ui.repeated-action"]?.enabled === false) {
        return;
      }

      const key = `${active.routePattern} ${actionTemplate}`;
      const now = this.runtimeRules.now();
      const cutoff = now - rule.windowMs;
      const list = (this.actionCalls.get(key) ?? []).filter(
        (ts) => ts >= cutoff,
      );
      list.push(now);
      this.actionCalls.set(key, list);

      const unit: RuntimeUnit = {
        kind: "page",
        route: active.routePattern,
        overrides,
        coldStart: false,
        startedAt: now,
        state: {},
        ended: [],
      };

      const fired = this.runtimeRules.judge({
        rule: "ui.repeated-action",
        options: rule,
        measured: list.length,
        unit: "calls",
        runtimeUnit: unit,
        ignoreColdStart: true,
        context: {
          target: key,
          action: `ui.repeated-action ${key}`,
          actionTemplate,
          windowMs: rule.windowMs,
        },
      });

      if (fired) {
        this.actionCalls.delete(key);
      }
    },
  });

  protected readonly onTransitionBegin = $hook({
    on: "react:transition:begin",
    handler: () => {
      if (!this.alepha.isBrowser()) {
        return;
      }
      this.actionCalls.clear();
    },
  });

  protected readonly onTransitionEnd = $hook({
    on: "react:transition:end",
    handler: ({ state }) => {
      const pathname = (state.overlay?.url ?? state.url).pathname;
      // A changed query (a filter, a tab) is the same visit.
      if (this.pathname !== undefined && pathname !== this.pathname) {
        this.vitalsCollector?.navigated();
      }
      this.pathname = pathname;
    },
  });

  protected readonly onRenderRecovered = $hook({
    on: "react:render:recovered",
    handler: ({ error, state }) => {
      if (!this.alepha.isBrowser()) {
        return;
      }
      if (!isHydrationMismatchError(error)) {
        return;
      }
      const rule = this.rules["ui.hydration-mismatch"];
      if (!rule.enabled) {
        return;
      }

      const active = this.activeRoute(state);
      const dedupKey = `ui.hydration-mismatch:${active.routePattern}`;
      if (this.reportedPageRules.has(dedupKey)) {
        return;
      }

      const unit: RuntimeUnit = {
        kind: "page",
        route: active.routePattern,
        overrides: active.overrides,
        coldStart: false,
        startedAt: this.runtimeRules.now(),
        state: {},
        ended: [],
      };

      const fired = this.runtimeRules.judge({
        rule: "ui.hydration-mismatch",
        options: rule,
        measured: 1,
        unit: "count",
        runtimeUnit: unit,
        ignoreColdStart: true,
        context: {
          target: active.routePattern,
          action: `ui.hydration-mismatch ${active.routePattern}`,
        },
      });

      if (fired) {
        this.reportedPageRules.add(dedupKey);
      }
    },
  });

  protected startVitalsObserver(): void {
    this.vitalsCollector?.disconnect();
    const slowRule = this.rules["ui.slow-interaction"];
    const clsRule = this.rules["ui.layout-shift"];
    if (!slowRule.enabled && !clsRule.enabled) {
      return;
    }
    this.vitalsCollector = new WebVitalsCollector(
      () => {},
      undefined,
      () => this.activeRoute().routePattern,
      (sample) => this.handleLiveVital(sample),
    );
    const state = this.alepha.store.get("alepha.react.router.state");
    this.pathname = (state?.overlay?.url ?? state?.url)?.pathname;
    this.vitalsCollector.observe();
  }

  protected handleLiveVital(sample: WebVitalLiveSample): void {
    const active = this.activeRoute();
    const routePattern = sample.path || active.routePattern;
    const unit: RuntimeUnit = {
      kind: "page",
      route: routePattern,
      overrides: active.overrides,
      coldStart: false,
      startedAt: this.runtimeRules.now(),
      state: {},
      ended: [],
    };

    if (sample.metric === "inp") {
      const rule = this.rules["ui.slow-interaction"];
      if (!rule.enabled) {
        return;
      }
      const dedupKey = `ui.slow-interaction:${routePattern}`;
      if (this.reportedPageRules.has(dedupKey)) {
        return;
      }
      const target =
        sample.target && sample.target !== routePattern
          ? sample.target
          : undefined;
      const action = [
        "ui.slow-interaction",
        routePattern,
        sample.eventType,
        target,
      ]
        .filter(Boolean)
        .join(" ");
      const fired = this.runtimeRules.judge({
        rule: "ui.slow-interaction",
        options: rule,
        measured: Math.round(sample.value),
        unit: "ms",
        runtimeUnit: unit,
        ignoreColdStart: true,
        context: {
          target: sample.target ?? routePattern,
          ...(sample.eventType ? { eventType: sample.eventType } : {}),
          action,
        },
      });
      if (fired) {
        this.reportedPageRules.add(dedupKey);
      }
      return;
    }

    if (sample.metric === "cls") {
      const rule = this.rules["ui.layout-shift"];
      if (!rule.enabled) {
        return;
      }
      const dedupKey = `ui.layout-shift:${routePattern}`;
      if (this.reportedPageRules.has(dedupKey)) {
        return;
      }
      const fired = this.runtimeRules.judge({
        rule: "ui.layout-shift",
        options: rule,
        measured: Math.round(sample.value * 1000) / 1000,
        unit: "score",
        runtimeUnit: unit,
        ignoreColdStart: true,
        context: {
          target: routePattern,
          action: `ui.layout-shift ${routePattern}`,
        },
      });
      if (fired) {
        this.reportedPageRules.add(dedupKey);
      }
    }
  }

  /**
   * Resolves the active React route pattern (`layer.route?.match`, fallback
   * `"unknown"`) and `$page.rules` overrides from the live router state.
   * Never reads concrete `location.pathname`.
   */
  public activeRoute(stateOverride?: ReactRouterState): {
    routePattern: string;
    overrides?: RuntimeRuleOverrides;
  } {
    const state =
      this.alepha.store.get("alepha.react.router.state") ?? stateOverride;
    const layers = state?.overlay?.layers ?? state?.layers;
    const leaf = layers?.at(-1);
    const routePattern = leaf?.route?.match ?? "unknown";
    const overrides = leaf?.route?.rules;
    return { routePattern, overrides };
  }
}
