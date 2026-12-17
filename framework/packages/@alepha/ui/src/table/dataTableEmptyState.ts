import { Inbox, SearchX } from "lucide-react";
import type { ComponentType, ReactNode, SVGProps } from "react";

import type {
  DataTableEmptyState,
  DataTableGroupBy,
} from "./dataTableTypes.ts";

export interface ResolvedDataTableEmptyState {
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}

/**
 * Resolves which empty state applies (`emptyState` vs `noMatchState`, plus
 * `emptyMessage` fallback), shared between desktop `DataTableBody` and mobile
 * `DataTableMobileList` so both views never disagree.
 */
export const resolveDataTableEmptyState = (options: {
  hasActiveFilters: boolean;
  filtersAtDefault?: boolean;
  emptyMessage?: string;
  emptyState?: DataTableEmptyState;
  noMatchState?: DataTableEmptyState;
  tr: (key: string, options?: { default?: string }) => string;
}): ResolvedDataTableEmptyState => {
  const { hasActiveFilters, filtersAtDefault, tr } = options;
  const override =
    (hasActiveFilters ? options.noMatchState : options.emptyState) ?? {};
  const Icon = override.icon ?? (hasActiveFilters ? SearchX : Inbox);
  const emptyMessage =
    hasActiveFilters && !filtersAtDefault ? undefined : options.emptyMessage;
  const title =
    override.title ??
    emptyMessage ??
    (hasActiveFilters
      ? tr("dataTable.noMatchTitle", { default: "No match" })
      : tr("dataTable.emptyTitle", { default: "No items" }));
  const description =
    override.description ??
    (emptyMessage
      ? undefined
      : hasActiveFilters
        ? tr("dataTable.noMatchDescription", {
            default: "Try adjusting or clearing the filters.",
          })
        : tr("dataTable.emptyDescription", {
            default: "Nothing here yet.",
          }));
  return {
    Icon,
    title,
    description,
    action: override.action,
  };
};

/**
 * Splits rows into the groups of a `groupBy`: in row order unless `order`
 * sorts the keys, each group holding its rows' indexes.
 */
export const groupDataTableRows = <T>(
  data: T[],
  groupBy: DataTableGroupBy<T>,
): Array<{ key: string; indexes: number[] }> => {
  const groups = new Map<string, number[]>();
  data.forEach((item, index) => {
    const key = groupBy.key(item);
    const indexes = groups.get(key);
    if (indexes) indexes.push(index);
    else groups.set(key, [index]);
  });
  const keys = [...groups.keys()];
  if (groupBy.order) keys.sort(groupBy.order);
  return keys.map((key) => ({ key, indexes: groups.get(key)! }));
};
