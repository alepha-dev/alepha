import { $module, type Alepha } from "alepha";

import { AppI18n } from "../AppI18n.ts";
import { PhoneKeyboard } from "./PhoneKeyboard.ts";
import { PhoneScroll } from "./PhoneScroll.ts";
import { PhoneShell } from "./PhoneShell.ts";
import { PhoneTouch } from "./PhoneTouch.ts";

/**
 * A project below `md` (#Q6094): the bar at the bottom, on the website and
 * in the mobile app alike. Its styles are `phone.css`, imported by
 * `main.css`. Registered by both entries, since SSR and hydration read the
 * same shell registry.
 *
 * @module
 */
export const LorePhoneWeb = $module({
  name: "lore.phone.web",
  services: [PhoneTouch, PhoneScroll],
  register: (alepha: Alepha) => {
    alepha.inject(AppI18n);
    alepha.inject(PhoneShell);
    alepha.inject(PhoneKeyboard);
  },
});
