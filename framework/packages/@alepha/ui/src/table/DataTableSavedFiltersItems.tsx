import { useI18n } from "alepha/react/i18n";
import { Bookmark, BookmarkPlus } from "lucide-react";

import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../core/DropdownMenu.tsx";
import { DataTableSavedFiltersList } from "./DataTableSavedFiltersList.tsx";
import {
  type DataTableSavedFiltersSource,
  useDataTableSavedFilters,
} from "./useDataTableSavedFilters.ts";

export interface DataTableSavedFiltersItemsProps {
  source: DataTableSavedFiltersSource;
}

/**
 * Save filters and Load filters, as menu items. Load is there once a set is
 * saved. A component of its own, so what is saved is read when the menu opens.
 */
export const DataTableSavedFiltersItems = (
  props: DataTableSavedFiltersItemsProps,
) => {
  const { tr } = useI18n();
  const saved = useDataTableSavedFilters(props.source);

  return (
    <>
      <DropdownMenuItem
        disabled={!saved.canSave}
        onClick={() => void saved.save()}
      >
        <BookmarkPlus className="size-4" />
        {tr("dataTable.saveFilters", { default: "Save filters" })}
      </DropdownMenuItem>
      {saved.sets.length > 0 && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Bookmark className="size-4" />
            {tr("dataTable.loadFilters", { default: "Load filters" })}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-w-80">
            <DataTableSavedFiltersList saved={saved} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
  );
};
