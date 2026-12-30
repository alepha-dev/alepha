import { $inject, Alepha, z } from "alepha";
import { $analytics, $eventLog } from "alepha/api/analytics";
import { db } from "alepha/orm";

import { probeResultSchema } from "../schemas/probeResultSchema.ts";
import { SigilNames } from "../services/SigilNames.ts";
import { monitors } from "./monitors.ts";
import { sigils } from "./sigils.ts";

/**
 * The checks of `uptime_probes` that have a response time: those that passed,
 * a push left out, which Lore received and did not time (#Q6561).
 *
 * It names `result` too, and "Failed checks" names `prober`, so the two
 * filters are over the same dimensions: the view then reads both in one
 * query (`AnalyticsViewService.batches`).
 */
const timed = {
  prober: "local",
  result: { inArray: ["up", "latency"] },
};

/**
 * Deploy's portable analytics datasets (#E75: `LoreAnalytics` split per
 * module, dataset names unchanged).
 *
 * Views, vitals and errors, keyed by sigil, and the host stats series,
 * keyed by host. The project activity rates and the MCP tool calls are
 * core's, in `ProjectAnalytics`. Visitors and visits are counted from
 * `pageviews`, an event log: a distinct count cannot survive sampling or a
 * rollup, and an event log keeps every row for 90 days.
 *
 * ⚠️ `errors` here does NOT replace `sigilErrorGroups`. That table keeps the
 * *first* stack sample, which needs a read before every write, and holds one
 * row per `(sigilId, fingerprint)` with a running all-time total. This
 * dataset is the series that table cannot hold, because individual
 * occurrences are never stored there. Both are written from `absorbErrors`
 * and both are read; see `errors` below.
 *
 * `sigilId` is the index dimension on all three: Analytics Engine samples equitably
 * per index value, and per-app is the granularity every Insights read filters
 * on. It is also a real `db.ref` into `sigils`, `onDelete: "cascade"` — the
 * same shape `sigilErrorGroups` uses. Without it, once the legacy aggregate
 * tables are eventually deleted, deleting a sigil would orphan its analytics
 * here forever instead of erasing them, breaking the "rotate, don't delete"
 * guidance the UI gives operators specifically because the legacy tables
 * cascade. `db.ref` mutates the zod schema in place (`pgAttr`), so this
 * metadata survives `AnalyticsEntityFactory`'s spread into `$entity` — the
 * relational backend gets a real foreign key, and Memory / Analytics Engine
 * are unaffected since both only ever read `Object.keys(dimensions.shape)`.
 *
 * `SigilIngestService` writes views and vitals here exclusively; the hourly
 * tables that once mirrored them were dropped (#E74).
 */
export class DeployAnalytics {
  protected readonly alepha = $inject(Alepha);

  /**
   * Injected when a name is asked for, not with the class: it brings
   * repositories, and declaring a dataset forces no database on anyone.
   */
  protected get names(): SigilNames {
    return this.alepha.inject(SigilNames);
  }

