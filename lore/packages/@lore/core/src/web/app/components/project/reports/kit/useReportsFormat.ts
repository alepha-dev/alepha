import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { ReportsFormat } from "./ReportsFormat.ts";

/**
 * {@link ReportsFormat}, re-rendering with the language.
 */
export const useReportsFormat = (): ReportsFormat => {
  useI18n();
  return useInject(ReportsFormat);
};
