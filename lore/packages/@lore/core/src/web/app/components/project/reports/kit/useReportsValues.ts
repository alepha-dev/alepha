import { useStore } from "alepha/react";

import { reportsValuesAtom } from "../../../../atoms/reportsValuesAtom.ts";
import type { ReportsFilterKey } from "../../../../services/ReportsUrlQuery.ts";

/**
 * The options of a filter whose values the open report found.
 */
export const useReportsValues = (key: ReportsFilterKey) => {
  const [values] = useStore(reportsValuesAtom);
  return values?.[key] ?? [];
};
