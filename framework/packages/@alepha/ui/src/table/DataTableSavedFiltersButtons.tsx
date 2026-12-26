import { useI18n } from "alepha/react/i18n";
import { Bookmark, BookmarkPlus } from "lucide-react";

import { Button } from "../core/Button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../core/DropdownMenu.tsx";
import { DataTableSavedFiltersList } from "./DataTableSavedFiltersList.tsx";
import {
  type DataTableSavedFiltersSource,
  useDataTableSavedFilters,
} from "./useDataTableSavedFilters.ts";

export interface DataTableSavedFiltersButtonsProps {
  source: DataTableSavedFiltersSource;
}

/**
 * Save filters and Load filters, as the buttons of the phone's filter dialog.
 */
export const DataTableSavedFiltersButtons = (
  props: DataTableSavedFiltersButtonsProps,
) => {
  const { tr } = useI18n();
  const saved = useDataTableSavedFilters(props.source);

  return (
    <>
      <Button
        type="button"
        variant="outlined"
        disabled={!saved.canSave}
        onClick={() => void saved.save()}
      >
        <BookmarkPlus className="size-4" />
        {tr("dataTable.saveFilters", { default: "Save filters" })}
      </Button>
      {saved.sets.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button type="button" variant="outlined" />}
          >
            <Bookmark className="size-4" />
            {tr("dataTable.loadFilters", { default: "Load filters" })}
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-w-80">
            <DataTableSavedFiltersList saved={saved} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
};
