import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { accounts } from "./accounts.ts";
import { projects } from "./projects.ts";

/**
 * The projects an account serves (#E206, folio #F1596): its home's own row,
 * always, and one per project it is lent to. Every list, gate and default
 * reads this one table, so no query unions the home with the loans.
 *
 * - `capabilities` narrows a loan to some of the account's capabilities
 *   (a Cloudflare account lent for `ingress` only); absent, every capability
 *   the account has. The home row never narrows.
 * - `defaultFor` is the capabilities this account is the project's default
 *   for (`["agent"]`, `["deploy"]`): at most one row of a project holds a
 *   given capability.
 *
 * A surrogate id with `UNIQUE(accountId, projectId)`: `alepha/orm` takes a
 * single-column primary key. Both sides cascade.
 */
export const accountProjects = $entity({
  name: "account_projects",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    accountId: db.ref(z.uuid(), () => accounts.cols.id, {
      onDelete: "cascade",
    }),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    capabilities: z.array(z.string()).optional(),
    defaultFor: db.default(z.array(z.string()), []),
  }),
  indexes: [
    { columns: ["accountId", "projectId"], unique: true },
    { columns: ["projectId"] },
  ],
});

export type AccountProject = Infer<typeof accountProjects.schema>;
