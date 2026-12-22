import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import {
  CalendarDays,
  FileText,
  FileUp,
  FolderPlus,
  Plus,
  Table2,
  Upload,
} from "lucide-react";
import type { ReactElement } from "react";

export interface FolioTreeNewMenuProps {
  commands: {
    createFolio: () => unknown;
    createTable: () => unknown;
    createCalendar: () => unknown;
    createDirectory: () => unknown;
  };
  onUpload: () => void;
  /**
   * Absent on a phone, where the import's column table has no room.
   */
  onImportCsv?: () => void;
}

/**
 * Everything the tree can create, behind its header's one `+` (#Q5963).
 */
const FolioTreeNewMenu = (props: FolioTreeNewMenuProps): ReactElement => {
  const { tr } = useI18n();
  const { commands } = props;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="minimal"
            data-testid="folio-tree-new"
            aria-label={tr("folios.editor.tree.new")}
            title={tr("folios.editor.tree.new")}
          />
        }
      >
        <Plus className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => void commands.createFolio()}>
          <FileText className="size-4" />
          {tr("folios.editor.tree.kind.text")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void commands.createTable()}>
          <Table2 className="size-4" />
          {tr("folios.editor.tree.kind.table")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void commands.createCalendar()}>
          <CalendarDays className="size-4" />
          {tr("folios.editor.tree.kind.calendar")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={props.onUpload}>
          <Upload className="size-4" />
          {tr("folios.editor.tree.upload")}
        </DropdownMenuItem>
        {props.onImportCsv && (
          <DropdownMenuItem onClick={props.onImportCsv}>
            <FileUp className="size-4" />
            {tr("folios.editor.tree.import-csv")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void commands.createDirectory()}>
          <FolderPlus className="size-4" />
          {tr("folios.editor.tree.kind.directory")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default FolioTreeNewMenu;
