import {
  $hook,
  $inject,
  $store,
  Alepha,
  RuntimeRulesProvider,
  type RuntimeUnit,
} from "alepha";

import { serverRulesOptions } from "../atoms/serverRulesOptions.ts";

interface HttpUnitState {
  calls: Map<string, { target: string; sites: Array<string | undefined> }>;
}

/**
 * The server's runtime rules (`alepha.server.rules.options`), judged on
 * response end (`server:response:end`), outbound HTTP calls
 * (`client:transport:after`), and unit end (`RuntimeRulesProvider.onUnitEnd`):
 *
 * - `request.slow-action`: the handler's duration, from the moment it was
 *   called (after the body was parsed), for every route but a page or an
 *   `$sse` stream. Its context says what the database took of it.
 * - `request.slow-page`: a page's time until its loaders resolved and the
 *   React shell was ready, which the page renderer records on the unit
 *   (`state.pageReadyMs`). Not the first byte: the early head leaves before
 *   the loaders run.
 * - `response.too-large`: the body's size before compression, a stream
 *   counted as it was read. File replies are not judged.
 * - `http.repeated-call`: outbound `HttpClient` N+1 calls to the same
 *   `<METHOD host/path-template>` from one call site within one runtime unit.
 * - `http.slow-upstream`: slow outbound `HttpClient` call timed with
 *   `performance.now()`, grouped by `<METHOD host>`.
 * - `cf.subrequest-budget`: Cloudflare Workers per-unit subrequest count
 *   (`HttpClient` + KV, R2, D1, Queue, AI, Email, WAE SQL reads) approaching
 *   the configured cap (workerd only, never under test).
 *
 * The timings are on `performance.now()`.
 */
export class ServerRuntimeRules {
  protected readonly alepha = $inject(Alepha);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly options = $store(serverRulesOptions);

  constructor() {
    this.runtimeRules.onUnitEnd((unit) => {
      this.judgeHttpCalls(unit);
      this.judgeSubrequestBudget(unit);
    });
  }

  protected readonly onResponseEnd = $hook({
    on: "server:response:end",
    handler: ({ unit, bytes, file, metrics }) => {
      // `POST /api/_batch` judges `request.slow-action` and `response.too-large`
      // per local entry (plus an aggregate response-size check with top action
      // attribution) inside `ServerLinksProvider.batch` (#Q5484).
      if (unit.state.batch === true) {
        return;
      }

      const options = this.options;
      if (unit.state.page === true) {
        const pageReadyMs = unit.state.pageReadyMs;
        if (typeof pageReadyMs === "number") {
          this.runtimeRules.judge({
            rule: "request.slow-page",
            options: options["request.slow-page"],
            measured: pageReadyMs,
            unit: "ms",
            runtimeUnit: unit,
            context: this.dbContext(metrics.db),
          });
        }
      } else if (unit.state.sse !== true) {
        const handlerMs = unit.state.handlerMs;
        if (typeof handlerMs === "number") {
          this.runtimeRules.judge({
            rule: "request.slow-action",
            options: options["request.slow-action"],
            measured: handlerMs,
            unit: "ms",
            runtimeUnit: unit,
            context: this.dbContext(metrics.db),
          });
        }
      }

      if (!file && bytes !== undefined) {
        this.runtimeRules.judge({
          rule: "response.too-large",
          options: options["response.too-large"],
          measured: bytes,
          unit: "bytes",
          runtimeUnit: unit,
        });
      }
    },
  });

  protected readonly onTransportAfter = $hook({
    on: "client:transport:after",
    handler: ({ method, url, routeTemplate, durationMs, stack }) => {
      if (this.alepha.isBrowser()) {
        return;
      }

      const unit = this.runtimeRules.currentUnit();
      const { hostTarget, callTarget } = this.targetsOf(
        url,
        method,
        routeTemplate,
      );

      const slowOptions = this.options["http.slow-upstream"];
      if (slowOptions.enabled) {
        const cleaned = stack ? this.callSiteOf(stack).stack : undefined;
        this.runtimeRules.judge({
          rule: "http.slow-upstream",
          options: slowOptions,
          measured: durationMs,
          unit: "ms",
          runtimeUnit: unit,
          stack: cleaned,
          context: { target: hostTarget },
        });
      }

      if (unit && this.options["http.repeated-call"].enabled) {
        let state = unit.state.http as HttpUnitState | undefined;
        if (!state) {
          state = { calls: new Map() };
          unit.state.http = state;
        }
        let bucket = state.calls.get(callTarget);
        if (!bucket) {
          bucket = { target: callTarget, sites: [] };
          state.calls.set(callTarget, bucket);
        }
        bucket.sites.push(stack);
      }
    },
  });

