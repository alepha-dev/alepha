import { REQUEST_BUCKETS, VITALS_BUCKETS } from "@alepha/lore/sigil";
import { ProjectSecurityService } from "@lore/core/api";
import { DeployAnalytics } from "@lore/ship/api";
import { appInstances, type Monitor, monitors } from "@lore/ship/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { requirementMetricDays } from "../entities/requirementMetricDays.ts";
import { type Requirement, requirements } from "../entities/requirements.ts";
import type {
  MetricStatus,
  RequirementMetric,
} from "../schemas/requirementMetricSchema.ts";

/**
 * The value of one evaluation: `value` absent with `no_data`.
 */
export interface MetricEvaluation {
  value?: number;
  status: MetricStatus;
}

/**
 * Metric requirements (#E153, #Q3773): evaluates a requirement's measure
 * from what Ship already stores (`sigil_vitals`, `sigil_requests`,
 * `uptime_probes`) and writes
 * the result on the requirement, so no screen queries the analytics. The
 * hourly job calls {@link evaluateAll}; a save calls {@link evaluateOne}.
 *
 * ⚠️ A monitor's latency percentile is a percentile of its hourly mean
 * latencies, weighted by passing probes: `uptime_probes` stores sums, and the
 * individual heartbeats are kept 100 deep, too few for a window of days.
 */
export class RequirementMetricService {
  protected readonly log = $logger();
  protected readonly requirements = $repository(requirements);
  protected readonly days = $repository(requirementMetricDays);
  protected readonly copies = $repository(appInstances);
  protected readonly monitors = $repository(monitors);
  protected readonly analytics = $inject(DeployAnalytics);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * Every metric requirement of every project, one at a time: a failure is
   * logged and the next one runs.
   */
  public async evaluateAll(): Promise<number> {
    const rows = await this.requirements.findMany({
      where: { metric: { isNotNull: true } },
    });
    let done = 0;
    for (const row of rows) {
      try {
        await this.evaluateOne(row);
        done += 1;
      } catch (error) {
        this.log.warn("Metric requirement not evaluated", {
          requirementId: row.id,
          error,
        });
      }
    }
    return done;
  }

  /**
   * Evaluate one requirement and store the result: its value, status,
   * `metricStatusSince`, `metricEvaluatedAt`, and today's row of the
   * sparkline.
   *
   * `metricStatusSince` moves only when the status differs from the last one
   * that was not "no data" (#Q6559): a gap neither moves nor starts it. A new
   * threshold is judged the same way. `previous`, the metric a save replaced,
   * starts it over when it measured something else: its date says nothing of
   * the new measure.
   */
  public async evaluateOne(
    row: Requirement,
    previous?: RequirementMetric,
  ): Promise<Requirement> {
    if (!row.metric) return row;
    const result = await this.evaluate(row.projectId, row.metric);
    const now = this.dt.nowISOString();
    const measured = result.status !== "no_data";
    const restarted =
      previous !== undefined &&
      this.measureOf(previous) !== this.measureOf(row.metric);
    const moved =
      measured &&
      (restarted ||
        !row.metricStatusSince ||
        result.status !== (await this.lastMeasuredStatus(row)));
    const since = moved ? now : restarted ? null : undefined;
    const saved = await this.requirements.updateById(row.id, {
      metricValue: result.value ?? null,
      metricStatus: result.status,
      metricEvaluatedAt: now,
      ...(since === undefined ? {} : { metricStatusSince: since }),
    } as never);
    const day = now.slice(0, 10);
    // One statement on the unique `(requirementId, day)` (#Q6422). No data
    // leaves a day that was measured as it is: its status is what the next
    // measured one is compared with.
    await this.days.upsert(
      {
        projectId: row.projectId,
        requirementId: row.id,
        day,
        value: result.value,
        status: result.status,
      },
      {
        target: ["requirementId", "day"],
        set: measured ? { value: result.value, status: result.status } : {},
      },
    );
    return saved;
  }

  /**
   * The requirement's last status that was not "no data": the stored one, or
   * after a gap the one of its last measured day.
   */
  protected async lastMeasuredStatus(
    row: Requirement,
  ): Promise<MetricStatus | undefined> {
    if (row.metricStatus !== "no_data") return row.metricStatus;
    const [day] = await this.days.findMany({
      where: { requirementId: { eq: row.id }, status: { ne: "no_data" } },
      orderBy: [{ column: "day", direction: "desc" }],
      columns: ["status"],
      limit: 1,
    });
    return day?.status;
  }

