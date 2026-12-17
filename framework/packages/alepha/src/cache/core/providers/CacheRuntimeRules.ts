import {
  $hook,
  $inject,
  $store,
  Alepha,
  type RuntimeRuleOverrides,
  RuntimeRulesProvider,
  type RuntimeUnit,
} from "alepha";

import { cacheRulesOptions } from "../atoms/cacheRulesOptions.ts";
import type { CachePrimitive } from "../primitives/$cache.ts";

interface CacheWindow {
  startedAt: number;
  hits: number;
  misses: number;
}

/**
 * Judges `cache.low-hit-rate` across `$cache` containers (`alepha/cache/core`).
 *
 * Works identically across VPS (Redis, Memory, Postgres) and Cloudflare
 * Workers (`workerd`), counting `cache:hit` and `cache:staleServed` as hits
 * and `cache:missed` as misses over a rolling window with a `minSamples`
 * floor so cold caches never emit startup noise.
 */
export class CacheRuntimeRules {
  protected readonly alepha = $inject(Alepha);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly options = $store(cacheRulesOptions);
  protected readonly windows = new Map<string, CacheWindow>();

  protected readonly onHit = $hook({
    on: "cache:hit",
    handler: ({ container }) => {
      this.record(container, true);
    },
  });

  protected readonly onStaleServed = $hook({
    on: "cache:staleServed",
    handler: ({ container }) => {
      this.record(container, true);
    },
  });

  protected readonly onMissed = $hook({
    on: "cache:missed",
    handler: ({ container }) => {
      this.record(container, false);
    },
  });

  /**
   * Reset accumulated hit/miss windows (useful in tests).
   */
  public reset(): void {
    this.windows.clear();
  }

  protected record(container: string, hit: boolean): void {
    if (this.alepha.isBrowser()) {
      return;
    }
    const ruleOptions = this.options["cache.low-hit-rate"];
    if (!ruleOptions.enabled) {
      return;
    }

    const now = this.runtimeRules.now();
    let win = this.windows.get(container);
    if (!win || now - win.startedAt >= ruleOptions.windowMs) {
      win = { startedAt: now, hits: 0, misses: 0 };
      this.windows.set(container, win);
    }

    if (hit) {
      win.hits += 1;
    } else {
      win.misses += 1;
    }

    const samples = win.hits + win.misses;
    if (samples < ruleOptions.minSamples) {
      return;
    }

    const hitRate = (win.hits / samples) * 100;
    const hits = win.hits;
    const misses = win.misses;
    // Reset the window after judging a full sample batch so one bad cache
    // does not fire on every single lookup after sample #minSamples.
    win.startedAt = now;
    win.hits = 0;
    win.misses = 0;

    const overrides = this.overridesOf(container);
    const cacheUnit: RuntimeUnit = {
      kind: "job",
      route: undefined as unknown as string,
      overrides,
      coldStart: false,
      startedAt: now,
      state: {},
      ended: [],
    };

    this.runtimeRules.judge({
      rule: "cache.low-hit-rate",
      options: ruleOptions,
      measured: hitRate,
      unit: "%",
      below: true,
      ignoreColdStart: true,
      runtimeUnit: cacheUnit,
      context: {
        target: container,
        hits,
        misses,
        samples,
      },
    });
  }

  protected overridesOf(container: string): RuntimeRuleOverrides | undefined {
    const caches = this.alepha.primitives<CachePrimitive>("cache");
    for (const cache of caches) {
      if (cache.container === container && cache.options.rules) {
        return cache.options.rules;
      }
    }
    return undefined;
  }
}
