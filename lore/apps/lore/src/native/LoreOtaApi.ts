import {
  AlephaCapacitorOtaApi,
  otaApps,
  otaBundles,
  otaChannels,
  otaDeviceOverrides,
  otaDevices,
} from "@alepha/capacitor/ota-api";
import { $module } from "alepha";
import { $repository } from "alepha/orm";

/**
 * The live updates' tables, on every instance: a migration creates them
 * whether or not the instance serves updates, so what the schema check reads
 * cannot depend on a variable.
 */
export class LoreOtaTables {
  public readonly apps = $repository(otaApps);
  public readonly bundles = $repository(otaBundles);
  public readonly channels = $repository(otaChannels);
  public readonly overrides = $repository(otaDeviceOverrides);
  public readonly devices = $repository(otaDevices);
}

/**
 * Live updates of the mobile app's web layer (#Q6174): the endpoints its
 * updater calls, and the admin's.
 *
 * Off unless `OTA_DOWNLOAD_SECRET` is set. Only the instance an app was built
 * for has updates to give it, and Lore is self-hosted: without the variable
 * no route answers, and the admin's page, which asks `can()` of an action
 * nobody registered, is not in the menu.
 *
 * @module
 */
export const LoreOtaApi = $module({
  name: "lore.ota.api",
  services: [LoreOtaTables],
  register(alepha) {
    alepha.inject(LoreOtaTables);
    if (alepha.env.OTA_DOWNLOAD_SECRET) {
      alepha.with(AlephaCapacitorOtaApi);
    }
  },
});
