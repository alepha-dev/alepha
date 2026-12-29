import { useState } from "react";

import { groupDataTableRows } from "./dataTableEmptyState.ts";
import type { DataTableGroupBy } from "./dataTableTypes.ts";

export interface UseDataTableGroupsOptions<T> {
  data: T[];
  groupBy: DataTableGroupBy<T> | undefined;
  /**
   * Each group's row count over every page (static rows).
   */
  groupCounts: Record<string, number> | undefined;
}

export interface DataTableGroupView {
  key: string;
  /**
   * Its rows, as indexes into `data`, so a row keeps its key, selection and
   * motion.
   */
  indexes: number[];
  count: number;
  collapsed: boolean;
  /**
   * Rows of `groupBy.groups`' count that `data` does not hold.
   */
  missing: number;
  toggle: () => void;
}

/**
 * The groups a grouped table draws, on a desktop and on a phone alike: those
 * of the rows, or the ones the caller counted (`groupBy.groups`), each folded
 * or open. `undefined` for a table that does not group.
 */
export const useDataTableGroups = <T>(
  options: UseDataTableGroupsOptions<T>,
): DataTableGroupView[] | undefined => {
  const { data, groupBy, groupCounts } = options;
  // The groups the reader flipped from the default (open, or folded under
  // `defaultCollapsed`). Not stored: a reload shows the default again.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(NO_KEYS);
  if (!groupBy) return undefined;

  const loaded = groupDataTableRows(data, groupBy);
  const rowsOf = new Map(loaded.map((it) => [it.key, it.indexes]));
  const counted = new Map(groupBy.groups?.map((it) => [it.key, it.count]));
  // A loaded row whose group was not counted (it moved since) is still drawn.
  const keys = [
    ...counted.keys(),
    ...loaded.map((it) => it.key).filter((key) => !counted.has(key)),
  ];
  const isCollapsed = (key: string) =>
    groupBy.expanded
      ? !groupBy.expanded.has(key)
      : (groupBy.defaultCollapsed ?? false) !== flipped.has(key);

  return keys.map((key) => {
    const indexes = rowsOf.get(key) ?? [];
    const total = counted.get(key);
    const collapsed = isCollapsed(key);
    return {
      key,
      indexes,
      count: total ?? groupCounts?.[key] ?? indexes.length,
      collapsed,
      missing: Math.max(0, (total ?? 0) - indexes.length),
      toggle: () => {
        if (!groupBy.expanded) {
          setFlipped((previous) => toggled(previous, key));
        }
        groupBy.onExpandedChange?.(
          new Set(
            keys.filter((it) => (it === key ? collapsed : !isCollapsed(it))),
          ),
        );
      },
    };
  });
};

const NO_KEYS: ReadonlySet<string> = new Set();

const toggled = (
  keys: ReadonlySet<string>,
  key: string,
): ReadonlySet<string> => {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
};
