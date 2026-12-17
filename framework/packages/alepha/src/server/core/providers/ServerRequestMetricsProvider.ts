import {
  $env,
  $hook,
  $inject,
  Alepha,
  type Infer,
  type RequestMetrics,
  z,
} from "alepha";
import { $logger } from "alepha/logger";

const envSchema = z.object({
  SERVER_DB_QUERY_WARN: z
    .number()
    .meta({ min: 0, secret: false })
    .describe(
      "Database queries one request may run before it is logged as a warning. 0 turns the warning off.",
    )
    .default(30),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof envSchema>> {}
}

/**
 * Reports how many database queries each request ran, and how long they took.
 *
 * It reads the `alepha.request.metrics` carrier the router seeds and the
 * layers that do the work fill (the ORM adds one `db` call per statement):
 *
 * - a `Server-Timing` entry per resource, `db;dur=84;desc="12 queries"`, so a
 *   browser's devtools, a Playwright run or a load test sees how many round
 *   trips a response cost, in production too;
 * - a `warn` log when one request runs more database queries than
 *   `SERVER_DB_QUERY_WARN`: the shape of a query in a loop, which no single
 *   slow statement reveals.
 *
 * Unlike {@link ServerTimingProvider} it is on in production, since that is
 * where the round trips cost the most. `options.header: false` keeps the log
 * and drops the header.
 *
 * The header is written when the response is handed back, so the rest of a
 * streamed page is not in it; the warning waits for `server:response:end`,
 * and counts it.
 */
export class ServerRequestMetricsProvider {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly env = $env(envSchema);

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
    handler: ({ route, response }) => {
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
   * The warning, once the response is over: a streamed page's loaders run
   * after the headers leave, and their queries count too.
   */
  public readonly onResponseEnd = $hook({
    on: "server:response:end",
    handler: ({ route, metrics }) => {
      const db = metrics.db;
      const budget = Number(this.env.SERVER_DB_QUERY_WARN ?? 30);
      if (db && budget > 0 && db.count > budget) {
        this.log.warn("Request ran many database queries", {
          route: route.path,
          method: route.method ?? "GET",
          queries: db.count,
          durationMs: Math.round(db.durationMs),
        });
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
