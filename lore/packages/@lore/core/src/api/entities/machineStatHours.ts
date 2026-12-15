import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { machines } from "./machines.ts";

/**
 * One gauge over an hour of a machine's stats frames: its sum, its extremes
 * and how many frames carried it, so an average is `sum / count`.
 */
export const machineStatHourGaugeSchema = z.object({
  sum: z.number(),
  min: z.number(),
  max: z.number(),
  count: z.integer().min(0),
});

/**
 * A machine's gauges rolled up by the hour (#Q5212), so its Metrics tab
 * draws seven and thirty days the raw frames (`machine_stats`, a day at
 * Bay's default interval) no longer hold. One row per machine and hour,
 * folded in as each frame arrives; kept `MachineStatsHistory.KEEP_DAYS`.
 */
export const machineStatHours = $entity({
  name: "machine_stat_hours",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    machineId: db.ref(z.uuid(), () => machines.cols.id, {
      onDelete: "cascade",
    }),
    /** The hour's start, UTC, on the machine's clock: `2026-12-15T18:00:00.000Z`. */
    hour: z.string().max(40),
    /** The frames folded in. */
    count: z.integer().min(0),
    gauges: z.record(z.string(), machineStatHourGaugeSchema),
  }),
  indexes: [{ columns: ["machineId", "hour"], unique: true }],
});

export type MachineStatHour = Infer<typeof machineStatHours.schema>;