  /**
   * Probe history. Current state and exact boundaries stay on ordinary rows.
   * Slots are the wire contract and can only be extended at the end.
   */
  public readonly probes = $analytics({
    name: "uptime_probes",
    index: "monitorId",
    dimensions: z.object({
      monitorId: db.ref(
        z.uuid().default("00000000-0000-4000-8000-000000000000"),
        () => monitors.cols.id,
        { onDelete: "cascade" },
      ),
      result: z.string().default("up"),
      /**
       * `local`: Lore made the check and timed it. `push`: the app called
       * Lore, so its `latencyMs` of 0 is no time at all. A push monitor's
       * checks from before #Q6561 read `local`.
       */
      prober: z.string().default("local"),
    }),
    measures: z.object({
      count: z.number(),
      up: z.number(),
      latencyMs: z.number(),
    }),
    slots: {
      dimensions: ["monitorId", "prober", "result"],
      measures: ["count", "latencyMs", "up"],
    },
    retention: { hot: "30d", rollup: "day", cold: "400d" },
    view: {
      title: "Uptime",
      unit: "up",
      order: 4,
      continuous: true,
      metrics: {
        uptime: {
          label: "Uptime",
          value: "up",
          per: "count",
          format: "percent",
          rank: "lowest",
        },
        latency: {
          label: "Response time",
          value: { measure: "latencyMs", where: timed },
          // A failed check adds 0 ms: over `count`, an outage reads as fast,
          // and over `up` a period without a passing check has no figure.
          per: { measure: "up", where: timed },
          format: "ms",
          rank: "highest",
        },
        failed: {
          label: "Failed checks",
          value: {
            measure: "count",
            where: {
              prober: { inArray: ["local", "push"] },
              result: {
                // `latency` is a slow check, and a slow check passes.
                inArray: probeResultSchema.shape.result.options.filter(
                  (result) => result !== "up" && result !== "latency",
                ),
              },
            },
          },
        },
      },
      dimensions: {
        monitorId: {
          label: "Monitor",
          resolve: (ids) => this.names.monitors(ids),
          table: true,
        },
        result: {
          label: "Result",
          values: {
            up: "Up",
            timeout: "Timeout",
            status: "Wrong status",
            keyword: "Missing keyword",
            connection: "No connection",
            cert: "Certificate",
            latency: "Too slow",
          },
        },
      },
      alert: {
        metric: "uptime",
        by: "monitorId",
        below: 0.5,
        label: "down",
        ok: "Up",
      },
    },
  });

