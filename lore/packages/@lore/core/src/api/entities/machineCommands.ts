import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { hostCommandPayloadSchema } from "../schemas/hostCommandPayloadSchema.ts";
import {
  HOST_COMMAND_KINDS,
  HOST_COMMAND_STATUSES,
} from "../schemas/hostCommandValues.ts";
import { machines } from "./machines.ts";

/**
 * One command queued for one machine. The vocabulary (kinds, payload,
 * statuses) is the host commands' own: a deploy is a deploy whichever Bay
 * runs it. The id is the contract, exactly as on `host_commands`: a
 * redelivered command keeps its id and the machine runs it once.
 */
export const machineCommands = $entity({
  name: "machine_commands",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    machineId: db.ref(z.uuid(), () => machines.cols.id, {
      onDelete: "cascade",
    }),
    kind: z.enum(HOST_COMMAND_KINDS).meta({ mode: "text" }),
    status: db.default(
      z.enum(HOST_COMMAND_STATUSES).meta({ mode: "text" }),
      "pending",
    ),
    payload: hostCommandPayloadSchema,
    requestedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    timeoutSeconds: z.integer().min(1),
    sentAt: z.string().optional(),
    runningAt: z.string().optional(),
    finishedAt: z.string().optional(),
    step: z.string().max(32).optional(),
    reason: z.string().max(2000).optional(),
    /**
     * The uploaded answer. A logical reference, like
     * `host_commands.resultFileId`, for the same SQLite reason.
     */
    resultFileId: z.uuid().optional(),
  }),
  indexes: [
    { columns: ["machineId", "status"] },
    { columns: ["machineId", "createdAt"] },
  ],
});

export type MachineCommand = Infer<typeof machineCommands.schema>;
