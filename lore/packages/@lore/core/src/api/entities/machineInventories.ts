import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { machines } from "./machines.ts";

/**
 * The last inventory a machine sent, whole: one row per machine, replaced.
 */
export const machineInventories = $entity({
  name: "machine_inventories",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    machineId: db.ref(z.uuid(), () => machines.cols.id, {
      onDelete: "cascade",
    }),
    /** When the machine took it, on its own clock. */
    at: z.string().max(40),
    data: z.record(z.string(), z.any()),
  }),
  indexes: [{ columns: ["machineId"], unique: true }],
});

export type MachineInventory = Infer<typeof machineInventories.schema>;
