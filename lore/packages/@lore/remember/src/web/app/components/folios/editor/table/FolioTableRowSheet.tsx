import {
  Button,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  useIsMobile,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Trash2 } from "lucide-react";
import type { ReactElement } from "react";

import type { FolioColumnResource } from "../../../../../../api/schemas/folioColumnResourceSchema.ts";
import type { FolioRowResource } from "../../../../../../api/schemas/folioRowResourceSchema.ts";
import FolioTableRowField from "./FolioTableRowField.tsx";
import type { FolioCellConflict, FolioCellWrite } from "./useFolioTable.ts";

export interface FolioTableRowSheetProps {
  columns: FolioColumnResource[];
  /**
   * What a reference field offers, from the `[[#` picker.
   */
  referenceSuggestions?: Array<{ token: string; label: string }>;
  /**
   * The row open, or nothing (the sheet is closed).
   */
  row?: FolioRowResource;
  readOnly: boolean;
  /**
   * Values refused because their row changed elsewhere, kept in their field.
   */
  conflicts?: FolioCellConflict[];
  onClose: () => void;
  onWriteCell: (
    row: FolioRowResource,
    columnId: string,
    text: string,
  ) => Promise<FolioCellWrite>;
  /**
   * What a field holds that is not written yet, `undefined` once it is.
   */
  onDraft?: (columnId: string, text: string | undefined) => void;
  /**
   * Where the sheet is the only place a row is edited from: a phone.
   */
  onDelete?: (row: FolioRowResource) => void;
}

/**
 * One row, every cell editable, in a side sheet (#Q3518): what opens when an
 * entry of the calendar is clicked. The same editors as the grid, one per
 * column, each writing its cell with the row's version as it changes
 * (`FolioTableRowField`).
 */
const FolioTableRowSheet = (props: FolioTableRowSheetProps): ReactElement => {
  const { tr } = useI18n();
  const phone = useIsMobile();
  const { onDelete, row } = props;

  return (
    <Sheet
      open={row !== undefined}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <SheetContent
        side={phone ? "bottom" : "right"}
        className={
          phone
            ? "rounded-t-2xl data-[side=bottom]:max-h-[85svh]"
            : "w-[min(92vw,28rem)]"
        }
      >
        <SheetHeader>
          <SheetTitle>
            {row
              ? tr("folios.table.row.menu", { args: [String(row.number)] })
              : ""}
          </SheetTitle>
        </SheetHeader>
        {row && (
          <div className="flex flex-col gap-4 overflow-y-auto px-4 pb-6">
            {props.columns.map((column) => (
              <FolioTableRowField
                key={`${row.id}:${column.id}`}
                column={column}
                row={row}
                readOnly={props.readOnly}
                conflict={props.conflicts?.find(
                  (it) =>
                    it.rowNumber === row.number && it.columnId === column.id,
                )}
                referenceSuggestions={props.referenceSuggestions}
                onWriteCell={props.onWriteCell}
                onDraft={props.onDraft}
              />
            ))}
            {onDelete && !props.readOnly && (
              <Button
                type="button"
                variant="outlined"
                className="text-danger-text self-start"
                onClick={() => onDelete(row)}
              >
                <Trash2 className="size-4" />
                {tr("folios.table.row.delete")}
              </Button>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
};

export default FolioTableRowSheet;
