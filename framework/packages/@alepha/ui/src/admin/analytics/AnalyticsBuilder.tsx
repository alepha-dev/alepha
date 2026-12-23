import type { AdminDatasetDescriptor } from "alepha/api/analytics";
import { useState } from "react";

import type { AnalyticsTransport } from "./analyticsTypes.ts";
import { QueryPanel } from "./QueryPanel.tsx";
import { RequestDialog } from "./RequestDialog.tsx";
import { ResultsPane } from "./ResultsPane.tsx";
import { useAnalyticsQuery } from "./useAnalyticsQuery.ts";
import { usePanelWidth } from "./usePanelWidth.ts";

export interface AnalyticsBuilderProps {
  datasets: AdminDatasetDescriptor[];
  transport: AnalyticsTransport;
}

/**
 * A query builder over every `$analytics()` dataset the application declares.
 *
 * Datasets, dimensions and measures all come from the admin API's JSON-Schema
 * descriptors, so nothing here is app-specific. The panel reads top to bottom
 * as one sentence (`from`, `select`, `on range`, `group by`, `where`), and
 * that is possible because the query language is small and closed: `since`,
 * `until`, `select`, `groupBy`, `orderBy`, `limit`, `filters`, sums only.
 *
 * Closed is also what lets the UI refuse a query the backend would answer
 * misleadingly rather than merely warn about one. The `hour` interlock is the
 * clearest case: past a dataset's hot window the rolled tier answers in days
 * while the raw tier answers in hours, and since those are different keys they
 * would not merge: you would get a plausible-looking wrong chart instead of
 * an error.
 *
 * The layout never scrolls as a page. Only the panel's clause list, the
 * results pane (Overview) or the grid body (Table) does, which is why every
 * intermediate column below carries `min-h-0`: without it a nested `flex-1
 * min-h-0` is inert and the page grows a second scrollbar.
 */
export const AnalyticsBuilder = (props: AnalyticsBuilderProps) => {
  const { datasets, transport } = props;
  const [requestOpen, setRequestOpen] = useState(false);
  const query = useAnalyticsQuery(datasets, transport);
  const panel = usePanelWidth();

  if (!query.dataset) return null;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <QueryPanel
        datasets={datasets}
        dataset={query.dataset}
        query={query}
        transport={transport}
        width={panel.width}
        onStartResize={panel.startResize}
        onRequest={() => setRequestOpen(true)}
      />
      <ResultsPane query={query} dataset={query.dataset.name} />
      <RequestDialog
        open={requestOpen}
        onOpenChange={setRequestOpen}
        path={transport.path(query.dataset.name)}
        body={query.body}
      />
    </div>
  );
};
