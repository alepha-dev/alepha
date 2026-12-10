import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { ProjectExportStart } from "../../../../../api/schemas/projectExportStartSchema.ts";
import type { I18n } from "../../../../index.ts";
import ProjectExportDialogForm from "./ProjectExportDialogForm.tsx";
import type { ProjectExportKindOption } from "./projectExportKinds.ts";

export interface ProjectExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The kinds the project's capabilities and the reader's rank allow.
   */
  offered: ReadonlyArray<ProjectExportKindOption>;
  /**
   * Starts the export; resolves `true` once the file was downloaded.
   */
  onExport: (body: ProjectExportStart) => Promise<boolean>;
  running: boolean;
}

/**
 * The export form of Settings › General (#Q4889): which kinds, and updated
 * since when. Nothing else: each kind has one format, quests and epics as
 * CSV and folios as Markdown, and several kinds come in one zip. Every kind
 * offered starts picked.
 *
 * Mounted while open only, so each opening starts from every kind picked.
 */
const ProjectExportDialog = (props: ProjectExportDialogProps) => {
  const { tr } = useI18n<I18n, "en">();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent data-testid="project-export-dialog">
        <DialogHeader>
          <DialogTitle>{tr("project.settings.data.export.title")}</DialogTitle>
          <DialogDescription>
            {tr("project.settings.data.export.dialog.description")}
          </DialogDescription>
        </DialogHeader>
        {props.open && (
          <ProjectExportDialogForm
            offered={props.offered}
            onExport={props.onExport}
            onCancel={() => props.onOpenChange(false)}
            running={props.running}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};

export default ProjectExportDialog;
