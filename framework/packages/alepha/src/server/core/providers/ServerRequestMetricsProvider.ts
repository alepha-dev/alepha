import { $hook, $inject, Alepha, type RequestMetrics } from "alepha";

/**
 * Reports how many database queries each request ran, and how long they took.
 *
 * It reads the `alepha.request.metrics` carrier the router seeds and the
 * layers that do the work fill (the ORM adds one `db` call per statement),
 * and writes a `Server-Timing` entry per resource, `db;dur=84;desc="12 queries"`, so a
 * browser's devtools, a Playwright run or a load test sees how many round
 * trips a response cost, in production too. A request that runs too many is
 * the `db.too-many-queries` runtime rule's to report (`OrmRuntimeRules`).
 *
 * Unlike {@link ServerTimingProvider} it is on in production, since that is
 * where the round trips cost the most. `options.header: false` drops the header.
 *
 * The header is written when the response is handed back, so the rest of a
 * streamed page is not in it.
 */
export class ServerRequestMetricsProvider {
  protected readonly alepha = $inject(Alepha);

  public options = {
    /**
     * Whether to write the `Server-Timing` header.
     */
    header: true,
  };

  public readonly onResponse = $hook({
    on: "server:response:after",
    // Before `ServerTimingProvider` (last), which appends to the header.
    priority: "first",
    handler: ({ response }) => {
      const metrics = this.alepha.store.getUntracked("alepha.request.metrics");
      if (!metrics) {
        return;
      }

      if (this.options.header) {
        const header = this.toHeader(metrics);
        if (header) {
          const existing = response.headers["server-timing"];
          response.headers["server-timing"] = existing
            ? `${existing}, ${header}`
            : header;
        }
      }
    },
  });

  /**
   * The `Server-Timing` value of `metrics`: one entry per resource, its
   * summed duration and its call count. Empty when nothing was called.
   */
  public toHeader(metrics: RequestMetrics): string {
    const entries: string[] = [];
    for (const [name, metric] of Object.entries(metrics)) {
      if (!metric || metric.count === 0) {
        continue;
      }
      const token = name.replace(/[^a-zA-Z0-9-]/g, "-");
      const unit = name === "db" ? "queries" : "calls";
      entries.push(
        `${token};dur=${Math.round(metric.durationMs * 10) / 10};desc="${metric.count} ${unit}"`,
      );
    }
    return entries.join(", ");
  }
}
