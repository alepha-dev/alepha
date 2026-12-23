import type {
  AnalyticsFilter,
  AnalyticsFilters,
} from "./analyticsPageTypes.ts";

/**
 * The filters as the API reads them.
 */
export const analyticsWhere = (
  filters: AnalyticsFilters,
): Record<string, (string | number)[]> | undefined => {
  const entries = Object.entries(filters);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries.map(([by, it]) => [by, [it.key]]));
};

/**
 * Keeps one value of a dimension, or lets go of it when it is the one kept.
 */
export const toggleAnalyticsFilter = (
  filters: AnalyticsFilters,
  by: string,
  filter: AnalyticsFilter,
): AnalyticsFilters => {
  const { [by]: current, ...rest } = filters;
  return current?.key === filter.key ? rest : { ...rest, [by]: filter };
};
