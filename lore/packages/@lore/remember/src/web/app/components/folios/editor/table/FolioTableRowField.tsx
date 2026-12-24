import { Checkbox } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { AlertTriangle } from "lucide-react";
import { type ReactElement, useRef, useState } from "react";

import type { FolioColumnResource } from "../../../../../../api/schemas/folioColumnResourceSchema.ts";
import type { FolioRowResource } from "../../../../../../api/schemas/folioRowResourceSchema.ts";
import FolioTableCellEditor from "./FolioTableCellEditor.tsx";
import { folioCellEditText, folioCellText } from "./folioTableModel.ts";
import type { FolioCellConflict, FolioCellWrite } from "./useFolioTable.ts";

export interface FolioTableRowFieldProps {
  column: FolioColumnResource;
  /**
   * The row as it stands, reloaded live.
   */
  row: FolioRowResource;
  readOnly: boolean;
  /**
   * This cell's value refused earlier, shown in the field, marked.
   */
  conflict?: FolioCellConflict;
  referenceSuggestions?: Array<{ token: string; label: string }>;
  onWriteCell: (
    row: FolioRowResource,
    columnId: string,
    text: string,
  ) => Promise<FolioCellWrite>;
  /**
   * What the field holds that is not written yet, `undefined` once it is.
   */
  onDraft?: (columnId: string, text: string | undefined) => void;
}

/**
 * One cell of the row sheet, its label over its editor.
 *
 * The row reloads live under the sheet, and each write of another field
 * moves its version. So a field the person is typing in keeps what they
 * typed, and the row they started from (#Q6263): it is written against that
 * version, and one changed elsewhere since is refused rather than
 * overwritten. A field nobody is typing in follows the row.
 */
const FolioTableRowField = (props: FolioTableRowFieldProps): ReactElement => {
  const { tr } = useI18n();
  const { column, conflict, row } = props;
  const value = row.cells[column.id] ?? null;
  const text = folioCellEditText(column, value);
  const shown = conflict?.value ?? text;
  const [draft, setDraft] = useState<
    | { row: FolioRowResource; before: string; shown: string; landed: number }
    | undefined
  >(undefined);
  // Beside the state: a pick from a list is typed and committed in one event,
  // before the state it sets is drawn.
  const touched = useRef(false);
  // The text sent and not answered yet: putting the old value back meanwhile
  // is a change too.
  const sent = useRef<string | undefined>(undefined);
  // Each write that landed redraws the field, on the value as stored.
  const [landed, setLanded] = useState(0);
  const base = draft ?? { row, before: text, shown, landed };

  const commit = (next: string, move: "down" | "right" | "none") => {
    // Leaving a marked field is not writing it again: Enter is, or a change.
    const write = conflict
      ? touched.current || move === "down"
      : touched.current && next !== (sent.current ?? base.before);
    touched.current = false;
    setDraft(undefined);
    props.onDraft?.(column.id, undefined);
    if (!write) return;
    sent.current = next;
    void props.onWriteCell(base.row, column.id, next).then((result) => {
      if (sent.current === next) sent.current = undefined;
      if (result === "written") setLanded((count) => count + 1);
      if (result !== "failed") return;
      // Refused for another reason: still to write, from the same row.
      touched.current = true;
      setDraft((current) => current ?? base);
      props.onDraft?.(column.id, next);
    });
  };

  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs font-medium">
        {column.name}
      </span>
      {props.readOnly ? (
        <span className="text-sm">
          {column.type === "checkbox"
            ? value === true
              ? "✓"
              : ""
            : folioCellText(column, value)}
        </span>
      ) : column.type === "checkbox" ? (
        <Checkbox
          checked={shown === "true"}
          aria-label={column.name}
          onCheckedChange={() =>
            void props.onWriteCell(
              row,
              column.id,
              // A refused box is shown as it was ticked: pressing it writes
              // that again.
              conflict?.value ?? (value === true ? "false" : "true"),
            )
          }
        />
      ) : (
        <FolioTableCellEditor
          // Kept while the person types in it, else redrawn on a new value.
          key={`${base.landed}:${base.shown}`}
          column={column}
          initial={base.shown}
          autoFocus={false}
          persistent
          framed
          referenceSuggestions={props.referenceSuggestions}
          onDraft={(next) => {
            touched.current = true;
            setDraft((current) => current ?? base);
            props.onDraft?.(column.id, next);
          }}
          onCommit={commit}
          onCancel={() => {}}
        />
      )}
      {conflict && !props.readOnly && (
        <span className="text-warning flex items-start gap-1.5 text-xs">
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          {tr("folios.table.conflict")}
        </span>
      )}
    </div>
  );
};

export default FolioTableRowField;