  public readonly views = $analytics({
    name: "sigil_views",
    index: "sigilId",
    dimensions: z.object({
      sigilId: db.ref(z.uuid(), () => sigils.cols.id, {
        onDelete: "cascade",
      }),
      path: z.string(),
      country: z.string(),
      /**
       * The cross-origin host the visit came from, or `direct`.
       *
       * Only a page load's own view carries one — a client-side navigation
       * inherits `document.referrer` unchanged, so counting it again would
       * turn one arrival into a whole session. `SigilIngestService` folds
       * everything else (no referrer, same-origin, a stripped
       * `referrer-policy`, a view that is not the landing one) into `direct`,
       * because none of those can be told apart from the sink and pretending
       * otherwise would invent precision.
       *
       * **Adding this dimension re-slotted the Analytics Engine wire format,
       * once, and it cost eight days of history.** Slots used to derive from
       * alphabetically sorted dimension names, so `referrer` landed between
       * `path` and `sigilId` and pushed `sigilId` along. Rows written before
       * that change carry a sigil id in a slot now read as a referrer, so they
       * match no `WHERE sigilId IN (…)` and are absent from every Insights
       * read, permanently, since Analytics Engine has no update or delete
       * API. Slots are pinned below now and this cannot recur; the pin is
       * what made the name a free choice again.
       *
       * The default is not decoration. On the relational backend this is
       * `ALTER TABLE … ADD referrer text NOT NULL`, and SQLite refuses that
       * outright on a table that already has rows unless the column carries a
       * non-null default — so without it the migration is one that generates
       * cleanly, passes `check:migrations`, and then fails on the first
       * deployment that has ever recorded a view.
       */
      referrer: z.string().default("direct"),
      /**
       * `utm_campaign` (else `utm_source`) from the landing URL, or `none`.
       *
       * Only an arrival can carry one, so every non-landing view is `none` —
       * which is why the campaign leaderboard sums `entries` rather than
       * `count`. Without this the tag is simply lost: `normalizePath` splits
       * on `?`, deliberately, so a link posted with `?utm_source=hn` is today
       * indistinguishable from an untagged one.
       */
      campaign: z.string().default("none"),
      /**
       * `mobile` | `tablet` | `desktop`, classified by the app's own proxy
       * from the user-agent it already holds. Three buckets on purpose — see
       * `sigilDeviceClass` for why a real UA parser would cost precision
       * everywhere else on this dataset.
       */
      device: z.string().default("desktop"),
      /**
       * `bot` | `human`, classified by the app's own proxy from the
       * user-agent it already holds and the visitor's network. See
       * `sigilTrafficKind` for what that claim is worth: it catches a crawler
       * that announces itself or browses from a listed hosting network, and
       * nothing else. `human` therefore means "neither", and `engaged`
       * remains the honest discriminator for the rest. Rows stored before the
       * network rule keep the class they were written with.
       *
       * **The name used to be load-bearing, and is not any more.** While
       * slots derived from alphabetically sorted names, a new dimension only
       * avoided re-slotting the wire format if it sorted LAST: `traffic`
       * sorts after `sigilId`, so it took the free slot and left every stored
       * row where it was, while `bot`, `kind`, `agent` or `class` would each
       * have misread every view ever recorded. Slots are pinned below now, so
       * the next dimension can be called whatever it should be called. The
       * name stays because it is the right one, not because of where it
       * sorts.
       *
       * Rows written before this dimension existed hold `""` here rather than
       * the default - a default applies when a row is written, not when an old
       * one is read. That is why the humans filter matches a SET rather than
       * one value; see `InsightsController.HUMAN_TRAFFIC`.
       *
       * The default is not decoration either, and it is the same trap
       * `referrer` and `engaged` both hit: on the relational backend this is
       * `ALTER TABLE ... ADD traffic text NOT NULL`, which SQLite refuses
       * outright on a table that already holds rows unless the column carries
       * a non-null default.
       */
      traffic: z.string().default("human"),
      /**
       * `chrome` | `safari` | `firefox` | `edge` | `other`, classified by the
       * app's own proxy from the user-agent it already holds. Five coarse
       * buckets on purpose - see `sigilBrowserName`.
       *
       * **This is the dimension that proves the slot map is fixed.** It sorts
       * before `campaign`, so under the old alphabetical derivation it would
       * have taken `blob3` and pushed EVERY dimension on this dataset along by
       * one, hiding another month of production data the way `referrer` hid
       * eight days. `traffic` escaped that by being named for where it sorted;
       * this one has no such escape, which is exactly why it was blocked on
       * the pin. It is appended to `slots.dimensions` below and takes the next
       * free blob.
       *
       * The default is not decoration, and it is the same trap `referrer`,
       * `traffic` and `engaged` all hit: on the relational backend this is
       * `ALTER TABLE ... ADD browser text NOT NULL`, which SQLite refuses
       * outright on a table that already holds rows unless the column carries
       * a non-null default.
       */
      browser: z.string().default("other"),
      /**
       * `windows` | `macos` | `ios` | `android` | `linux` | `other`, from the
       * same header and the same proxy. See `sigilOsName`, including why it
       * disagrees with `device` about an iPad.
       *
       * Sorts between `device` and `path`, so it too would have re-slotted
       * this dataset under the old derivation. Appended, like `browser`, and
       * defaulted for the same SQLite reason.
       */
      os: z.string().default("other"),
      /**
       * `user` | `anon`: whether a session was on the request the reporting
       * app's own server handled.
       *
       * ⚠️ **Cookie sessions only.** The browser reaches the proxy with a
       * plain same-origin `fetch`, which carries cookies and no
       * `Authorization` header, so an app holding its token in memory reports
       * every view as `anon` - silently, and correctly, since there is no
       * session on that request. Lore itself qualifies; read a flat 0% signed
       * in as this before reading it as a defect.
       *
       * Sorts FIRST of all nine names, so under the old alphabetical
       * derivation this one dimension would have moved every slot on the
       * dataset - the worst case the pin below exists to prevent. Appended,
       * it moves nothing.
       *
       * Defaulted for the same SQLite reason as `browser` and `os`, and with
       * the same consequence: rows written before it existed hold `""`, not
       * `"anon"`, because a default applies when a row is written and not
       * when an old one is read. `InsightsController` folds the empty string
       * into anon on the way out.
       */
      auth: z.string().default("anon"),
    }),
    /**
     * Three measures, and the two new ones cost nothing on the wire.
     *
     * Measure slots were derived alphabetically the same way dimension slots
     * were, but `count` sorts before both `engaged` and `entries`, so it kept
     * `double1` and no stored row was misread. That was luck, not a property
     * of measures; both spaces are pinned below now, and both are append-only
     * for the same reason.
     *
     * `engaged` arrives on its own row with `count: 0`, because Analytics
     * Engine is append-only and engagement is not knowable when the view is
     * recorded. Summing the two independently is what makes that work.
     */
    measures: z.object({
      count: z.number(),
      /**
       * Defaulted for the same reason the new dimensions are, and it is the
       * same trap: on the relational backend this is
       * `ALTER TABLE … ADD engaged real NOT NULL`, which SQLite rejects
       * outright on a table that already holds rows. Zero is also the right
       * value for every row written before engagement existed — none of them
       * measured any.
       */
      engaged: z.number().default(0),
      entries: z.number().default(0),
    }),
    /**
     * The wire format, and the reason the two comments above talk about
     * `blob8` and about `traffic` having to sort last.
     *
     * These positions are exactly the ones alphabetical derivation produced
     * on 2026-08-26, so pinning them moves nothing: every row Analytics
     * Engine already holds under the current layout stays readable. What
     * changes is the future - the next dimension goes on the END of this
     * list and pushes nothing, whatever it is called.
     *
     * ⚠️ Rows written between 2026-08-10 and 2026-08-18 carry the
     * pre-`referrer` layout (`sigilId` in `blob5`, then `blob7`) and are
     * **knowingly unreadable**. They match no `WHERE sigilId IN (…)` and so
     * count as absent. Analytics Engine has no update or delete API, so
     * there is nothing to repair them with; they leave the widest window
     * this dataset offers (30d) on 2026-09-17 and the gap closes itself. Do
     * not add a second read path for them: the values are recoverable only
     * by guessing which generation a row belongs to from which trailing
     * blobs are empty, and a leaderboard filled from the wrong dimension is
     * worse than a gap.
     */
    slots: {
      dimensions: [
        "campaign",
        "country",
        "device",
        "path",
        "referrer",
        "sigilId",
        "traffic",
        // Appended, and the first two names to arrive here since the list
        // became the wire format. Both sort EARLY - `browser` before
        // `campaign`, `os` between `device` and `path` - so under the old
        // alphabetical derivation adding them would have moved every slot on
        // this dataset. Appended, they move nothing.
        "browser",
        "os",
        // Appended, like the two above, and this one is the case that makes
        // the argument: `auth` sorts FIRST of all nine, so the old
        // alphabetical derivation would have pushed every single slot on this
        // dataset along and made every stored row unreadable - the 2026-08-10
        // incident again, and worse. On the end of the list it moves nothing.
        "auth",
      ],
      measures: ["count", "engaged", "entries"],
    },
    retention: { hot: "30d", rollup: "day", cold: "400d" },
    // The same page views as `sigil_pageviews`, which counts visitors too.
    view: false,
  });