  /**
   * Judge repeated outbound HTTP calls accumulated during `unit`.
   */
  protected judgeHttpCalls(unit: RuntimeUnit): void {
    const state = unit.state.http as HttpUnitState | undefined;
    if (!state) {
      return;
    }

    const repeated = this.options["http.repeated-call"];
    const limit = this.runtimeRules.limitOf(
      "http.repeated-call",
      repeated,
      unit,
    );
    if (limit === undefined) {
      return;
    }

    for (const bucket of state.calls.values()) {
      if (bucket.sites.length <= limit) {
        continue;
      }
      const bySite = new Map<
        string,
        { stack: string | undefined; count: number }
      >();
      for (const raw of bucket.sites) {
        const { key, stack } = this.callSiteOf(raw);
        const entry = bySite.get(key);
        if (entry) {
          entry.count += 1;
        } else {
          bySite.set(key, { stack, count: 1 });
        }
      }
      for (const { stack, count } of bySite.values()) {
        this.runtimeRules.judge({
          rule: "http.repeated-call",
          options: repeated,
          measured: count,
          unit: "calls",
          runtimeUnit: unit,
          stack,
          context: { target: bucket.target },
        });
      }
    }
  }

  /**
   * Judge Cloudflare Workers subrequest usage at unit end (`workerd` only,
   * never under test).
   */
  protected judgeSubrequestBudget(unit: RuntimeUnit): void {
    if (!this.alepha.isWorkerd() || this.alepha.isTest()) {
      return;
    }
    const counts = this.runtimeRules.getSubrequests(unit);
    if (!counts || counts.total <= 0) {
      return;
    }
    const opt = this.options["cf.subrequest-budget"];
    const cap = opt.cap > 0 ? opt.cap : 50;
    const pct = (counts.total / cap) * 100;
    const breakdown = Object.entries(counts.byKind)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([kind, n]) => `${kind}:${n}`)
      .join(",");
    this.runtimeRules.judge({
      rule: "cf.subrequest-budget",
      options: opt,
      measured: pct,
      unit: "%",
      runtimeUnit: unit,
      context: {
        subrequests: counts.total,
        cap,
        ...(breakdown ? { breakdown } : {}),
      },
    });
  }

  /**
   * Safe target identifiers derived from an outbound URL: never includes
   * credentials, query strings, fragments, or concrete ID segments.
   */
  protected targetsOf(
    rawUrl: string,
    method: string,
    routeTemplate?: string,
  ): { hostTarget: string; callTarget: string } {
    const verb = method.toUpperCase();
    let host = "unknown";
    let pathname = "/";
    try {
      const parsed = new URL(rawUrl, "http://localhost");
      host = parsed.host || "unknown";
      pathname = parsed.pathname || "/";
    } catch {
      // Unparseable URL: keep safe placeholder without echoing raw input.
    }

    const template = routeTemplate
      ? routeTemplate.startsWith("/")
        ? routeTemplate
        : `/${routeTemplate}`
      : this.normalizePath(pathname);

    return {
      hostTarget: `${verb} ${host}`.slice(0, 120),
      callTarget: `${verb} ${host}${template}`.slice(0, 160),
    };
  }

  /**
   * Collapse obvious dynamic ID segments (numeric, UUID, long hex) in a raw
   * pathname so loop calls to `/items/1`, `/items/2` group together without
   * echoing resource identifiers.
   */
  protected normalizePath(pathname: string): string {
    return pathname
      .split("/")
      .map((segment) => {
        if (!segment) return segment;
        if (/^\d+$/.test(segment)) return ":id";
        if (
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            segment,
          )
        ) {
          return ":id";
        }
        if (/^[0-9a-f]{16,}$/i.test(segment)) return ":id";
        return segment;
      })
      .join("/");
  }

  /**
   * First frame outside `HttpClient` / `alepha/server` / `alepha/tracing` /
   * Node internals, used to group repeated outbound calls by call site.
   */
  protected callSiteOf(rawStack?: string): {
    key: string;
    stack: string | undefined;
  } {
    if (!rawStack) {
      return { key: "", stack: undefined };
    }
    const lines = rawStack.split("\n");
    const frames: string[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("at ")) {
        continue;
      }
      if (this.isInternalFrame(trimmed)) {
        continue;
      }
      frames.push(trimmed);
    }
    if (frames.length === 0) {
      return { key: "", stack: undefined };
    }
    return {
      key: frames[0],
      stack: `Error\n    ${frames.slice(0, 10).join("\n    ")}`,
    };
  }

  protected isInternalFrame(frame: string): boolean {
    return (
      frame.includes("/server/core/services/HttpClient.") ||
      frame.includes("/server/links/") ||
      frame.includes("/tracing/") ||
      frame.includes("/core/providers/AlsProvider.") ||
      frame.includes("/datetime/") ||
      frame.includes("node:internal/")
    );
  }

  /**
   * What the database took of the request, for the context.
   */
  protected dbContext(db?: {
    count: number;
    durationMs: number;
  }): Record<string, number> {
    return db
      ? { dbQueries: db.count, dbMs: Math.round(db.durationMs) }
      : { dbQueries: 0, dbMs: 0 };
  }
}
