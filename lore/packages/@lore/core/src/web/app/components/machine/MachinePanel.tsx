import {
  Badge,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  textLinkUnderlineClassName,
} from "@alepha/ui";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { ArrowRight } from "lucide-react";

import type { HostJobController } from "../../../../api/controllers/HostJobController.ts";
import type { ProjectMachineController } from "../../../../api/controllers/ProjectMachineController.ts";
import type {
  MachineDoctorCheck,
  MachineResource,
} from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { type MachinePanelJob, machinePanelJobs } from "./machinePanelJobs.ts";
import { inventoryPart } from "./useMachine.ts";

export interface MachinePanelProps {
  /** The machine the panel is open on; none closes it. */
  machine?: MachineResource;
  project: { id: number; title: string; slug: string };
  onClose: () => void;
}

/**
 * A machine at a glance from the Machines list (#Q5277): its last jobs, the
 * apps and stacks it runs, the doctor's warnings, and a link to its page.
 * Read when it opens, never for the rows it is not open on.
 */
const MachinePanel = (props: MachinePanelProps) => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter<any>();
  const machineApi = useClient<ProjectMachineController>();
  const jobApi = useClient<HostJobController>();
  const machine = props.machine;

  const detail = useQuery(
    {
      enabled: Boolean(machine),
      key: ["machine-panel", props.project.id, machine?.id],
      handler: async () =>
        machine
          ? await machineApi.getMachine({
              params: { projectId: props.project.id, machine: machine.id },
            })
          : undefined,
    },
    [machine?.id, props.project.id],
  );
  const jobs = useQuery(
    {
      enabled: Boolean(machine),
      key: ["machine-panel-jobs", props.project.id, machine?.id],
      handler: async (): Promise<MachinePanelJob[]> =>
        machine ? await machinePanelJobs(jobApi, machine, props.project) : [],
    },
    [machine?.id, props.project.id],
  );

  const host = detail.data?.inventory as Record<string, any> | undefined;
  const checks: MachineDoctorCheck[] = Array.isArray(host?.doctor?.checks)
    ? host.doctor.checks
    : [];
  const list = inventoryPart(detail.data, "apps")?.list;
  const apps: Array<Record<string, any>> =
    machine?.modules.includes("apps") && Array.isArray(list) ? list : [];

  return (
    <Sheet
      open={Boolean(machine)}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-md"
        data-testid="machine-panel"
      >
        <SheetHeader className="border-b">
          <SheetTitle>{machine?.label ?? machine?.slug}</SheetTitle>
          {machine && (
            <Link
              href={router.path("machineOverview", {
                params: {
                  projectSlug: props.project.slug,
                  machineSlug: machine.slug,
                },
              })}
              className={`${textLinkUnderlineClassName} flex w-fit items-center gap-1 text-xs`}
              data-testid="machine-panel-open"
            >
              {tr("machines.panel.open")}
              <ArrowRight className="size-3" />
            </Link>
          )}
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
          {checks.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-muted-foreground text-xs font-medium">
                {tr("machines.panel.warnings")}
              </h3>
              <ul
                className="flex flex-col gap-1"
                data-testid="machine-panel-checks"
              >
                {checks.map((check) => (
                  <li
                    key={`${check.module}/${check.check}`}
                    className="flex items-start gap-2"
                  >
                    <Badge
                      variant="tint"
                      tone={check.level === "fail" ? "danger" : "warning"}
                    >
                      {check.module}
                    </Badge>
                    <span className="text-xs">{check.line}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="flex flex-col gap-1.5">
            <h3 className="text-muted-foreground text-xs font-medium">
              {tr("machines.panel.jobs")}
            </h3>
            {jobs.data && jobs.data.length === 0 && (
              <span className="text-muted-foreground text-xs">
                {tr("machines.panel.noJob")}
              </span>
            )}
            <ul
              className="flex flex-col gap-1.5"
              data-testid="machine-panel-jobs"
            >
              {(jobs.data ?? []).map((job) => (
                <li
                  key={job.id}
                  className="flex flex-col gap-0.5 text-xs"
                  data-testid="machine-panel-job"
                >
                  <span className="flex items-center gap-2">
                    {job.readable && job.projectSlug ? (
                      <Link
                        href={`/${job.projectSlug}/jobs/${job.id}`}
                        className={`${textLinkUnderlineClassName} truncate font-medium`}
                      >
                        {job.prompt ?? job.kind}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground truncate">
                        {job.kind}
                      </span>
                    )}
                    <Badge
                      variant="tint"
                      tone={
                        job.status === "succeeded"
                          ? "success"
                          : job.status === "running" || job.status === "queued"
                            ? "info"
                            : job.status === "cancelled"
                              ? "neutral"
                              : "danger"
                      }
                    >
                      {tr(`jobs.header.status.${job.status}` as never)}
                    </Badge>
                  </span>
                  <span className="text-muted-foreground flex gap-2">
                    <span>{job.projectTitle}</span>
                    {job.seconds !== undefined && (
                      <span className="tabular-nums">
                        {job.seconds < 60
                          ? tr("machines.panel.seconds", {
                              args: [String(Math.round(job.seconds))],
                            })
                          : tr("machines.panel.duration", {
                              args: [String(Math.round(job.seconds / 60))],
                            })}
                      </span>
                    )}
                  </span>
                  {job.killedBy === "memory" ? (
                    <span
                      className="text-danger-text"
                      data-testid="machine-panel-killed"
                    >
                      {tr("machines.panel.killed")}
                    </span>
                  ) : (
                    job.reason && (
                      <span className="text-danger-text line-clamp-2">
                        {job.reason}
                      </span>
                    )
                  )}
                </li>
              ))}
            </ul>
          </section>
          {apps.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-muted-foreground text-xs font-medium">
                {tr("machines.panel.apps")}
              </h3>
              <ul
                className="flex flex-col gap-1"
                data-testid="machine-panel-apps"
              >
                {apps.map((app) => (
                  <li
                    key={String(app.key ?? `${app.name}/${app.env}`)}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="truncate">
                      {app.stack
                        ? `${app.stack} / ${app.service ?? app.name}`
                        : `${app.name} (${app.env})`}
                    </span>
                    <Badge
                      variant="tint"
                      tone={
                        app.state === "running" || app.state === "serving"
                          ? "success"
                          : "warning"
                      }
                    >
                      {String(app.state ?? "unknown")}
                    </Badge>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default MachinePanel;
