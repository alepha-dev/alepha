/**
 * Where a machine opens its link to Lore: one outbound WebSocket, the only
 * route of the machine transport that is not an `$action`.
 */
export const MACHINE_WS_PATH = "/ws/machines";

/**
 * Every machine `$action` lives under this prefix, behind `$machineAuth()`.
 * `/api/_links` lists them only to a caller holding a machine bearer or an
 * enrolment token.
 */
export const MACHINE_API_PREFIX = "/api/machines";

/**
 * The prefix of a machine's own bearer, minted at enrolment.
 */
export const MACHINE_TOKEN_PREFIX = "mch_live_";

/**
 * The modules a machine can run. `core` (the Lore link and the self-upgrade)
 * is always on and is not one of them.
 */
export const MACHINE_MODULES = ["metrics", "apps", "runners"] as const;

export type MachineModule = (typeof MACHINE_MODULES)[number];

/**
 * The prefix of a one-time enrolment token, the one a member copies from
 * Lore into `bay set lore:token`. Bay trades it at `machineEnrol` for a
 * {@link MACHINE_TOKEN_PREFIX} bearer and never sends it again.
 */
export const MACHINE_ENROLMENT_PREFIX = "mch_enr_";

/**
 * The keys of a machine's remote configuration that are secrets, as
 * colon paths. Lore seals them apart from the rest of the configuration,
 * and Bay masks them on `bay get`.
 */
export const MACHINE_CONFIG_SECRET_KEYS = [
  "apps:ingress:cloudflare:tunnelToken",
  "apps:backup:accessKeyId",
  "apps:backup:secretAccessKey",
  "apps:backup:signingKey",
  "apps:storage:accessKeyId",
  "apps:storage:secretAccessKey",
] as const;

/**
 * The section of `config.json` the machine owns: Lore never sends it, and a
 * remote config never overwrites it.
 */
export const MACHINE_LOCAL_CONFIG_SECTION = "lore";