  /**
   * What a metric measures, its defaults filled in and its threshold and the
   * fields its kind ignores left out: two metrics that measure the same thing
   * have the same one.
   */
  protected measureOf(metric: RequirementMetric): string {
    const { kind } = metric;
    const onRoutes = kind === "vital" || kind === "api";
    const onCopy = onRoutes || !metric.monitorId;
    return JSON.stringify([
      kind,
      metric.windowDays ?? 7,
      kind === "availability"
        ? null
        : (metric.percentile ?? (kind === "vital" ? 75 : 95)),
      kind === "vital" ? (metric.vital ?? "lcp") : null,
      onRoutes ? metric.path || "*" : null,
      kind === "api" ? metric.method?.toUpperCase() || null : null,
      onRoutes ? null : metric.monitorId,
      onCopy ? [metric.app || null, metric.env ?? "production"] : null,
    ]);
  }

  /**
   * Whether a value meets its threshold: availability at or above it, a
   * vital or a latency at or below it.
   */
  public meets(metric: RequirementMetric, value: number): boolean {
    return metric.kind === "availability"
      ? value >= metric.threshold
      : value <= metric.threshold;
  }

  /**
   * Refuse a measure that can never have a value (#Q6555): the latency of a
   * push monitor. The app calls Lore, so there is nothing to time.
   */
  public async assertMeasurable(
    projectId: number,
    metric: RequirementMetric,
  ): Promise<void> {
    if (metric.kind !== "latency" || !metric.monitorId) return;
    const monitor = await this.monitorOf(projectId, metric);
    if (monitor?.kind !== "push") return;
    throw new BadRequestError(
      `"${monitor.name}" is a push monitor: the app calls Lore, so it has no latency. Measure its availability, or the latency of another monitor`,
    );
  }

  /**
   * One evaluation, read only. No data when the Ship option the kind needs
   * is off, the copy or monitor is missing, the monitor is a push one asked
   * for its latency, or the window holds no point.
   */
  public async evaluate(
    projectId: number,
    metric: RequirementMetric,
  ): Promise<MetricEvaluation> {
    const capabilities = await this.security.capabilitiesOf(projectId);
    const ship = capabilities.ship;
    const since = this.dt
      .now()
      .subtract(metric.windowDays ?? 7, "day")
      .toISOString();
    const value =
      metric.kind === "vital"
        ? ship?.track
          ? await this.vital(projectId, metric, since)
          : undefined
        : metric.kind === "api"
          ? ship?.track
            ? await this.api(projectId, metric, since)
            : undefined
          : ship?.uptime
            ? await this.monitor(projectId, metric, since)
            : undefined;
    if (value === undefined) return { status: "no_data" };
    return {
      value,
      status: this.meets(metric, value) ? "verified" : "failing",
    };
  }

  protected async copyOf(projectId: number, metric: RequirementMetric) {
    const [copy] = await this.copies.findMany({
      where: {
        projectId: { eq: projectId },
        env: { eq: metric.env ?? "production" },
        ...(metric.app ? { app: { eq: metric.app } } : {}),
      },
      limit: 1,
    });
    return copy;
  }

