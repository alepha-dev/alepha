import { $module } from "alepha";

import { offlineOptions } from "./atoms/offlineOptions.ts";
import { $serviceWorker } from "./primitives/$serviceWorker.browser.ts";
import { OfflineUserStore } from "./services/OfflineUserStore.ts";
import { ServiceWorkerRegistrar } from "./services/ServiceWorkerRegistrar.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./atoms/offlineOptions.ts";
export * from "./primitives/$serviceWorker.browser.ts";
export * from "./services/OfflineUserStore.ts";
export * from "./services/OfflineWorker.ts";
export * from "./services/ServiceWorkerRegistrar.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * An Alepha app that reopens with no network, signed in (browser entry).
 *
 * Registers the worker the server serves, once the page has loaded, and keeps
 * the signed-in user for a boot from the worker's offline shell. See the
 * server entry for the worker and its shell.
 *
 * @module alepha.react.offline
 */
export const AlephaReactOffline = $module({
  name: "alepha.react.offline",
  primitives: [$serviceWorker],
  atoms: [offlineOptions],
  services: [ServiceWorkerRegistrar, OfflineUserStore],
});
