import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { AlertTriangle, Plus } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { FolioColumnResource } from "../../../../../../api/schemas/folioColumnResourceSchema.ts";
import type { FolioRowResource } from "../../../../../../api/schemas/folioRowResourceSchema.ts";
import { folioCellText } from "./folioTableModel.ts";
import type { FolioCellConflict } from "./useFolioTable.ts";

export interface FolioTableListProps {
  columns: FolioColumnResource[];
  rows: FolioRowResource[];
  /**
   * Values refused because their row changed elsewhere: the row is marked,
   * and its sheet holds what was typed.
   */
  conflicts?: FolioCellConflict[];
  writing: boolean;
  onOpenRow: (row: FolioRowResource) => void;
  /**
   * Absent for a reader who may not write.
   */
  onAddRow?: () => void;
  renderReference: (code: string) => ReactNode;
}

/**
 * A table on a phone (#Q5966): one item per row, named by its first text
 * column, so nothing scrolls sideways. A row opens to be edited.
 */
const FolioTableList = (props: FolioTableListProps): ReactElement => {
  const { tr, lang } = useI18n();
  const title =
    props.columns.find((column) => column.type === "text") ?? props.columns[0];
  const rest = props.columns.filter((column) => column !== title);
  const references = rest.filter((column) => column.type === "reference");
  const facts = rest.filter((column) => column.type !== "reference");

  return (
    <ul data-slot="folio-table-list">
      {props.rows.map((row) => {
        const name =
          folioCellText(title, row.cells[title.id], lang) ||
          tr("folios.table.row.menu", { args: [String(row.number)] });
        const shown = facts.filter((column) => {
          const value = row.cells[column.id];
          return value !== null && value !== undefined && value !== "";
        });
        const linked = references.filter(
          (column) => typeof row.cells[column.id] === "string",
        );
        return (
          // The whole row opens it: the button lies under the content, and a
          // link in a cell stays above it.
          <li
            key={row.id}
            className="border-border relative flex items-center gap-3 border-b px-4 py-3"
          >
            <button
              type="button"
              aria-label={name}
              className="active:bg-hover absolute inset-0"
              onClick={() => props.onOpenRow(row)}
            />
            <div className="pointer-events-none relative min-w-0 flex-1">
              <div className="text-base font-medium [overflow-wrap:anywhere]">
                {name}
              </div>
              {shown.length > 0 && (
                <div className="text-muted-foreground mt-0.5 flex flex-wrap gap-x-3 text-sm">
                  {shown.map((column) => (
                    <span key={column.id} className="[overflow-wrap:anywhere]">
                      {column.name}{" "}
                      <span className="text-foreground">
                        {column.type === "checkbox"
                          ? tr(
                              row.cells[column.id] === true
                                ? "folios.table.yes"
                                : "folios.table.no",
                            )
                          : folioCellText(column, row.cells[column.id], lang)}
                      </span>
                    </span>
                  ))}
                </div>
              )}
            </div>
            {props.conflicts?.some((it) => it.rowNumber === row.number) && (
              <span
                role="img"
                aria-label={tr("folios.table.conflict-row")}
                className="text-warning shrink-0"
              >
                <AlertTriangle className="size-4" />
              </span>
            )}
            {linked.length > 0 && (
              <div className="relative flex max-w-2/5 min-w-0 flex-col items-end text-sm">
                {linked.map((column) => (
                  <span key={column.id} className="max-w-full truncate">
                    {props.renderReference(String(row.cells[column.id]))}
                  </span>
                ))}
              </div>
            )}
          </li>
        );
      })}
      {props.onAddRow && (
        <li>
          <Button
            type="button"
            variant="minimal"
            className="text-muted-foreground h-12 w-full justify-start gap-3 rounded-none px-4 text-base font-normal"
            disabled={props.writing}
            onClick={props.onAddRow}
          >
            <Plus className="size-4" />
            {tr("folios.table.row.add")}
          </Button>
        </li>
      )}
    </ul>
  );
};

export default FolioTableList;
