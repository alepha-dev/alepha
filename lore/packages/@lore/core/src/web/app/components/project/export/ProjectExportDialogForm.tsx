import { Button, DialogFooter } from "@alepha/ui";
import { Control, ControlDate } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Download } from "lucide-react";

import type { ExportKind } from "../../../../../api/schemas/exportKindSchema.ts";
import type { ProjectExportStart } from "../../../../../api/schemas/projectExportStartSchema.ts";
import type { I18n } from "../../../../index.ts";
import type { ProjectExportKindOption } from "./projectExportKinds.ts";

export interface ProjectExportDialogFormProps {
  offered: ReadonlyArray<ProjectExportKindOption>;
  onExport: (body: ProjectExportStart) => Promise<boolean>;
  onCancel: () => void;
  running: boolean;
}

/**
 * The fields of `ProjectExportDialog` (#Q4889): the kinds, a multi-select
 * of those offered, every one picked to start with, and Updated since. A
 * component of its own so the form is created on each opening.
 */
const ProjectExportDialogForm = (props: ProjectExportDialogFormProps) => {
  const { tr } = useI18n<I18n, "en">();
  const form = useForm({
    schema: z.object({
      kinds: z.array(z.enum(["quests", "epics", "folios"])),
      since: z.date().optional(),
    }),
    initialValues: { kinds: props.offered.map((it) => it.kind) },
    // Never submitted: the Export button reads the values.
    handler: () => {},
  });
  const values = useFormValues(form);
  const kinds = (values.kinds ?? []) as ExportKind[];

  const start = () => {
    const since =
      typeof values.since === "string" && values.since
        ? new Date(`${values.since}T00:00:00`).toISOString()
        : undefined;
    void props.onExport({
      kinds,
      format: "native",
      ...(since ? { filters: { since } } : {}),
    });
  };

  return (
    <>
      <div className="flex flex-col gap-3">
        <Control
          input={form.input.kinds}
          label={tr("project.settings.data.export.kinds")}
          checkboxes
          items={props.offered.map((it) => ({
            value: it.kind,
            label: tr(it.label),
          }))}
          data-testid="project-export-kinds"
        />
        <ControlDate
          input={form.input.since}
          label={tr("project.settings.data.export.since")}
          date
          clearable
        />
      </div>
      <DialogFooter>
        <Button variant="outlined" onClick={props.onCancel}>
          {tr("common.cancel")}
        </Button>
        <Button
          loading={props.running}
          disabled={kinds.length === 0}
          onClick={start}
          data-testid="project-export-start"
        >
          <Download className="size-4" />
          {props.running
            ? tr("project.settings.data.export.running")
            : tr("project.settings.data.export.button")}
        </Button>
      </DialogFooter>
    </>
  );
};

export default ProjectExportDialogForm;
