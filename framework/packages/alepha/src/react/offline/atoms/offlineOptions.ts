import { $atom, type Infer, z } from "alepha";

/**
 * Whether `$serviceWorker` acts.
 *
 * On by default. A package whose app is offline already turns it off:
 * `@alepha/capacitor` in a native shell (its files ship inside the app, and it
 * keeps its own session) and `@alepha/desktop` (the window loads the app's own
 * server on loopback, on a new port at every launch, so a worker registered
 * there would never be used again). Off, the browser registers no worker and
 * keeps no user on the device, and `/sw.js` answers the worker that removes
 * itself.
 *
 * Set it on `configure` at the latest: it is read when the browser registers
 * and when `/sw.js` is answered.
 */
export const offlineOptions = $atom({
  name: "alepha.react.offline.options",
  schema: z.object({
    /**
     * Register the worker and keep the signed-in user on the device.
     */
    enabled: z.boolean().default(true),
  }),
  default: {
    enabled: true,
  },
});

export type OfflineOptions = Infer<typeof offlineOptions.schema>;
