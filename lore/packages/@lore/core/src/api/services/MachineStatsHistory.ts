import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import type { MachineStatsFrame } from "../../machine/schemas/machineFrameSchemas.ts";
import {
  type MachineStatHour,
  machineStatHours,
} from "../entities/machineStatHours.ts";
import { machineStats } from "../entities/machineStats.ts";
import type {
  MachineGaugeSpread,
  MachineMetricsRange,
  MachineMetricsResource,
} from "../schemas/machineResourceSchema.ts";

type Folded = { sum: number; min: number; max: number; count: number };

/**
 * A machine's gauges over time (#Q5212), for its Metrics tab.
 *
 * Two stores: the raw `stats` frames (`machine_stats`, the last
 * `MachineService.KEEP_STATS` of them, a day at Bay's default one-minute
 * interval) for the last hour and day, and their hourly roll-up
 * (`machine_stat_hours`, folded in as each frame arrives, kept
 * {@link KEEP_DAYS} days) for seven and thirty days. Either way the answer
 * is bucketed here, so a month is a few hundred points, never every frame.
 */
export class MachineStatsHistory {
  /** How long the hourly roll-up is kept. */
  public static readonly KEEP_DAYS = 31;

  /** Each range: how far back, how wide a bucket, and which store. */
  public static readonly RANGES: Record<
    MachineMetricsRange,
    { seconds: number; bucketSeconds: number; store: "raw" | "hours" }
  > = {
    "1h": { seconds: 3_600, bucketSeconds: 60, store: "raw" },
    "24h": { seconds: 86_400, bucketSeconds: 600, store: "raw" },
    "7d": { seconds: 7 * 86_400, bucketSeconds: 3_600, store: "hours" },
    "30d": { seconds: 30 * 86_400, bucketSeconds: 4 * 3_600, store: "hours" },
  };

  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly stats = $repository(machineStats);
  protected readonly hours = $repository(machineStatHours);

  /** The hour a frame's time falls in, or undefined for a time that is none. */
  public static hourOf(at: string): string | undefined {
    const millis = Date.parse(at);
    if (!Number.isFinite(millis)) return undefined;
    return new Date(millis - (millis % 3_600_000)).toISOString();
  }

  /**
   * Fold a frame into its hour's row. Never throws: the raw frame is
   * stored already, and a lost fold costs one point of a long range.
   */
  public async fold(
    machineId: string,
    frame: MachineStatsFrame,
  ): Promise<void> {
    const hour = MachineStatsHistory.hourOf(frame.at);
    if (!hour) return;
    try {
      const row = await this.hours.findOne({
        where: { machineId: { eq: machineId }, hour: { eq: hour } },
      });
      const gauges: MachineStatHour["gauges"] = { ...row?.gauges };
      for (const [key, value] of Object.entries(frame.gauges)) {
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        const it = gauges[key];
        gauges[key] = it
          ? {
              sum: it.sum + value,
              min: Math.min(it.min, value),
              max: Math.max(it.max, value),
              count: it.count + 1,
            }
          : { sum: value, min: value, max: value, count: 1 };
      }
      if (row) {
        await this.hours.updateById(row.id, {
          count: row.count + 1,
          gauges,
        });
        return;
      }
      await this.hours.create({ machineId, hour, count: 1, gauges });
      // Once an hour per machine: what is past the window goes.
      const cutoff = new Date(
        this.dateTime.nowMillis() - MachineStatsHistory.KEEP_DAYS * 86_400_000,
      ).toISOString();
      await this.hours.deleteMany({
        machineId: { eq: machineId },
        hour: { lt: cutoff },
      });
    } catch (error) {
      this.log.warn("A stats frame was not folded into its hour", {
        machineId,
        hour,
        error,
      });
    }
  }

  /** The machine's gauges over `range`, bucketed. */
  public async series(
    machineId: string,
    range: MachineMetricsRange,
  ): Promise<MachineMetricsResource> {
    const spec = MachineStatsHistory.RANGES[range];
    const now = this.dateTime.nowMillis();
    const width = spec.bucketSeconds * 1000;
    // Buckets aligned on their width, the last one holding now.
    const end = now - (now % width) + width;
    const start = end - spec.seconds * 1000;
    const from = new Date(start).toISOString();
    const hourRows = async (before?: string) =>
      (
        await this.hours.findMany({
          where: {
            machineId: { eq: machineId },
            hour: before ? { gte: from, lt: before } : { gte: from },
          },
          orderBy: [{ column: "hour", direction: "asc" }],
          limit: 2_000,
        })
      ).map((it) => ({ at: it.hour, gauges: it.gauges }));
    let rows: Array<{ at: string; gauges: Record<string, Folded> }>;
    if (spec.store === "raw") {
      rows = (
        await this.stats.findMany({
          where: { machineId: { eq: machineId }, at: { gte: from } },
          orderBy: [{ column: "at", direction: "asc" }],
          limit: 20_000,
        })
      ).map((it) => ({
        at: it.at,
        gauges: Object.fromEntries(
          Object.entries(it.gauges)
            .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
            .map(([k, v]) => [k, { sum: v, min: v, max: v, count: 1 }]),
        ),
      }));
      // The raw frames are a count, not a time: at a short interval they
      // cover less than the range, and the hourly roll-up draws the rest.
      const first = rows[0]
        ? MachineStatsHistory.hourOf(rows[0].at)
        : undefined;
      if (!first || Date.parse(first) > start) {
        rows = [...(await hourRows(first)), ...rows];
      }
    } else {
      rows = await hourRows();
    }

    const buckets = new Map<number, Record<string, Folded>>();
    const total: Record<string, Folded> = {};
    for (const row of rows) {
      const at = Date.parse(row.at);
      if (!Number.isFinite(at) || at < start) continue;
      const key = at - (at % width);
      const bucket = buckets.get(key) ?? {};
      buckets.set(key, bucket);
      for (const [gauge, it] of Object.entries(row.gauges)) {
        if (!it || it.count <= 0) continue;
        bucket[gauge] = this.merge(bucket[gauge], it);
        total[gauge] = this.merge(total[gauge], it);
      }
    }
    const [last] = await this.stats.findMany({
      where: { machineId: { eq: machineId } },
      orderBy: [{ column: "at", direction: "desc" }],
      limit: 1,
    });
    return {
      range,
      from,
      to: new Date(end).toISOString(),
      bucketSeconds: spec.bucketSeconds,
      // Every bucket of the range, an empty one with no gauge, so a chart
      // shows a gap where the machine sent nothing rather than joining
      // across it.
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
      ...(last ? { last: { at: last.at, gauges: last.gauges } } : {}),
    };
  }

  protected merge(into: Folded | undefined, it: Folded): Folded {
    return into
      ? {
          sum: into.sum + it.sum,
          min: Math.min(into.min, it.min),
          max: Math.max(into.max, it.max),
          count: into.count + it.count,
        }
      : { ...it };
  }

  protected round(value: number): number {
    return Math.round(value * 100) / 100;
  }

  protected spreadOf(
    folded: Record<string, Folded>,
  ): Record<string, MachineGaugeSpread> {
    return Object.fromEntries(
      Object.entries(folded).map(([gauge, it]) => [
        gauge,
        {
          min: this.round(it.min),
          avg: this.round(it.sum / it.count),
          max: this.round(it.max),
        },
      ]),
    );
  }
}
