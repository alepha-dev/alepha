import { $dictionary } from "alepha/react/i18n";

/**
 * Translation dictionaries owned by `@lore/plan-requirements`.
 */
export class PlanRequirementsI18n {
  en = $dictionary({ lazy: () => import("../../locales/en.ts") });
  fr = $dictionary({ lazy: () => import("../../locales/fr.ts") });
}
