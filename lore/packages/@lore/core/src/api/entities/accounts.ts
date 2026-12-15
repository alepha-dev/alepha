import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { accountExhaustionSchema } from "../schemas/accountExhaustionSchema.ts";
import { accountQuotaWindowSchema } from "../schemas/accountQuotaWindowSchema.ts";
import { ACCOUNT_STATUSES } from "../schemas/accountStatuses.ts";
import { projects } from "./projects.ts";

export { ACCOUNT_STATUSES };

/**
 * An account (#E206, design folio #F1596): an external provider's credential
 * a project holds, such as a Cloudflare token or a Claude subscription, with
 * the typed capabilities it is used for (`agent`, `deploy`, `ingress`, ...).
 * Unifies what `agent_accounts` held and what Cloudflare `hosts` carried.
 *
 * A project owns N (`projectId`, its home) and may lend them to others
 * (`account_projects`, which also holds the home's own row, so every list,
 * gate and default reads one table).
 *
 * - `provider` and `capabilities` are validated on write by
 *   `AccountProviderRegistry`: the column is a plain string and a plain
 *   array, so a provider or capability a later module adds needs no
 *   migration.
 * - `config` is the provider's non-secret metadata (a Cloudflare account id,
 *   a Claude account's kind).
 * - ⚠️ `secret` is sealed with `CredentialSealService` under
 *   `ACCOUNTS_PURPOSE`, and is never returned: no schema, response, audit or
 *   log carries it. It is optional, so a provider that holds no secret (an
 *   installation id) is an account too. `hint` is its last four characters
 *   at most.
 * - `status` is what the last verification found; an `expiresAt` in the past
 *   reads as `invalid` whatever it says, and `revokedAt` as `revoked`.
 */
export const accounts = $entity({
  name: "accounts",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    name: z.string().min(1).max(64),
    provider: z.string().min(1).max(32),
    capabilities: z.array(z.string()),
    config: db.default(z.record(z.string(), z.any()), {}),
    secret: z.string().max(16_384).optional().meta({ secret: true }),
    secretKeyVersion: z.integer().optional(),
    hint: z.string().max(32).optional(),
    status: db.default(
      z.enum(ACCOUNT_STATUSES).meta({ mode: "text" }),
      "active",
    ),
    statusMessage: z.string().max(512).optional(),
    expiresAt: z.string().optional(),
    lastVerifiedAt: z.string().optional(),
    lastUsedAt: z.string().optional(),
    revokedAt: z.string().optional(),
    /**
     * The rate-limit windows its jobs last reported (#Q5010), one per
     * window: an agent account's quota, read from the job log, never from
     * a call that opens the secret.
     */
    quota: z.array(accountQuotaWindowSchema).optional(),
    /**
     * Set while the account is out of credit (#Q5162): what stopped its
     * last job, and when a job may try it again. `AccountCreditService`
     * writes and clears it. Apart from `status`, which is what a
     * verification found: a key's check cannot see its credit.
     */
    exhaustion: accountExhaustionSchema.optional(),
  }),
  indexes: [{ columns: ["projectId", "name"], unique: true }],
});

export type Account = Infer<typeof accounts.schema>;