  /**
   * Web vitals as a histogram.
   *
   * `bucket` is an ordinary dimension rather than anything special: a
   * percentile cannot be merged across buckets but a histogram can, so the
   * bucket index is a grouping key and the count is the measure.
   */
  public readonly vitals = $analytics({
    name: "sigil_vitals",
    index: "sigilId",
    dimensions: z.object({
      sigilId: db.ref(z.uuid(), () => sigils.cols.id, {
        onDelete: "cascade",
      }),
      metric: z.string(),
      path: z.string(),
      bucket: z.number(),
    }),
    measures: z.object({ samples: z.number() }),
    /**
     * Pinned at the positions alphabetical derivation already gave them, so
     * every stored row stays readable. Append only - see `views` above and
     * `AnalyticsSlotMap`.
     */
    slots: {
      dimensions: ["bucket", "metric", "path", "sigilId"],
      measures: ["samples"],
    },
    retention: { hot: "30d", rollup: "day", cold: "400d" },
    // Each metric is the share of samples under its "good" threshold, read
    // as the buckets below it: see `VITALS_BUCKETS` and `VITALS_THRESHOLDS`.
    view: {
      title: "Page speed",
      unit: "fast loads",
      order: 7,
      metrics: {
        lcp: {
          label: "Fast load",
          value: {
            measure: "samples",
            where: { metric: "lcp", bucket: { inArray: [0, 1, 2] } },
          },
          per: { measure: "samples", where: { metric: "lcp" } },
          format: "percent",
        },
        inp: {
          label: "Fast input",
          value: {
            measure: "samples",
            where: { metric: "inp", bucket: { inArray: [0, 1] } },
          },
          per: { measure: "samples", where: { metric: "inp" } },
          format: "percent",
        },
        cls: {
          label: "Stable layout",
          value: {
            measure: "samples",
            where: { metric: "cls", bucket: { inArray: [0, 1] } },
          },
          per: { measure: "samples", where: { metric: "cls" } },
          format: "percent",
        },
        fcp: {
          label: "Fast first paint",
          value: {
            measure: "samples",
            where: { metric: "fcp", bucket: { inArray: [0, 1, 2] } },
          },
          per: { measure: "samples", where: { metric: "fcp" } },
          format: "percent",
        },
        ttfb: {
          label: "Fast server",
          value: {
            measure: "samples",
            where: { metric: "ttfb", bucket: { inArray: [0, 1, 2, 3] } },
          },
          per: { measure: "samples", where: { metric: "ttfb" } },
          format: "percent",
        },
      },
      dimensions: {
        path: { label: "Page" },
        sigilId: { label: "App", resolve: (ids) => this.names.apps(ids) },
      },
      top: "path",
    },
  });

