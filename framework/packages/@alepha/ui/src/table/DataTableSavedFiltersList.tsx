import { useI18n } from "alepha/react/i18n";
import { Bookmark, Trash2 } from "lucide-react";

import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../core/DropdownMenu.tsx";
import type { DataTableSavedFilters } from "./useDataTableSavedFilters.ts";

export interface DataTableSavedFiltersListProps {
  saved: DataTableSavedFilters;
}

/**
 * The saved filter sets as menu items, one click to apply one, and under them
 * a submenu that removes one: a button inside an item could not be reached
 * from the keyboard.
 */
export const DataTableSavedFiltersList = (
  props: DataTableSavedFiltersListProps,
) => {
  const { tr } = useI18n();
  const { sets, load, remove } = props.saved;

  return (
    <>
      <DropdownMenuGroup
        aria-label={tr("dataTable.loadFilters", { default: "Load filters" })}
      >
        {sets.map((set) => (
          <DropdownMenuItem key={set.name} onClick={() => load(set)}>
            <Bookmark className="size-4" />
            <span className="truncate">{set.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Trash2 className="size-4" />
          {tr("dataTable.removeFilters", { default: "Remove saved filters" })}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="max-w-80">
          {sets.map((set) => (
            <DropdownMenuItem
              key={set.name}
              variant="destructive"
              onClick={() => void remove(set)}
            >
              <Trash2 className="size-4" />
              <span className="truncate">{set.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  );
};
