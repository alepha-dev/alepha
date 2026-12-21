import { $module } from "alepha";
import {
  AlephaServerCors,
  CAPACITOR_ORIGINS,
  corsOptions,
} from "alepha/server/cors";

/**
 * What Lore's API answers its iOS and Android app (#E253), which calls it from
 * its WebView's own origin.
 *
 * Those two origins and no other, and never with credentials: the app sends
 * its session as a Bearer header, so a cookie has no part in it and no page of
 * the web gains anything.
 *
 * @module
 */
export const LoreMobileApi = $module({
  name: "lore.mobile.api",
  register(alepha) {
    alepha.set(corsOptions, {
      ...alepha.store.get(corsOptions),
      origin: CAPACITOR_ORIGINS,
      credentials: false,
    });
    alepha.with(AlephaServerCors);
  },
});
