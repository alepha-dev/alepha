import { $hook, $inject, Alepha, AlephaError } from "alepha";
import { ReactPageProvider } from "alepha/react/router";

import { offlineOptions } from "../atoms/offlineOptions.ts";
import { ServiceWorkerPrimitive } from "../primitives/$serviceWorker.ts";

/**
 * The server side of `$serviceWorker` that is not a route.
 *
 * - On `configure`, refuses a `$page` at the worker's or the shell's path: the
 *   route would answer one of them, and which one is not obvious.
 * - With `offlineOptions.enabled` off, each page render writes it into the
 *   page's state, so the browser of a window whose server turned it off
 *   (`@alepha/desktop`, where the setting lives in the server's container
 *   only) hydrates it and registers no worker.
 */
export class OfflineServerProvider {
  protected readonly alepha = $inject(Alepha);
  protected readonly pageProvider = $inject(ReactPageProvider);

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      if (this.alepha.primitives("serviceWorker").length === 0) {
        return;
      }
      const reserved = new Set([
        ServiceWorkerPrimitive.SCRIPT_PATH,
        ServiceWorkerPrimitive.SHELL_PATH,
      ]);
      for (const page of this.pageProvider.getPages()) {
        if (reserved.has(page.match)) {
          throw new AlephaError(
            `The $page "${page.name}" claims ${page.match}, which $serviceWorker serves. Give the page another path.`,
          );
        }
      }
    },
  });

  protected readonly onRender = $hook({
    on: "react:server:render:begin",
    handler: () => {
      if (this.alepha.store.get(offlineOptions)?.enabled === false) {
        // The request's own layer: what the page's `#__ssr` carries.
        this.alepha.store.set(offlineOptions, { enabled: false });
      }
    },
  });
}
