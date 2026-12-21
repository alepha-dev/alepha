import { useInject } from "alepha/react";
import { useRouter, useRouterState } from "alepha/react/router";

import type { ReportsUrl } from "../../../../../../api/schemas/reportsUrlSchema.ts";
import {
  type ReportsFilterKey,
  ReportsUrlQuery,
} from "../../../../services/ReportsUrlQuery.ts";

/**
 * Narrows the page to the row clicked, and back when it is clicked again
 * (#Q5972): the toolbar's own filter, set from the tile that shows its values.
 */
export const useReportsPick = (url: ReportsUrl) => {
  // Untyped on purpose: the active tab is any module's page.
  const router = useRouter<any>();
  const { name } = useRouterState();
  const reportsUrl = useInject(ReportsUrlQuery);
  return (filter: Exclude<ReportsFilterKey, "period" | "compare">) => ({
    picked: url[filter],
    onPick: (row: { key: string }) =>
      void router.push(name ?? "", {
        query: reportsUrl.patch(
          url,
          filter,
          url[filter] === row.key ? undefined : row.key,
        ),
      }),
  });
};
