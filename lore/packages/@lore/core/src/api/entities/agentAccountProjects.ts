import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { agentAccounts } from "./agentAccounts.ts";
import { projects } from "./projects.ts";

/**
 * The lending of an agent account (#Q4635): which other projects may run
 * jobs with it. The same bare join as `host_projects`: no role, no
 * allowlist. The home project is not lent its own accounts: it holds them.
 *
 * Lending needs `agent_account:manage` in both projects, since it hands the
 * account's token to the borrower's jobs; either side may end it. Both sides
 * cascade.
 */
export const agentAccountProjects = $entity({
  name: "agent_account_projects",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    accountId: db.ref(z.uuid(), () => agentAccounts.cols.id, {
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
    { columns: ["accountId", "projectId"], unique: true },
    { columns: ["projectId"] },
  ],
});

export type AgentAccountProject = Infer<typeof agentAccountProjects.schema>;
