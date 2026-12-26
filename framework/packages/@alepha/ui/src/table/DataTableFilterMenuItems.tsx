import { useI18n } from "alepha/react/i18n";
import { FunnelX, Share2 } from "lucide-react";

import { DropdownMenuItem } from "../core/DropdownMenu.tsx";
import type { DataTableFilterMenuProps } from "./DataTableFilterMenu.tsx";
import { DataTableSavedFiltersItems } from "./DataTableSavedFiltersItems.tsx";

export interface DataTableFilterMenuItemsProps extends DataTableFilterMenuProps {}

/**
 * Save, Load, Share and Reset filters, as menu items. They sit at the end of the
 * bar's Filter menu, or alone in `DataTableFilterMenu` for a table whose bar
 * has no such menu.
 */
export const DataTableFilterMenuItems = (
  props: DataTableFilterMenuItemsProps,
) => {
  const { tr } = useI18n();

  return (
    <>
      {props.saved && <DataTableSavedFiltersItems source={props.saved} />}
      {props.onShare && (
        <DropdownMenuItem
          disabled={props.activeCount === 0}
          onClick={props.onShare}
        >
          <Share2 className="size-4" />
          {tr("dataTable.shareFilters", { default: "Share filters" })}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem disabled={!props.canReset} onClick={props.onReset}>
        <FunnelX className="size-4" />
        {tr("dataTable.resetFilters", { default: "Reset filters" })}
      </DropdownMenuItem>
    </>
  );
};
