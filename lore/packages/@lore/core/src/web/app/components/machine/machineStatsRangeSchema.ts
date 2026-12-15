import { machineMetricsRangeSchema } from "../../../../api/schemas/machineResourceSchema.ts";

/**
 * The ranges a machine's Metrics tab draws (#Q5212): the last hour, day,
 * seven and thirty days, kept in `?range=`.
 */
export const machineStatsRangeSchema = machineMetricsRangeSchema;

/** The range a Metrics tab opens on, when `?range=` names none. */
export const DEFAULT_MACHINE_STATS_RANGE = "24h" as const;
