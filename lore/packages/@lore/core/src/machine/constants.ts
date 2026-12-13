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