  /**
   * Server request durations as a histogram (#Q3777), the server's half of
   * `vitals`: one row per route pattern, method, status class and duration
   * bucket (`REQUEST_BUCKETS`), so an API-latency requirement reads a
   * percentile from counts alone.
   *
   * `route` is the route's pattern as the app declares it, never a URL: the
   * sender only ever reads the matched route's path.
   */
  public readonly requests = $analytics({
    name: "sigil_requests",
    index: "sigilId",
    dimensions: z.object({
      sigilId: db.ref(z.uuid(), () => sigils.cols.id, {
        onDelete: "cascade",
      }),
      route: z.string(),
      method: z.string(),
      status: z.string(),
      bucket: z.number(),
    }),
    measures: z.object({ samples: z.number() }),
    /**
     * Pinned from the first row on, alphabetical like the others. Append
     * only - see `views` above and `AnalyticsSlotMap`.
     */
    slots: {
      dimensions: ["bucket", "method", "route", "sigilId", "status"],
      measures: ["samples"],
    },
    /**
     * Written once per flush, not once per batch (#Q6076). Every batch an app
     * sends within the hour adds to the same few rows, so a burst of batches
     * written straight away queues on their Postgres row locks and holds the
     * pool while it waits.
     *
     * What it costs, accepted for a latency histogram:
     *
     * - a process that crashes loses at most `flushMs` of durations (a normal
     *   stop flushes first), and a read is up to `flushMs` behind;
     * - an app deleted while its rows are buffered loses those rows alone:
     *   the flush is refused, then split by `index`.
     */
    buffer: { maxRows: 500, flushMs: 1000 },
    retention: { hot: "30d", rollup: "day", cold: "400d" },
    view: {
      title: "Requests",
      unit: "requests",
      order: 6,
      metrics: {
        requests: { label: "Requests", value: "samples" },
        fast: {
          label: "Under 100 ms",
          // The buckets up to 25, 50 and 100 ms: see `REQUEST_BUCKETS`.
          value: {
            measure: "samples",
            where: { bucket: { inArray: [0, 1, 2] } },
          },
          per: "samples",
          format: "percent",
        },
        clientErrors: {
          label: "Client errors (4xx)",
          value: { measure: "samples", where: { status: "4xx" } },
          per: "samples",
          format: "percent",
          rank: "count",
        },
        serverErrors: {
          label: "Server errors (5xx)",
          value: { measure: "samples", where: { status: "5xx" } },
        },
      },
      dimensions: {
        route: { label: "Route" },
        sigilId: { label: "App", resolve: (ids) => this.names.apps(ids) },
        method: { label: "Method" },
        status: {
          label: "Status",
          values: {
            "2xx": "2xx success",
            "3xx": "3xx redirect",
            "4xx": "4xx client error",
            "5xx": "5xx server error",
          },
        },
      },
      top: "route",
    },
  });

