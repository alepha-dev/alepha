import { useI18n } from "alepha/react/i18n";
import { Bookmark } from "lucide-react";

import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../core/DropdownMenu.tsx";
import { DataTableSavedFiltersList } from "./DataTableSavedFiltersList.tsx";
import type { DataTableSavedFiltersSource } from "./useDataTableSavedFilters.ts";

export interface DataTableSavedFiltersSubProps {
  source: DataTableSavedFiltersSource;
}

/**
 * The Presets submenu of the Filter menu.
 */
export const DataTableSavedFiltersSub = (
  props: DataTableSavedFiltersSubProps,
) => {
  const { tr } = useI18n();

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Bookmark className="size-4" />
        {tr("dataTable.presets", { default: "Presets" })}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-w-80">
        <DataTableSavedFiltersList source={props.source} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
};
