import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { machines } from "./machines.ts";
import { projects } from "./projects.ts";

/**
 * Which projects may use which machine. The home project has its row too,
 * so "the machines of a project" is one read of this table.
 */
export const machineProjects = $entity({
  name: "machine_projects",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    machineId: db.ref(z.uuid(), () => machines.cols.id, {
      onDelete: "cascade",
    }),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
  }),
  indexes: [
    { columns: ["machineId", "projectId"], unique: true },
    { columns: ["projectId"] },
  ],
});

export type MachineProject = Infer<typeof machineProjects.schema>;
