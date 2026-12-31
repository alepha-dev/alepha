import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { MACHINE_NEW_RUNS } from "../schemas/machineNewRunsSchema.ts";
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
    /**
     * How much of this project's unnamed work the machine takes here
     * (#E274): `auto`, `spare` or `named` (`MACHINE_NEW_RUNS`). One value
     * per project, so a lent machine can be `auto` in one and `spare` in
     * another. A machine attached or lent later starts on `auto`.
     */
    newRuns: db.default(z.enum(MACHINE_NEW_RUNS), "auto"),
  }),
  indexes: [
    { columns: ["machineId", "projectId"], unique: true },
    { columns: ["projectId"] },
  ],
});

export type MachineProject = Infer<typeof machineProjects.schema>;
