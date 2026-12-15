import { type Infer, z } from "alepha";

import { accountExhaustionSchema } from "./accountExhaustionSchema.ts";
import { accountQuotaWindowSchema } from "./accountQuotaWindowSchema.ts";
import { ACCOUNT_STATUSES } from "./accountStatuses.ts";

/**
 * An account as a member of a project that holds it reads it (#E206): its
 * own, or one lent to it. Built field by field in `AccountService`, so a
 * column added to `accounts` has to be a decision to show it.
 *
 * ⚠️ The secret is never here. `hint` is its last four characters, enough to
 * tell two tokens apart.
 */
export const accountResourceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  provider: z.string(),
  /**
   * The account's capabilities as this project may use them: on a loan,
   * narrowed to what was lent.
   */
  capabilities: z.array(z.string()),
  /**
   * Every capability the account has, whatever this project was lent.
   */
  accountCapabilities: z.array(z.string()),
  /**
   * The provider's non-secret metadata (a Cloudflare account id, a Claude
   * account's kind).
   */
  config: z.record(z.string(), z.any()),
  hint: z.string().optional(),
  /**
   * What the account reads as now: `revoked` once revoked, `invalid` once
   * past `expiresAt`, else what the last verification found.
   */
  status: z.enum(ACCOUNT_STATUSES),
  statusMessage: z.string().optional(),
  expiresAt: z.string().optional(),
  lastVerifiedAt: z.string().optional(),
  lastUsedAt: z.string().optional(),
  revokedAt: z.string().optional(),
  /**
   * The rate-limit windows its last jobs reported (#Q5010): no secret, a
   * usage read.
   */
  quota: z.array(accountQuotaWindowSchema).optional(),
  /**
   * Set while the account is out of credit (#Q5162): no job starts on it
   * until a job of it succeeds or a member verifies it again.
   */
  exhaustion: accountExhaustionSchema.optional(),
  createdAt: z.string(),
  createdBy: z.object({ id: z.uuid(), name: z.string().optional() }).optional(),
  /**
   * The project that holds it, and whether that is the project read from.
   */
  home: z.object({
    id: z.integer(),
    title: z.string(),
    slug: z.string().optional(),
  }),
  isHome: z.boolean(),
  /**
   * The capabilities this account is the project's default for, as a use
   * resolves them: a mark set by hand, else the oldest usable account.
   */
  defaultFor: z.array(z.string()),
  /**
   * The capabilities it was set as the default for by hand: what a caller
   * reads that must not guess between several accounts.
   */
  defaultSetFor: z.array(z.string()).optional(),
  /**
   * The projects it is lent to, each with what it was lent: on a home
   * project's own accounts only.
   */
  lentTo: z
    .array(
      z.object({
        id: z.integer(),
        title: z.string(),
        slug: z.string().optional(),
        capabilities: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

export type AccountResource = Infer<typeof accountResourceSchema>;
