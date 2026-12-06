import type { PrimitiveSide } from "alepha";
import { createPrimitive, Primitive } from "alepha";
import { KIND } from "alepha/internal";
import { reactBootOptions } from "alepha/react/router";

import type { ServiceWorkerPrimitiveOptions } from "./$serviceWorker.ts";

export type { ServiceWorkerPrimitiveOptions } from "./$serviceWorker.ts";

/**
 * Browser variant of {@link $serviceWorker}: turns the bounded boot on
 * (`reactBootOptions.offline`), so a boot from the worker's shell with no
 * network ends on the offline screen rather than waiting. The registration
 * itself is `ServiceWorkerRegistrar`'s.
 */
export const $serviceWorker = (
  options: ServiceWorkerPrimitiveOptions = {},
): ServiceWorkerPrimitive => {
  return createPrimitive(ServiceWorkerPrimitive, options);
};

export class ServiceWorkerPrimitive extends Primitive<ServiceWorkerPrimitiveOptions> {
  /**
   * `boot` for the pure controller rule: read by the prerender at boot.
   */
  public static override readonly side: PrimitiveSide = "boot";

  protected onInit() {
    this.alepha.store.mut(reactBootOptions, (options) => ({
      ...options,
      offline: true,
    }));
  }
}

$serviceWorker[KIND] = ServiceWorkerPrimitive;
