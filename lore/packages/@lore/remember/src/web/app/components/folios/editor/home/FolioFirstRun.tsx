import { Button, cn } from "@alepha/ui";
import { LoreEmptyState } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { CalendarDays, FileText, Table2 } from "lucide-react";
import { type ReactElement, useState } from "react";

import type { FolioTreeActions } from "../tree/FolioTree.tsx";

export interface FolioFirstRunProps {
  /**
   * Absent for a reader who may not write, who is only told.
   */
  actions?: FolioTreeActions;
}

/**
 * `/folios` of a project without any folio (#Q5964): Lore asleep, the three
 * things to start with, and the whole pane takes a dropped file.
 */
const FolioFirstRun = (props: FolioFirstRunProps): ReactElement => {
  const { tr } = useI18n();
  const { actions } = props;
  const [over, setOver] = useState(false);

  return (
    <div
      data-testid="folio-first-run"
      className={cn(
        "min-h-0 flex-1 transition-colors",
        over && "bg-primary/10",
      )}
      onDragOver={(event) => {
        if (!actions || ![...event.dataTransfer.types].includes("Files")) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        if (![...event.dataTransfer.types].includes("Files")) return;
        event.preventDefault();
        setOver(false);
        actions?.addFiles([...event.dataTransfer.files]);
      }}
    >
      <LoreEmptyState
        mood="asleep"
        title={
          <span className="text-xl font-semibold">
            {tr("folios.home.none")}
          </span>
        }
      >
        {actions && (
          <>
            <Button onClick={() => actions.createFolio()}>
              <FileText className="size-4" />
              {tr("folios.editor.tree.kind.text")}
            </Button>
            <Button variant="outlined" onClick={() => actions.createTable()}>
              <Table2 className="size-4" />
              {tr("folios.editor.tree.kind.table")}
            </Button>
            <Button variant="outlined" onClick={() => actions.createCalendar()}>
              <CalendarDays className="size-4" />
              {tr("folios.editor.tree.kind.calendar")}
            </Button>
            <div className="mt-3 w-full">
              <Button
                variant="minimal"
                className="text-muted-foreground"
                onClick={() => actions.upload()}
              >
                {tr("folios.home.drop")}
              </Button>
            </div>
          </>
        )}
      </LoreEmptyState>
    </div>
  );
};

export default FolioFirstRun;
