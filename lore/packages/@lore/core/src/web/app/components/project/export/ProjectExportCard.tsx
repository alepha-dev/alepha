import { Button, Card, CardContent, Checkbox, cn, Label } from "@alepha/ui";
import { Control, ControlDate } from "@alepha/ui/form";
import { settingsCardEdge } from "@alepha/ui/settings";
import { z } from "alepha";
import { useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Download } from "lucide-react";
import { useState } from "react";

import type { ExportKind } from "../../../../../api/schemas/exportKindSchema.ts";
import type { I18n } from "../../../../index.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { hasCapability } from "../../../services/projectCapabilities.ts";
import { canInProject } from "../../../services/projectRank.ts";
import { useProjectExport } from "./useProjectExport.ts";

/**
 * The capability each kind needs on, and the permission the reader's rank
 * needs to read it: quests and epics are Plan's, folios Remember's.
 */
const KINDS = [
  {
    kind: "quests",
    permission: "quest:read",
    capability: "plan",
    label: "project.settings.data.export.kind.quests",
  },
  {
    kind: "epics",
    permission: "epic:read",
    capability: "plan",
    label: "project.settings.data.export.kind.epics",
  },
  {
    kind: "folios",
    permission: "folio:read",
    capability: "remember",
    label: "project.settings.data.export.kind.folios",
  },
] as const;

const STATUSES = [
  ["draft", "quest.status.draft"],
  ["todo", "quest.status.todo"],
  ["in_progress", "quest.status.inProgress"],
  ["on_hold", "quest.status.onHold"],
  ["completed", "quest.status.completed"],
  ["shelved", "quest.status.shelved"],
] as const;

/**
 * Settings Data card (#E198): export the project's quests, epics and
 * folios as a zip of Markdown files, or its quests as CSV, with a status
 * and an updated-since filter. A kind is offered only with its capability
 * on and the reader's rank able to read it; the server checks both again.
 *
 * The export runs as a job: the button spins while it builds, then the
 * browser downloads it, and the card keeps a second download link for the
 * day the file lasts.
 */
const ProjectExportCard = () => {
  const { tr } = useI18n<I18n, "en">();
  const [project] = useStore(currentProjectAtom);
  const { run, again, last } = useProjectExport();
  const offered = KINDS.filter(
    (it) =>
      project &&
      hasCapability(project, it.capability) &&
      canInProject(project, it.permission),
  );
  // What the reader unticked: every kind offered is ticked to start with.
  const [unticked, setUnticked] = useState<ExportKind[]>([]);

  const form = useForm({
    schema: z.object({
      format: z.enum(["md", "csv"]),
      status: z
        .array(
          z.enum([
            "draft",
            "todo",
            "in_progress",
            "on_hold",
            "completed",
            "shelved",
          ]),
        )
        .optional(),
      since: z.date().optional(),
    }),
    initialValues: { format: "md" },
    // Never submitted: the card's button reads the values.
    handler: () => {},
  });
  const values = useFormValues(form);
  const csv = values.format === "csv";
  const chosen: ExportKind[] = offered
    .map((it) => it.kind)
    .filter((kind) => !unticked.includes(kind))
    .filter((kind) => !csv || kind === "quests");

  if (!project || offered.length === 0) return null;

  const start = () => {
    const since =
      typeof values.since === "string" && values.since
        ? new Date(`${values.since}T00:00:00`).toISOString()
        : undefined;
    void run.run({
      kinds: chosen,
      format: csv ? "csv" : "md",
      filters: {
        ...(values.status?.length ? { status: values.status } : {}),
        ...(since ? { since } : {}),
      },
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm">{tr("project.settings.data.title")}</span>
      <Card
        className={cn(settingsCardEdge, "gap-0 divide-y py-0")}
        data-testid="project-export-card"
      >
        <CardContent className="flex flex-col gap-4 px-4 py-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">
              {tr("project.settings.data.export.title")}
            </span>
            <span className="text-muted-foreground text-xs">
              {tr("project.settings.data.export.subtitle")}
            </span>
          </div>
          <div
            role="group"
            aria-label={tr("project.settings.data.export.kinds")}
            className="flex flex-wrap gap-4"
          >
            {offered.map(({ kind, label }) => (
              <Label key={kind} className="flex items-center gap-2">
                <Checkbox
                  checked={chosen.includes(kind)}
                  disabled={csv && kind !== "quests"}
                  onCheckedChange={(checked) =>
                    setUnticked((current) =>
                      checked
                        ? current.filter((it) => it !== kind)
                        : [...current, kind],
                    )
                  }
                />
                {tr(label)}
              </Label>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Control
              input={form.input.format}
              label={tr("project.settings.data.export.format")}
              segmented
              items={[
                { value: "md", label: tr("project.settings.data.export.md") },
                ...(offered.some((it) => it.kind === "quests")
                  ? [
                      {
                        value: "csv",
                        label: tr("project.settings.data.export.csv"),
                      },
                    ]
                  : []),
              ]}
            />
            {chosen.includes("quests") && (
              <Control
                input={form.input.status}
                label={tr("project.settings.data.export.status")}
                items={STATUSES.map(([value, label]) => ({
                  value,
                  label: tr(label),
                }))}
              />
            )}
            <ControlDate
              input={form.input.since}
              label={tr("project.settings.data.export.since")}
              date
              clearable
            />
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
              loading={run.loading}
              disabled={chosen.length === 0}
              onClick={start}
              data-testid="project-export-start"
            >
              <Download className="size-4" />
              {run.loading
                ? tr("project.settings.data.export.running")
                : tr("project.settings.data.export.button")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default ProjectExportCard;
