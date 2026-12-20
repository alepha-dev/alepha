import { useCallback, useMemo, useRef, useState } from "react";

export interface TableSelection<T> {
  /**
   * Selected rows across every page, keyed by `rowKey`. `size` and `has`
   * are what the table renders against.
   */
  selection: ReadonlyMap<string, T>;
  /**
   * The selected row objects across every page, always consistent with
   * `selection.size`, so a bulk action can never receive fewer rows than
   * the count shown to the user.
   */
  selectedItems: T[];
  /**
   * Number of selectable rows on the current page.
   */
  selectableCount: number;
  /**
   * Whether every selectable row of the current page is selected.
   */
  allSelected: boolean;
  /**
   * Whether some (but not all) selectable rows of the current page are
   * selected.
   */
  someSelected: boolean;
  toggleRow: (item: T) => void;
  toggleAll: () => void;
  clearSelection: () => void;
}

/**
 * Cross-page row selection for DataTable.
 *
 * Selected rows are cached as full objects (not just keys) so paging away
 * and back never desynchronizes the selection count from the items handed
 * to bulk actions. `toggleAll` operates on the current page's selectable
 * rows only; `clearSelection` drops everything.
 */
export const useTableSelection = <T>(
  data: T[],
  rowKey: (item: T) => string,
  isRowSelectable?: (item: T) => boolean,
): TableSelection<T> => {
  const [selection, setSelection] = useState<Map<string, T>>(new Map());
  const isRowSelectableRef = useRef(isRowSelectable);
  isRowSelectableRef.current = isRowSelectable;

  // Prune any row on the current page that was selected earlier and has since
  // become non-selectable (rows on other pages stay selected).
  if (isRowSelectable && selection.size > 0) {
    let staleKeys: string[] | undefined;
    for (const it of data) {
      const key = rowKey(it);
      if (selection.has(key) && !isRowSelectable(it)) {
        (staleKeys ??= []).push(key);
      }
    }
    if (staleKeys) {
      const next = new Map(selection);
      for (const key of staleKeys) next.delete(key);
      setSelection(next);
    }
  }

  const clearSelection = useCallback(() => setSelection(new Map()), []);

  const selectedItems = useMemo(
    () => Array.from(selection.values()),
    [selection],
  );

  const selectableData = isRowSelectable
    ? data.filter((it) => isRowSelectable(it))
    : data;
  const selectableCount = selectableData.length;

  const allSelected =
    selectableCount > 0 &&
    selectableData.every((it) => selection.has(rowKey(it)));
  const someSelected =
    !allSelected && selectableData.some((it) => selection.has(rowKey(it)));

  const toggleRow = useCallback(
    (item: T) => {
      setSelection((prev) => {
        const key = rowKey(item);
        if (prev.has(key)) {
          const next = new Map(prev);
          next.delete(key);
          return next;
        }
        const check = isRowSelectableRef.current;
        if (check && !check(item)) return prev;
        const next = new Map(prev);
        next.set(key, item);
        return next;
      });
    },
    [rowKey],
  );

  const toggleAll = useCallback(() => {
    setSelection((prev) => {
      const check = isRowSelectableRef.current;
      const selectable = check ? data.filter((it) => check(it)) : data;
      if (selectable.length === 0) return prev;
      const next = new Map(prev);
      const pageFullySelected = selectable.every((it) => prev.has(rowKey(it)));
      for (const it of selectable) {
        if (pageFullySelected) {
          next.delete(rowKey(it));
        } else {
          next.set(rowKey(it), it);
        }
      }
      return next;
    });
  }, [data, rowKey]);

  return {
    selection,
    selectedItems,
    selectableCount,
    allSelected,
    someSelected,
    toggleRow,
    toggleAll,
    clearSelection,
  };
};
