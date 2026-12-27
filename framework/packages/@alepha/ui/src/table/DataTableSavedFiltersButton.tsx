import { useI18n } from "alepha/react/i18n";
import { Bookmark } from "lucide-react";

import { Button } from "../core/Button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../core/DropdownMenu.tsx";
import { DataTableSavedFiltersList } from "./DataTableSavedFiltersList.tsx";
import type { DataTableSavedFiltersSource } from "./useDataTableSavedFilters.ts";

export interface DataTableSavedFiltersButtonProps {
  source: DataTableSavedFiltersSource;
}

/**
 * The Presets menu, as a button of the phone's filter dialog.
 */
export const DataTableSavedFiltersButton = (
  props: DataTableSavedFiltersButtonProps,
) => {
  const { tr } = useI18n();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outlined" />}>
        <Bookmark className="size-4" />
        {tr("dataTable.presets", { default: "Presets" })}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-w-80">
        <DataTableSavedFiltersList source={props.source} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
