import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import type { MachineStatsFrame } from "../../machine/schemas/machineFrameSchemas.ts";
import { ProjectAnalytics } from "../entities/projectAnalytics.ts";
import type {
  MachineGaugeSpread,
  MachineMetricsRange,
  MachineMetricsResource,
} from "../schemas/machineResourceSchema.ts";

type Folded = { sum: number; count: number };

type Row = Record<string, string | number | null>;

/**
 * A machine's gauges over time (#Q5310), on the `machine_gauges`
 * `$analytics` dataset (`ProjectAnalytics.machineGauges`): what a `stats`
 * frame records, and what the Metrics tab and the `hostStats` tile read.
 *
 * Sum only while Lore runs on Workers (Analytics Engine samples); min, max
 * and last come back with #Q5311. Every reading is therefore a mean,
 * `sum / samples`, and every answer says whether it was `estimated` from a
 * sample.
 */
export class MachineGaugeSeries {
  /**
   * The gauges the dataset holds, by group: each gauge's measure, and the
   * one sample count the group shares. A group is recorded only from a
   * frame carrying every one of its gauges, so a mean is never dragged
   * towards zero by a frame that lacked one.
   */
  public static readonly GROUPS: ReadonlyArray<{
    samples: string;
    gauges: Record<string, string>;
  }> = [
    { samples: "cpuSamples", gauges: { "cpu.percent": "cpu" } },
    {
      samples: "memorySamples",
      gauges: {
        "memory.percent": "memory",
        "memory.used": "memoryUsed",
        "memory.total": "memoryTotal",
      },
    },
    {
      samples: "diskSamples",
      gauges: {
        "disk.percent": "disk",
        "disk.used": "diskUsed",
        "disk.total": "diskTotal",
      },
    },
    {
      samples: "loadSamples",
      gauges: { "load.1": "load1", "load.5": "load5", "load.15": "load15" },
    },
    {
      samples: "swapSamples",
      gauges: { "swap.used": "swapUsed", "swap.total": "swapTotal" },
    },
  ];

  /**
   * Each range: how far back, how wide a bucket, and the dataset's bucket
   * it groups by. Hours are the finest bucket Analytics Engine keeps, so the
   * last hour is two buckets, the one before and the one under way, which
   * together hold the last sixty minutes: sum only while Lore runs on
   * Workers (Analytics Engine samples); min, max and last, and minute
   * buckets, come back with #Q5311. Thirty days reach past the hot tier's
   * hours, so they read days.
   */
  public static readonly RANGES: Record<
    MachineMetricsRange,
    { seconds: number; bucketSeconds: number; grain: "hour" | "day" }
  > = {
    "1h": { seconds: 2 * 3_600, bucketSeconds: 3_600, grain: "hour" },
    "24h": { seconds: 86_400, bucketSeconds: 3_600, grain: "hour" },
    "7d": { seconds: 7 * 86_400, bucketSeconds: 3_600, grain: "hour" },
    "30d": { seconds: 30 * 86_400, bucketSeconds: 86_400, grain: "day" },
  };

  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly analytics = $inject(ProjectAnalytics);

  /**
   * One frame into the dataset: each group the frame carries whole, as its
   * gauges and one sample, in the hour the machine took it. A time ahead of
   * Lore's clock is clamped by `$analytics`; one that is no time at all is
   * placed now.
   */
  public async record(
    machineId: string,
    frame: MachineStatsFrame,
  ): Promise<void> {
    const row: Record<string, number> = {};
    for (const group of MachineGaugeSeries.GROUPS) {
      const values = Object.entries(group.gauges).map(
        ([gauge, measure]) => [measure, frame.gauges[gauge]] as const,
      );
      const whole = values.every(
        ([, value]) => typeof value === "number" && Number.isFinite(value),
      );
      for (const [measure, value] of values) {
        row[measure] = whole ? (value as number) : 0;
      }
      row[group.samples] = whole ? 1 : 0;
    }
    if (!Object.values(row).some((it) => it !== 0)) return;
    const at = Date.parse(frame.at);
    await this.analytics.machineGauges.record({
      machineId,
      ...row,
      ...(Number.isFinite(at) ? { at } : {}),
    });
  }

