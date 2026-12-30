import {
  appsConfigSchema,
  MACHINE_CONFIG_SECRET_KEYS,
  metricsConfigSchema,
  runnersConfigSchema,
  upgradeConfigSchema,
} from "@lore/core/machine";
import { type Infer, z } from "alepha";

/**
 * `config.json`: what this machine is meant to do. Written by `bay set` and
 * by Lore's remote sync, read by the daemon, never by hand-edit only (an
 * edit by hand is fine; `bay set` validates first and reloads the daemon).
 *
 * Five namespaces, one per concern: `lore` (the link), `metrics`, `apps`,
 * `runners`, `upgrade`. No `version` key: the file is validated against the
 * running Bay's schema, and a key a newer Bay wrote is kept, not refused (the
 * objects are loose), so a rollback never breaks on it.
 *
 * All but `lore` are `@lore/core/machine`'s schemas, the ones Lore validates
 * the configuration it pushes with (#Q5299); only the `lore` section, which
 * holds this machine's bearer, is Bay's alone.
 */

export const loreConfigSchema = z
  .object({
    /** Lore's address, `https://lore.alepha.app`. No link without it. */
    url: z.url().optional(),
    /**
     * This machine's bearer, `mch_live_...`. A one-time enrolment token
     * (`mch_enr_...`) put here is traded for the bearer on the next start.
     */
    token: z.string().optional(),
    /**
     * The npm registry Bay installs itself from: npmjs by default, a mirror
     * behind a proxy.
     */
    registry: z.url().optional(),
  })
  .loose();

export const configSchema = z
  .object({
    lore: loreConfigSchema.prefault({}),
    metrics: metricsConfigSchema.prefault({}),
    apps: appsConfigSchema.prefault({}),
    runners: runnersConfigSchema.prefault({}),
    upgrade: upgradeConfigSchema.prefault({}),
  })
  .loose();

export type BayConfig = Infer<typeof configSchema>;

/**
 * The keys whose values `bay get` masks unless `--reveal`, as colon paths.
 */
export const SECRET_KEYS: string[] = [
  "lore:token",
  ...MACHINE_CONFIG_SECRET_KEYS,
];

/**
 * `bay set apps true` means `bay set apps:enabled true`: a module name alone
 * is its `enabled` switch.
 */
export const MODULE_SHORTHANDS = ["metrics", "apps", "runners"];
