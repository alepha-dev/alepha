import { useI18n } from "alepha/react/i18n";
import { ArrowDown, ArrowDownUp, ArrowUp, Check, X } from "lucide-react";

import { Button } from "../core/Button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../core/DropdownMenu.tsx";
import type { ColumnDef, SortState } from "./dataTableTypes.ts";

export interface DataTableMobileSortButtonProps<T> {
  columns: Array<[string, ColumnDef<T>]>;
  sort: SortState | null;
  onSetSort: (
    columnKey: string,
    def: ColumnDef<T>,
    direction: "asc" | "desc" | null,
  ) => void;
}

const DESC_FIRST_KEY_RE =
  /(At|Date|Time|Count|Total|Size|Amount|Price|Score|Priority|Reviews|Updated|Created)$/i;

/**
 * Auto-synthesized mobile sort picker derived from `sortable: true` columns.
 *
 * In the mobile Semantic Feed List there is no `<thead>` to tap, so this
 * control keeps every sortable column reachable in one tap from the toolbar.
 */
export const DataTableMobileSortButton = <T,>(
  props: DataTableMobileSortButtonProps<T>,
) => {
  const { tr } = useI18n();
  const sortableCols = props.columns.filter(([, def]) => def.sortable);
  if (sortableCols.length === 0) return null;

  const activeEntry = props.sort
    ? sortableCols.find(
        ([key, def]) => (def.sortKey ?? key) === props.sort?.field,
      )
    : undefined;
  const activeDirection = activeEntry ? props.sort?.direction : undefined;

  const sortLabel = tr("dataTable.sort", { default: "Sort" });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="outlined"
            className="bg-background h-9 max-w-44 gap-1.5 px-2.5 text-xs"
            data-slot="data-table-mobile-sort"
            aria-label={
              activeEntry
                ? tr("dataTable.sortMenu.button", {
                    default: "Sort: $1",
                    args: [activeEntry[1].label],
                  })
                : sortLabel
            }
          />
        }
      >
        {activeDirection === "asc" ? (
          <ArrowUp className="size-3.5 shrink-0" aria-hidden />
        ) : activeDirection === "desc" ? (
          <ArrowDown className="size-3.5 shrink-0" aria-hidden />
        ) : (
          <ArrowDownUp className="size-3.5 shrink-0" aria-hidden />
        )}
        <span className="truncate">
          {activeEntry ? activeEntry[1].label : sortLabel}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        {sortableCols.map(([key, def]) => {
          const field = def.sortKey ?? key;
          const isCurrent = props.sort?.field === field;
          const dir = isCurrent ? props.sort?.direction : null;
          const nextDir: "asc" | "desc" = isCurrent
            ? dir === "asc"
              ? "desc"
              : "asc"
            : DESC_FIRST_KEY_RE.test(field)
              ? "desc"
              : "asc";

          return (
            <DropdownMenuItem
              key={key}
              onClick={() => props.onSetSort(key, def, nextDir)}
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                {isCurrent ? <Check className="size-3.5" aria-hidden /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{def.label}</span>
              {dir === "asc" ? (
                <ArrowUp
                  className="text-muted-foreground size-3.5 shrink-0"
                  aria-hidden
                />
              ) : dir === "desc" ? (
                <ArrowDown
                  className="text-muted-foreground size-3.5 shrink-0"
                  aria-hidden
                />
              ) : null}
            </DropdownMenuItem>
          );
        })}
        {props.sort && activeEntry && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() =>
                props.onSetSort(activeEntry[0], activeEntry[1], null)
              }
            >
              <X className="size-3.5" aria-hidden />
              {tr("dataTable.sortClear", { default: "Clear sort" })}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
