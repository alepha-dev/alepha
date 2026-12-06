import { $module } from "alepha";

import { offlineOptions } from "./atoms/offlineOptions.ts";
import { $serviceWorker } from "./primitives/$serviceWorker.browser.ts";
import { ServiceWorkerRegistrar } from "./services/ServiceWorkerRegistrar.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./atoms/offlineOptions.ts";
export * from "./primitives/$serviceWorker.browser.ts";
export * from "./services/OfflineWorker.ts";
export * from "./services/ServiceWorkerRegistrar.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * An Alepha app that reopens with no network, signed in (browser entry).
 *
 * Registers the worker the server serves, once the page has loaded. See the
 * server entry for the worker and its shell.
 *
 * @module alepha.react.offline
 */
export const AlephaReactOffline = $module({
  name: "alepha.react.offline",
  primitives: [$serviceWorker],
  atoms: [offlineOptions],
  services: [ServiceWorkerRegistrar],
});
