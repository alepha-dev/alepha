import { $dictionary } from "alepha/react/i18n";

/**
 * Translation dictionaries owned by `@lore/remember`.
 */
export class RememberI18n {
  en = $dictionary({ lazy: () => import("../../locales/en.ts") });
  fr = $dictionary({ lazy: () => import("../../locales/fr.ts") });
}
