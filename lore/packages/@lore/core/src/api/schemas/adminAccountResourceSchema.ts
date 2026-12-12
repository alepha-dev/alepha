import { type Infer, z } from "alepha";

import { ACCOUNT_STATUSES } from "./accountStatuses.ts";

/**
 * One row of the instance-wide accounts list in the admin shell (#E206):
 * enough to see which project holds which provider's credential, where it
 * is lent and whether it still works. Built by hand, like the admin hosts
 * row: a field added to `accounts` must be a decision to show here.
 *
 * ⚠️ No secret, and no exception carved for the admin role.
 */
export const adminAccountResourceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  provider: z.string(),
  capabilities: z.array(z.string()),
  hint: z.string().optional(),
  status: z.enum(ACCOUNT_STATUSES),
  expiresAt: z.string().optional(),
  lastVerifiedAt: z.string().optional(),
  lastUsedAt: z.string().optional(),
  createdAt: z.string(),
  project: z.object({
    id: z.integer(),
    title: z.string(),
    slug: z.string().optional(),
  }),
  /**
   * How many other projects it is lent to.
   */
  loans: z.integer(),
  createdBy: z.object({ id: z.uuid(), name: z.string().optional() }).optional(),
});

export type AdminAccountResource = Infer<typeof adminAccountResourceSchema>;
