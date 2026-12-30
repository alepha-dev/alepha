import { type Infer } from "alepha";

import { monitorHeartbeats } from "../entities/monitorHeartbeats.ts";

/**
 * One check, as it is read. The column holds 0 for a push monitor's checks,
 * which nobody timed: the app calls Lore. They are read as `null` (#Q6562).
 */
export const monitorHeartbeatResourceSchema = monitorHeartbeats.schema
  .omit({
    monitorId: true,
  })
  .extend({
    latencyMs: monitorHeartbeats.schema.shape.latencyMs
      .nullable()
      .describe("How long the check took; null for a push monitor."),
  });
export type MonitorHeartbeatResource = Infer<
  typeof monitorHeartbeatResourceSchema
>;