  /**
   * The machine's gauges over `range`, bucketed: every bucket of the range,
   * an empty one with no gauge, and each gauge's mean over the range. The
   * current reading is the caller's, from the `machines` row.
   *
   * A read the dataset refuses (Analytics Engine unreachable) answers an
   * empty range rather than failing the tab.
   */
  public async series(
    machineId: string,
    range: MachineMetricsRange,
  ): Promise<Omit<MachineMetricsResource, "last">> {
    const spec = MachineGaugeSeries.RANGES[range];
    const now = this.dateTime.nowMillis();
    const width = spec.bucketSeconds * 1000;
    // Buckets aligned on their width, the last one holding now.
    const end = now - (now % width) + width;
    const start = end - spec.seconds * 1000;
    const from = new Date(start).toISOString();
    const { rows, estimated, sampleInterval } = await this.query(
      machineId,
      { from },
      spec.grain,
    );

    const buckets = new Map<number, Record<string, Folded>>();
    const total: Record<string, Folded> = {};
    for (const row of rows) {
      const at = MachineGaugeSeries.millisOf(String(row[spec.grain] ?? ""));
      if (at === undefined || at < start) continue;
      const key = at - (at % width);
      const bucket = buckets.get(key) ?? {};
      buckets.set(key, bucket);
      for (const [gauge, it] of Object.entries(this.fold(row))) {
        bucket[gauge] = this.merge(bucket[gauge], it);
        total[gauge] = this.merge(total[gauge], it);
      }
    }
    return {
      range,
      from,
      to: new Date(end).toISOString(),
      bucketSeconds: spec.bucketSeconds,
      points: Array.from(
        { length: Math.round((end - start) / width) },
        (_, index) => {
          const at = start + index * width;
          return {
            at: new Date(at).toISOString(),
            gauges: this.spreadOf(buckets.get(at) ?? {}),
          };
        },
      ),
      summary: this.spreadOf(total),
      estimated: MachineGaugeSeries.sampled(estimated, sampleInterval),
      ...(sampleInterval === undefined ? {} : { sampleInterval }),
    };
  }

  /**
   * One gauge's daily means since `since`, oldest first, for the
   * `hostStats` tile, and whether they are estimated from a sample.
   */
  public async dailyMeans(
    machineId: string,
    gauge: string,
    since: string,
  ): Promise<{
    series: Array<{ at: string; value: number }>;
    estimated: boolean;
  }> {
    // `since` is a whole UTC day here: the tile's window is days.
    const { rows, estimated, sampleInterval } = await this.query(
      machineId,
      { since: since.slice(0, 10) },
      "day",
    );
    const series = rows
      .flatMap((row) => {
        const it = this.fold(row)[gauge];
        return it
          ? [{ at: String(row.day), value: this.round(it.sum / it.count) }]
          : [];
      })
      .sort((a, b) => a.at.localeCompare(b.at));
    return {
      series,
      estimated: MachineGaugeSeries.sampled(estimated, sampleInterval),
    };
  }

  /**
   * Whether figures read from the dataset are an estimate worth saying so:
   * Analytics Engine marks every read `estimated`, and a `sampleInterval`
   * of 1 means nothing was sampled after all.
   */
  public static sampled(estimated: boolean, sampleInterval?: number): boolean {
    return estimated && sampleInterval !== 1;
  }

  /** A bucket key, `2026-12-16T14` or `2026-12-16`, as millis. */
  public static millisOf(key: string): number | undefined {
    const iso =
      key.length === 13
        ? `${key}:00:00.000Z`
        : key.length === 10
          ? `${key}T00:00:00.000Z`
          : key;
    const millis = Date.parse(iso);
    return Number.isFinite(millis) ? millis : undefined;
  }

  /**
   * The dataset's sums for one machine, by `grain`: from an instant
   * (`from`, an ISO time with its offset) or a whole UTC day (`since`).
   */
  protected async query(
    machineId: string,
    window: { from: string } | { since: string },
    grain: "hour" | "day",
  ): Promise<{ rows: Row[]; estimated: boolean; sampleInterval?: number }> {
    const select: Record<string, "sum"> = {};
    for (const group of MachineGaugeSeries.GROUPS) {
      select[group.samples] = "sum";
      for (const measure of Object.values(group.gauges)) {
        select[measure] = "sum";
      }
    }
    try {
      const result = await this.analytics.machineGauges.query({
        ...window,
        where: { machineId: { inArray: [machineId] } },
        groupBy: [grain],
        select,
      });
      return {
        rows: result.rows,
        estimated: result.estimated,
        ...(result.sampleInterval === undefined
          ? {}
          : { sampleInterval: result.sampleInterval }),
      };
    } catch (error) {
      this.log.warn("A machine's gauges could not be read", {
        machineId,
        error,
      });
      return { rows: [], estimated: false };
    }
  }

  /** A row's gauges, each its sum and samples; none with no sample. */
  protected fold(row: Row): Record<string, Folded> {
    const out: Record<string, Folded> = {};
    for (const group of MachineGaugeSeries.GROUPS) {
      const count = Number(row[group.samples] ?? 0);
      if (!(count > 0)) continue;
      for (const [gauge, measure] of Object.entries(group.gauges)) {
        out[gauge] = { sum: Number(row[measure] ?? 0), count };
      }
    }
    return out;
  }

  protected merge(into: Folded | undefined, it: Folded): Folded {
    return into
      ? { sum: into.sum + it.sum, count: into.count + it.count }
      : { ...it };
  }

  protected round(value: number): number {
    return Math.round(value * 100) / 100;
  }

  /**
   * Means only: sum only while Lore runs on Workers (Analytics Engine
   * samples); min, max and last come back with #Q5311.
   */
  protected spreadOf(
    folded: Record<string, Folded>,
  ): Record<string, MachineGaugeSpread> {
    return Object.fromEntries(
      Object.entries(folded).map(([gauge, it]) => [
        gauge,
        { avg: this.round(it.sum / it.count) },
      ]),
    );
  }
}
