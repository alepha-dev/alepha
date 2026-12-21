import { $dictionary } from "alepha/react/i18n";

import type nativeEn from "./locales/en.ts";

/**
 * What only the mobile app says, so the website never loads it.
 */
export class NativeI18n {
  en = $dictionary({ lazy: () => import("./locales/en.ts") });
  fr = $dictionary({ lazy: () => import("./locales/fr.ts") });
}

declare module "alepha/react/i18n" {
  interface Dictionaries {
    loreNative: typeof nativeEn;
  }
}
