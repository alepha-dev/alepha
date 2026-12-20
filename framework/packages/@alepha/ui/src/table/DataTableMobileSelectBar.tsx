import { useI18n } from "alepha/react/i18n";

import { Button } from "../core/Button.tsx";
import { Checkbox } from "../core/Checkbox.tsx";

export interface DataTableMobileSelectBarProps {
  allSelected: boolean;
  someSelected: boolean;
  disabled?: boolean;
  selectedCount: number;
  totalCount: number;
  onToggleAll: () => void;
  onDone: () => void;
}

/**
 * Contextual sub-bar shown at the top of the mobile feed list while bulk
 * selection mode is active, replacing the desktop header's select-all checkbox.
 */
export const DataTableMobileSelectBar = (
  props: DataTableMobileSelectBarProps,
) => {
  const { tr } = useI18n();
  return (
    <div
      data-slot="data-table-mobile-select-bar"
      className="chrome flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
    >
      <label className="flex cursor-pointer items-center gap-2 select-none">
        <Checkbox
          checked={props.allSelected}
          indeterminate={props.someSelected && !props.allSelected}
          disabled={props.disabled}
          onCheckedChange={props.onToggleAll}
          aria-label={tr("dataTable.selectAll", { default: "Select all rows" })}
        />
        <span className="text-foreground font-medium tabular-nums">
          {props.selectedCount > 0
            ? tr("dataTable.selected", {
                count: props.selectedCount,
                default: "{count} selected",
              })
            : tr("dataTable.selectAll", { default: "Select all rows" })}
        </span>
      </label>
      <Button
        type="button"
        size="sm"
        variant="minimal"
        className="h-7 px-2 text-xs"
        onClick={props.onDone}
      >
        {tr("dataTable.selectModeDone", { default: "Done" })}
      </Button>
    </div>
  );
};