  /**
   * A path pattern as a test: `*` matches anything, the rest literally.
   */
  protected matchesPath(pattern: string | undefined, path: string): boolean {
    if (!pattern || pattern === "*") return true;
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${source}$`).test(path);
  }

  /**
   * The vital at its percentile: the upper boundary of the histogram bucket
   * the percentile lands in (the last boundary for the overflow bucket),
   * unscaled for CLS.
   */
  protected async vital(
    projectId: number,
    metric: RequirementMetric,
    since: string,
  ): Promise<number | undefined> {
    const name = metric.vital ?? "lcp";
    const copy = await this.copyOf(projectId, metric);
    if (!copy?.sigilId) return undefined;
    const result = await this.analytics.vitals.query({
      since,
      where: { sigilId: copy.sigilId, metric: name },
      groupBy: ["path", "bucket"],
      select: { samples: "sum" },
    });
    const histogram = new Map<number, number>();
    for (const row of result.rows) {
      if (!this.matchesPath(metric.path, String(row.path))) continue;
      const bucket = Number(row.bucket);
      histogram.set(bucket, (histogram.get(bucket) ?? 0) + Number(row.samples));
    }
    return this.bucketValue(name, histogram, metric.percentile ?? 75);
  }

  /**
   * An API latency (#Q3777): the percentile of the server's request
   * durations on the routes the pattern matches, from `sigil_requests`.
   * Only `2xx` answers count: a fast error would make a route look faster
   * than it serves.
   */
  protected async api(
    projectId: number,
    metric: RequirementMetric,
    since: string,
  ): Promise<number | undefined> {
    const copy = await this.copyOf(projectId, metric);
    if (!copy?.sigilId) return undefined;
    const method = metric.method?.toUpperCase();
    const result = await this.analytics.requests.query({
      since,
      where: {
        sigilId: copy.sigilId,
        status: "2xx",
        ...(method ? { method } : {}),
      },
      groupBy: ["route", "bucket"],
      select: { samples: "sum" },
    });
    const histogram = new Map<number, number>();
    for (const row of result.rows) {
      if (!this.matchesPath(metric.path, String(row.route))) continue;
      const bucket = Number(row.bucket);
      histogram.set(bucket, (histogram.get(bucket) ?? 0) + Number(row.samples));
    }
    return this.percentileOf(
      REQUEST_BUCKETS,
      histogram,
      metric.percentile ?? 95,
    );
  }

  /**
   * The percentile of a histogram over `boundaries`, as the upper boundary
   * of the bucket it lands in (the last one for the overflow bucket).
   */
  public percentileOf(
    boundaries: number[],
    histogram: Map<number, number>,
    percentile: number,
  ): number | undefined {
    const total = [...histogram.values()].reduce((a, b) => a + b, 0);
    if (total === 0) return undefined;
    const target = Math.ceil((percentile / 100) * total);
    let cumulative = 0;
    for (let index = 0; index <= boundaries.length; index++) {
      cumulative += histogram.get(index) ?? 0;
      if (cumulative >= target) {
        return boundaries[Math.min(index, boundaries.length - 1)];
      }
    }
    return boundaries[boundaries.length - 1];
  }

  /**
   * The percentile of a bucket histogram, as the upper boundary of the
   * bucket it lands in.
   */
  public bucketValue(
    metric: "lcp" | "inp" | "cls",
    histogram: Map<number, number>,
    percentile: number,
  ): number | undefined {
    const value = this.percentileOf(
      VITALS_BUCKETS[metric],
      histogram,
      percentile,
    );
    if (value === undefined) return undefined;
    return metric === "cls" ? value / 1000 : value;
  }

  /**
   * A monitor's availability (percentage of `up` probes) or latency (the
   * percentile of its hourly means). A push monitor's probes all read 0 ms
   * (#Q6555), so its latency has no value.
   */
  protected async monitor(
    projectId: number,
    metric: RequirementMetric,
    since: string,
  ): Promise<number | undefined> {
    const monitor = await this.monitorOf(projectId, metric);
    if (!monitor) return undefined;
    if (metric.kind === "latency" && monitor.kind === "push") return undefined;
    const monitorId = monitor.id;
    if (metric.kind === "availability") {
      const result = await this.analytics.probes.query({
        since,
        where: { monitorId },
        select: { count: "sum", up: "sum" },
      });
      const count = Number(result.rows[0]?.count ?? 0);
      if (!count) return undefined;
      return (
        Math.round((Number(result.rows[0]?.up ?? 0) / count) * 100_000) / 1000
      );
    }
    const result = await this.analytics.probes.query({
      since,
      where: { monitorId },
      groupBy: ["hour"],
      select: { up: "sum", latencyMs: "sum" },
    });
    // The sum holds passing checks only, a failed one adding 0: an hour's mean
    // is over `up`, and an hour of failures has none, or an outage would read
    // as fast (#Q6556).
    const hours = result.rows
      .filter((row) => Number(row.up ?? 0) > 0)
      .map((row) => ({
        count: Number(row.up),
        mean: Number(row.latencyMs) / Number(row.up),
      }))
      .sort((a, b) => a.mean - b.mean);
    return this.weightedPercentile(hours, metric.percentile ?? 95);
  }

  /**
   * The weighted percentile of sorted means.
   */
  public weightedPercentile(
    sorted: Array<{ count: number; mean: number }>,
    percentile: number,
  ): number | undefined {
    const total = sorted.reduce((sum, it) => sum + it.count, 0);
    if (total === 0) return undefined;
    const target = (percentile / 100) * total;
    let cumulative = 0;
    for (const it of sorted) {
      cumulative += it.count;
      if (cumulative >= target) return Math.round(it.mean);
    }
    return Math.round(sorted[sorted.length - 1].mean);
  }

  /**
   * The monitor a metric names, in its project, else the first of its app
   * copy that can answer: a latency passes over the push monitors.
   */
  protected async monitorOf(
    projectId: number,
    metric: RequirementMetric,
  ): Promise<Pick<Monitor, "id" | "name" | "kind"> | undefined> {
    const copy = metric.monitorId
      ? undefined
      : await this.copyOf(projectId, metric);
    if (!metric.monitorId && !copy) return undefined;
    const [monitor] = await this.monitors.findMany({
      where: {
        projectId: { eq: projectId },
        ...(metric.monitorId
          ? { id: { eq: metric.monitorId } }
          : {
              appInstanceId: { eq: copy?.id },
              ...(metric.kind === "latency" ? { kind: { ne: "push" } } : {}),
            }),
      },
      columns: ["id", "name", "kind"],
      limit: 1,
    });
    return monitor;
  }
}
