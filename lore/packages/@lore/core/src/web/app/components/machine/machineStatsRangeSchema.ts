import { z } from "alepha";

/**
 * The windows a machine's Metrics tab draws (#Q5091): the last hour, or
 * every frame Lore returns with the machine (its last 120).
 */
export const machineStatsRangeSchema = z.enum(["hour", "recent"]);
