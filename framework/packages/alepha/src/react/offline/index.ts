import { $module } from "alepha";
import { AlephaReactRouter } from "alepha/react/router";
import { AlephaServer } from "alepha/server";

import { offlineOptions } from "./atoms/offlineOptions.ts";
import { $serviceWorker } from "./primitives/$serviceWorker.ts";
import { OfflineServerProvider } from "./providers/OfflineServerProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./atoms/offlineOptions.ts";
export * from "./primitives/$serviceWorker.ts";
export * from "./providers/OfflineServerProvider.ts";
export * from "./services/OfflineWorker.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * An Alepha app that reopens with no network, signed in, after a first visit.
 *
 * Exposes the {@link $serviceWorker} primitive: a service worker whose code is
 * fixed in the framework and whose bytes carry the build id, and the shell it
 * boots the app from when there is no network.
 *
 * @module alepha.react.offline
 */
export const AlephaReactOffline = $module({
  name: "alepha.react.offline",
  imports: [AlephaServer, AlephaReactRouter],
  primitives: [$serviceWorker],
  atoms: [offlineOptions],
  services: [OfflineServerProvider],
});
