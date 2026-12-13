import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { machines } from "./machines.ts";

/**
 * A machine's gauges, one row per `stats` frame. Bounded per machine by
 * `MachineService.KEEP_STATS`, oldest first.
 */
export const machineStats = $entity({
  name: "machine_stats",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    machineId: db.ref(z.uuid(), () => machines.cols.id, {
      onDelete: "cascade",
    }),
    at: z.string().max(40),
    gauges: z.record(z.string(), z.number()),
  }),
  indexes: [{ columns: ["machineId", "at"] }],
});

export type MachineStat = Infer<typeof machineStats.schema>;
