import { $dictionary } from "alepha/react/i18n";

import type appEn from "./locales/en.ts";

/**
 * Translation dictionaries owned by `apps/lore` (admin and in-app assistant).
 */
export class AppI18n {
  en = $dictionary({ lazy: () => import("./locales/en.ts") });
  fr = $dictionary({ lazy: () => import("./locales/fr.ts") });
}

declare module "alepha/react/i18n" {
  interface Dictionaries {
    loreApp: typeof appEn;
  }
}
