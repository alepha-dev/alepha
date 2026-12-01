import { useI18n } from "alepha/react/i18n";
import { ArrowDownUp } from "lucide-react";

import { Button } from "../core/Button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../core/DropdownMenu.tsx";
import type {
  DataTableNamedSort,
  DataTableSortMenu,
  SortState,
} from "./dataTableTypes.ts";

export interface DataTableSortMenuButtonProps {
  menu: DataTableSortMenu;
  /**
   * The sort in force, the table's state.
   */
  sort: SortState | null;
  onSort: (sort: SortState | null) => void;
}

/**
 * The toolbar's "Sort: Newest" button and the menu of named orders it opens,
 * the one in force ticked, the menu's explanation at its foot.
 */
export const DataTableSortMenuButton = (
  props: DataTableSortMenuButtonProps,
) => {
  const { tr } = useI18n();
  const items = props.menu.items;
  const current = items.findIndex((item) => sameSort(item, props.sort));
  const name =
    current >= 0
      ? items[current].label
      : tr("dataTable.sortMenu.custom", { default: "Custom" });
  const footer = props.menu.footer;
  const hasFooter = footer != null && footer !== false && footer !== "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="outlined"
            className="bg-background h-9 px-3"
            data-sort-menu=""
          />
        }
      >
        <ArrowDownUp className="size-4" aria-hidden />
        {tr("dataTable.sortMenu.button", {
          default: "Sort: $1",
          args: [name],
        })}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuRadioGroup
          value={current >= 0 ? String(current) : ""}
          onValueChange={(value) => {
            const item = items[Number(value)];
            if (item) props.onSort(item.sort);
          }}
        >
          {items.map((item, index) => {
            const Icon = item.icon;
            return (
              <DropdownMenuRadioItem key={item.label} value={String(index)}>
                {Icon ? <Icon className="size-4" /> : null}
                {item.label}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
        {hasFooter ? (
          <>
            <DropdownMenuSeparator />
            <div
              data-sort-menu-footer=""
              className="text-muted-foreground max-w-64 px-1.5 py-1 text-xs whitespace-normal"
            >
              {footer}
            </div>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * Whether a named order is the one in force.
 */
const sameSort = (item: DataTableNamedSort, sort: SortState | null) =>
  item.sort === null
    ? sort === null
    : sort !== null &&
      item.sort.field === sort.field &&
      item.sort.direction === sort.direction;
