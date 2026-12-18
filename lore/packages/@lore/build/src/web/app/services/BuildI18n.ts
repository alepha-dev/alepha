import { $dictionary } from "alepha/react/i18n";

/**
 * Translation dictionaries owned by `@lore/build`.
 */
export class BuildI18n {
  en = $dictionary({ lazy: () => import("../../locales/en.ts") });
  fr = $dictionary({ lazy: () => import("../../locales/fr.ts") });
}
