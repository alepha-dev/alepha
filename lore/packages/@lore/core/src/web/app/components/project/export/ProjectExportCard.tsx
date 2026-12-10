import { Button, Card, CardContent, cn } from "@alepha/ui";
import { settingsCardEdge } from "@alepha/ui/settings";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Download } from "lucide-react";
import { useState } from "react";

import type { ProjectExportStart } from "../../../../../api/schemas/projectExportStartSchema.ts";
import type { I18n } from "../../../../index.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { hasCapability } from "../../../services/projectCapabilities.ts";
import { canInProject } from "../../../services/projectRank.ts";
import ProjectExportDialog from "./ProjectExportDialog.tsx";
import { PROJECT_EXPORT_KINDS } from "./projectExportKinds.ts";
import { useProjectExport } from "./useProjectExport.ts";

/**
 * Settings Data card (#E198): an Export button that opens the export form
 * in a dialog (#Q4889), and the last file's download link for the day it
 * lasts. Each kind has one format: quests and epics as CSV, folios as
 * Markdown; several kinds come in one zip.
 *
 * A kind is offered only with its capability on and the reader's rank able
 * to read it; the server checks both again. The export runs as a job: the
 * dialog's button spins while it builds, then the browser downloads it and
 * the dialog closes.
 */
const ProjectExportCard = () => {
  const { tr } = useI18n<I18n, "en">();
  const [project] = useStore(currentProjectAtom);
  const { run, again, last } = useProjectExport();
  const [open, setOpen] = useState(false);
  const offered = PROJECT_EXPORT_KINDS.filter(
    (it) =>
      project &&
      hasCapability(project, it.capability) &&
      canInProject(project, it.permission),
  );

  if (!project || offered.length === 0) return null;

  const exportNow = async (body: ProjectExportStart) => {
    const result = await run.run(body);
    const done = result.ok && result.value !== undefined;
    if (done) setOpen(false);
    return done;
  };

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm">{tr("project.settings.data.title")}</span>
      <Card
        className={cn(settingsCardEdge, "gap-0 divide-y py-0")}
        data-testid="project-export-card"
      >
        <CardContent className="flex flex-wrap items-center gap-4 px-4 py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm font-medium">
              {tr("project.settings.data.export.title")}
            </span>
            <span className="text-muted-foreground text-xs">
              {tr("project.settings.data.export.subtitle")}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            {last && !run.loading && (
              <Button
                variant="minimal"
                size="sm"
                loading={again.loading}
                onClick={() => void again.run(last)}
                data-testid="project-export-again"
              >
                {last.filename}
              </Button>
            )}
            <Button
              variant="outlined"
              onClick={() => setOpen(true)}
              data-testid="project-export-open"
            >
              <Download className="size-4" />
              {tr("project.settings.data.export.button")}
            </Button>
          </div>
        </CardContent>
      </Card>
      <ProjectExportDialog
        open={open}
        onOpenChange={(next) => {
          // A running export keeps its dialog: closing would hide the
          // button saying it runs.
          if (!run.loading) setOpen(next);
        }}
        offered={offered}
        onExport={exportNow}
        running={run.loading}
      />
    </div>
  );
};

export default ProjectExportCard;
