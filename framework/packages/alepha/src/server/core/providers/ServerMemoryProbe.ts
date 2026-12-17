import { $hook, $inject, $store, Alepha, RuntimeRulesProvider } from "alepha";

import { serverRulesOptions } from "../atoms/serverRulesOptions.ts";

export interface MemorySample {
  heapUsed: number;
  rss: number;
}

/**
 * The `process.heap-growth` runtime rule: detects sustained memory leaks on
 * long-lived Node and Bun processes without relying on GC performance
 * observers (which emit no entries on Bun) or forcing manual GC sweeps.
 *
 * Samples `process.memoryUsage()` periodically via an unref'd timer and tracks
 * the minimum (trough) `heapUsed` within each sampling window. When the trough
 * rises strictly monotonically across `windows` consecutive windows and total
 * trough growth exceeds `limit` (in MB), reports a `process.heap-growth`
 * violation. Also checks an optional `rssLimitMb` ceiling on every sample.
 *
 * Automatically off on serverless/workerd (`alepha.isServerless()`), in the
 * browser (`alepha.isBrowser()`), and under test (`alepha.isTest()`).
 */
export class ServerMemoryProbe {
  protected static readonly BYTES_PER_MB = 1024 * 1024;

  protected readonly alepha = $inject(Alepha);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly rules = $store(serverRulesOptions);

  protected timer?: ReturnType<typeof setInterval>;
  protected windowStart?: number;
  protected windowMinHeap?: number;
  protected troughs: number[] = [];

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      if (this.supported()) {
        this.start();
      }
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      this.stop();
    },
  });

  /**
   * Whether the probe runs automatically here: Node or Bun server, not
   * serverless, not browser, not under test, with the rule enabled.
   */
  public supported(): boolean {
    return (
      this.rules["process.heap-growth"].enabled &&
      !this.alepha.isTest() &&
      !this.alepha.isServerless() &&
      !this.alepha.isBrowser() &&
      typeof process !== "undefined" &&
      typeof process.memoryUsage === "function"
    );
  }

  /**
   * Start periodic memory sampling. Called on `ready` when supported; specs
   * may call it directly.
   */
  public start(): void {
    this.stop();
    const rule = this.rules["process.heap-growth"];
    if (!rule.enabled) {
      return;
    }
    this.sample();
    this.timer = setInterval(() => {
      this.sample();
    }, rule.sampleIntervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /**
   * Stop sampling and clear window state.
   */
  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.windowStart = undefined;
    this.windowMinHeap = undefined;
    this.troughs = [];
  }

  /**
   * Record one memory sample (from `process.memoryUsage()` when omitted) and
   * advance the sampling window when `windowMs` has elapsed.
   */
  public sample(usage?: MemorySample, nowMs?: number): void {
    const rule = this.rules["process.heap-growth"];
    if (!rule.enabled) {
      return;
    }

    const mem =
      usage ??
      (typeof process !== "undefined" &&
      typeof process.memoryUsage === "function"
        ? process.memoryUsage()
        : undefined);
    if (!mem) {
      return;
    }

    const now = nowMs ?? this.runtimeRules.now();
    const heapUsed = mem.heapUsed;
    const rss = mem.rss;

    if (rule.rssLimitMb > 0) {
      const rssMb = rss / ServerMemoryProbe.BYTES_PER_MB;
      if (rssMb > rule.rssLimitMb) {
        this.runtimeRules.judge({
          rule: "process.heap-growth",
          options: { ...rule, limit: rule.rssLimitMb },
          measured: rssMb,
          unit: "MB",
          runtimeUnit: undefined,
          ignoreColdStart: true,
          context: {
            target: "rss",
            rssMb: Math.round(rssMb),
            heapUsedMb: Math.round(heapUsed / ServerMemoryProbe.BYTES_PER_MB),
            stack: "none",
          },
        });
      }
    }

    if (this.windowStart === undefined || this.windowMinHeap === undefined) {
      this.windowStart = now;
      this.windowMinHeap = heapUsed;
      return;
    }

    if (now - this.windowStart < rule.windowMs) {
      if (heapUsed < this.windowMinHeap) {
        this.windowMinHeap = heapUsed;
      }
      return;
    }

    // Close completed window using its observed trough.
    const trough = this.windowMinHeap;
    const prev = this.troughs[this.troughs.length - 1];
    if (prev === undefined || trough > prev) {
      this.troughs.push(trough);
    } else {
      // Heap reclaimed to or below the previous trough: reset streak.
      this.troughs = [trough];
    }

    if (this.troughs.length >= rule.windows) {
      const startHeap = this.troughs[0]!;
      const endHeap = this.troughs[this.troughs.length - 1]!;
      const growthMb = (endHeap - startHeap) / ServerMemoryProbe.BYTES_PER_MB;
      if (growthMb > rule.limit) {
        const fired = this.runtimeRules.judge({
          rule: "process.heap-growth",
          options: rule,
          measured: growthMb,
          unit: "MB",
          runtimeUnit: undefined,
          ignoreColdStart: true,
          context: {
            target: "heap",
            windows: this.troughs.length,
            startHeapMb: Math.round(startHeap / ServerMemoryProbe.BYTES_PER_MB),
            endHeapMb: Math.round(endHeap / ServerMemoryProbe.BYTES_PER_MB),
            rssMb: Math.round(rss / ServerMemoryProbe.BYTES_PER_MB),
            stack: "none",
          },
        });
        if (fired) {
          // Reset baseline to current trough so sustained leaks re-alert only
          // after another full monotonic streak.
          this.troughs = [endHeap];
        } else if (this.troughs.length > rule.windows) {
          this.troughs.shift();
        }
      } else if (this.troughs.length > rule.windows) {
        this.troughs.shift();
      }
    }

    // Begin the next sampling window with the current reading.
    this.windowStart = now;
    this.windowMinHeap = heapUsed;
  }
}
