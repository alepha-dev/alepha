import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { machines } from "./machines.ts";

/**
 * What happened on a machine, as it told Lore. `eventId` is the machine's
 * own id, unique per machine, so a spooled event replayed after a reconnect
 * is recorded once.
 */
export const machineEvents = $entity({
  name: "machine_events",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    machineId: db.ref(z.uuid(), () => machines.cols.id, {
      onDelete: "cascade",
    }),
    eventId: z.string().max(64),
    kind: z.string().max(64),
    at: z.string().max(40),
    data: z.record(z.string(), z.any()).optional(),
  }),
  indexes: [
    { columns: ["machineId", "eventId"], unique: true },
    { columns: ["machineId", "at"] },
  ],
});

export type MachineEvent = Infer<typeof machineEvents.schema>;