  /**
   * Error occurrences over time, which `sigilErrorGroups` structurally
   * cannot answer.
   *
   * That table holds ONE row per `(sigilId, fingerprint)` with a running
   * total, deliberately: individual occurrences are never kept, so there is
   * no series in it to plot. Its `count` is the group's ALL-TIME total, and
   * `readErrorGroups` filters on `lastSeenAt`, so a chart fed from it would
   * plot lifetime totals against a window and be wrong in a way no reader
   * could detect. Feedback #2085 asked for "a graph of count of errors,
   * typed by server/browser"; this dataset is what makes that a true graph.
   *
   * It does NOT replace `sigilErrorGroups`. That table keeps the first stack
   * sample, which needs a read before every write, and an append-only
   * dataset cannot do that. The two answer different questions and both are
   * written from `absorbErrors`.
   *
   * Cheap by construction: the sender already folds a window of identical
   * failures and sends a `count`, `absorbErrors` folds again by fingerprint,
   * and `recordMany` takes the whole envelope at once. On Workers that is
   * one `writeDataPoint` per row into Analytics Engine, not a D1 round trip
   * - which matters, because ingest latency on this path was already
   * measured as almost entirely time spent waiting (folio #1151).
   *
   * ⚠️ Both traps the other two datasets document apply here from the
   * start. Every dimension carries a NON-NULL DEFAULT, because on the
   * relational backend a later addition is `ALTER TABLE … ADD x text NOT
   * NULL`, which SQLite refuses outright on a table that already holds rows.
   * And `sigilId` is a real `db.ref` with `onDelete: "cascade"`, so deleting
   * a sigil erases its error history instead of orphaning it - the same
   * shape `views`, `vitals` and `sigilErrorGroups` all use, and the reason
   * the UI can keep telling operators to rotate rather than delete.
   */
  public readonly errors = $analytics({
    name: "sigil_errors",
    index: "sigilId",
    dimensions: z.object({
      sigilId: db.ref(z.uuid(), () => sigils.cols.id, {
        onDelete: "cascade",
      }),
      /**
       * `client` or `server`, which is the split the report asked for. A
       * dimension rather than a measure because it groups; the count is what
       * is summed.
       */
      origin: z.string().default("client"),
      /**
       * Which distinct failure. Carried so the worst-offenders list can one
       * day come from here too, and so a single runaway fingerprint is
       * visible as one rather than smeared across the origin totals.
       *
       * ⚠️ Unbounded cardinality in principle. Analytics Engine samples
       * equitably per INDEX value and the index is `sigilId`, so this does
       * not fragment the sampling; it does mean a `groupBy: ["fingerprint"]`
       * read wants a `limit`, exactly like `path` on `views`.
       */
      fingerprint: z.string().default(""),
    }),
    measures: z.object({ count: z.number() }),
    /**
     * Pinned from the first commit, so this dataset never has to learn the
     * lesson `views` learned twice. A new dimension goes on the END of this
     * list, whatever it is called, and moves nothing.
     */
    slots: {
      dimensions: ["fingerprint", "origin", "sigilId"],
      measures: ["count"],
    },
    retention: { hot: "30d", rollup: "day", cold: "400d" },
    view: {
      title: "Errors",
      unit: "errors",
      order: 5,
      metrics: {
        errors: { label: "Errors", value: "count" },
        server: {
          label: "On the server",
          value: { measure: "count", where: { origin: "server" } },
        },
        browser: {
          label: "In the browser",
          value: { measure: "count", where: { origin: "client" } },
        },
      },
      dimensions: {
        fingerprint: {
          label: "Error",
          resolve: (ids) => this.names.errors(ids),
        },
        sigilId: { label: "App", resolve: (ids) => this.names.apps(ids) },
        origin: {
          label: "Where",
          values: { server: "Server", client: "Browser" },
        },
      },
      top: "fingerprint",
    },
  });

