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

import { reactRulesOptions } from "../atoms/reactRulesOptions.ts";
import type { ReactRouterState } from "./ReactPageProvider.ts";

/**
 * Browser-side React runtime rules (`alepha.react.rules.options`).
 *
 * Hooks `client:request:before` in the browser (before `BatchCollector.dedupe()`
 * collapses identical calls) to catch `$action` fetch N+1s and `useEffect`
 * refetch storms, grouped strictly by active React route pattern
 * (`layer.route?.match`) and action route template (`METHOD /api/path`) — never
 * concrete URLs, params, or query strings.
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
