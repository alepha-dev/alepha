import type { BayConfig } from "../schemas/configSchema.ts";

/**
 * The `apps` keys the apps parts read once, at start: turning apps on or
 * off, their data folder, and the proxy's address. A change to any of them
 * restarts those parts (`DaemonPart.restartOn`), so Lore's config takes
 * effect on a running Bay.
 */
export const appsRestartOn = (next: BayConfig, previous: BayConfig): boolean =>
  next.apps.enabled !== previous.apps.enabled ||
  next.apps.dataDir !== previous.apps.dataDir ||
  next.apps.proxy.bind !== previous.apps.proxy.bind ||
  next.apps.proxy.port !== previous.apps.proxy.port;
