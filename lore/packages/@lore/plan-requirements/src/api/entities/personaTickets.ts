import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * Every persona sign-in ticket Lore minted (#Q4599): which persona, on which
 * copy, for whom, and its `jti`. Never the ticket itself.
 *
 * What ties a use case run to its sign-in (#Q4601): `usecase_run_record`
 * looks for the ticket minted for the same caller, persona and copy within
 * the run's window. A leaf table, cascading on its project.
 */
export const personaTickets = $entity({
  name: "persona_tickets",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    personaId: z.integer(),
    instanceId: z.uuid(),
    callerId: z.uuid().optional(),
    jti: z.string().max(64),
    expiresAt: z.datetime(),
  }),
  indexes: [
    { columns: ["projectId", "createdAt"] },
    { columns: ["personaId"] },
    { columns: ["jti"], unique: true },
  ],
});

export type PersonaTicketRow = Infer<typeof personaTickets.schema>;
