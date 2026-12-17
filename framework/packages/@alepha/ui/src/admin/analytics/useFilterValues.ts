import type { AdminAnalyticsQuery } from "alepha/api/analytics";
import { useQuery } from "alepha/react";

import {
  ANALYTICS_MAX_LIMIT,
  analyticsWhere,
  analyticsWindowBody,
} from "./analyticsModel.ts";
import type {
  AnalyticsFilterChip,
  AnalyticsTransport,
  AnalyticsWindow,
} from "./analyticsTypes.ts";

export interface FilterValue {
  value: string;
  total: number;
}

export interface FilterValuesApi {
  /**
   * Observed values per dimension, biggest first. Empty until the probe for
   * that dimension has come back.
   */
  values: Record<string, FilterValue[]>;
  loading: boolean;
}

export interface FilterValuesInput {
  transport: AnalyticsTransport;
  dataset?: string;
  dimensions: string[];
  window: AnalyticsWindow;
  filters: AnalyticsFilterChip[];
  measure: string;
  /**
   * The fold the probe reads `measure` by; `sum` unless it is a gauge.
   */
  fold?: "sum" | "min" | "max" | "last";
  open: boolean;
}

/**
 * The values a dimension actually takes, in the window being queried.
 *
 * The schema never publishes them, and the only honest source is the data.
 * The closed query language can already ask for it: group by that one
 * dimension and read the keys back. Which is also why the picker needs a
 * free-text escape hatch: this list is what was observed, not what is
 * possible.
 *
 * One probe per dimension, each ignoring the filter already set on its own
 * dimension: reopening the `country` filter must still offer every country,
 * not only the one it is currently pinned to.
 */
export const useFilterValues = (input: FilterValuesInput): FilterValuesApi => {
  const transport = input.transport;
  const fold = input.fold ?? "sum";
  const enabled =
    input.open && Boolean(input.dataset) && Boolean(input.measure);

  const key = JSON.stringify([
    input.dataset,
    input.window,
    input.filters,
    input.measure,
    input.dimensions,
    fold,
  ]);

  const query = useQuery<{
    key: string;
    values: Record<string, FilterValue[]>;
  }>(
    {
      enabled,
      handler: async () => {
        const dataset = input.dataset!;
        const measure = input.measure;
        const read = async (dim: string): Promise<[string, FilterValue[]]> => {
          const body: AdminAnalyticsQuery = {
            ...analyticsWindowBody(input.window),
            where: analyticsWhere(
              input.filters.filter((entry) => entry.dim !== dim),
            ),
            groupBy: [dim],
            select: { [measure]: fold },
            orderBy: { key: measure, direction: "desc" },
            limit: ANALYTICS_MAX_LIMIT,
          };
          const result = await transport.queryDataset(dataset, body);
          return [
            dim,
            result.rows.map((row) => ({
              value: String(row[dim]),
              total: Number(row[measure] ?? 0),
            })),
          ];
        };

        const entries = await Promise.all(
          input.dimensions.map((dim) =>
            read(dim).catch((): [string, FilterValue[]] => [dim, []]),
          ),
        );
        return { key, values: Object.fromEntries(entries) };
      },
      onError: () => {},
    },
    [transport, enabled, key],
  );

  // Keyed by the query it answers so a stale window's counts are never
  // rendered as if they were current.
  const ready = query.data?.key === key;
  return { values: ready ? query.data!.values : {}, loading: !ready };
};