  /**
   * One row per page view and one per engagement, kept 90 days: what
   * visitors and visits are counted from, exactly, under any filter.
   *
   * Written by `SigilIngestService.absorbViews` beside `sigil_views`, which
   * stays the long-term record of view counts and the only record of bot
   * views: a declared bot has no session or visit, so it gets no row here.
   * Every row carries its visit's dimensions, referrer and campaign
   * included (in `sigil_views` only a landing view has them), so a source
   * filter narrows every view of the visits it came from.
   *
   * `views` is 1 on a view row and `engaged` 1 on an engagement row, so a
   * sum reads either.
   */
  public readonly pageviews = $eventLog({
    name: "sigil_pageviews",
    index: "sigilId",
    schema: z.object({
      sigilId: db.ref(z.uuid(), () => sigils.cols.id, { onDelete: "cascade" }),
      sessionId: z.uuid(),
      visitId: z.uuid(),
      path: z.string().max(512),
      country: z.string().max(8),
      device: z.string().max(16),
      browser: z.string().max(16),
      os: z.string().max(16),
      referrer: z.string().max(253),
      campaign: z.string().max(64),
      traffic: z.string().max(16),
      auth: z.string().max(8),
      network: z.string().max(128).nullable().optional(),
      views: z.integer().min(0),
      engaged: z.integer().min(0),
    }),
    keep: "90d",
    view: {
      title: "Visitors",
      unit: "visitors",
      order: 3,
      metrics: {
        // People only, like the app's own Analytics tab: a crawler opens
        // more pages than anyone, and `bots` counts them apart.
        visitors: {
          label: "Visitors",
          value: {
            measure: "sessionId",
            fold: "distinct",
            where: { traffic: "human" },
          },
        },
        views: {
          label: "Page views",
          value: { measure: "views", where: { traffic: "human" } },
        },
        engaged: {
          label: "Engaged views",
          value: { measure: "engaged", where: { traffic: "human" } },
          per: { measure: "views", where: { traffic: "human" } },
          format: "percent",
        },
        bots: {
          label: "Views by bots",
          value: { measure: "views", where: { traffic: "bot" } },
        },
      },
      dimensions: {
        sigilId: { label: "App", resolve: (ids) => this.names.apps(ids) },
        path: { label: "Page" },
        referrer: { label: "Source", values: { direct: "Direct" } },
        campaign: { label: "Campaign", values: { none: "No campaign" } },
        country: { label: "Country", format: "country" },
        device: {
          label: "Device",
          values: { desktop: "Desktop", mobile: "Mobile", tablet: "Tablet" },
        },
        browser: {
          label: "Browser",
          values: {
            chrome: "Chrome",
            safari: "Safari",
            firefox: "Firefox",
            edge: "Edge",
            other: "Other",
          },
        },
        os: {
          label: "System",
          values: {
            windows: "Windows",
            macos: "macOS",
            ios: "iOS",
            android: "Android",
            linux: "Linux",
            other: "Other",
          },
        },
        auth: {
          label: "Account",
          values: { user: "Signed in", anon: "Guest" },
        },
      },
      top: "sigilId",
    },
  });
}
