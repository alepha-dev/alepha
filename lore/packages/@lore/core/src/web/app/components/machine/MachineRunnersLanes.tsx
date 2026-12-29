import { cn } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";

import { jobHref } from "../../../../api/schemas/jobHref.ts";
import type { MachineRunnersInventory } from "../../../../machine/schemas/machineRunnersInventorySchema.ts";
import type { MachineLane, MachineRunningJob } from "./machineRunningJobs.ts";

export interface MachineRunnersLanesProps {
  runners: MachineRunnersInventory;
  jobs: MachineRunningJob[];
  /** The Settings tab's Runners section, where the widths are changed. */
  settingsHref?: string;
}

const LANES: MachineLane[] = ["write", "read", "chat"];

/**
 * A machine's lanes on its Runners tab (#Q5300): each one's jobs running
 * of its width, and those jobs, linked to their page with the quest they
 * work and how long they have run. The jobs are Lore's queue, so a job the
 * machine's last report does not name yet still shows. The widths are
 * configuration: the header links to the Settings tab rather than editing
 * them here.
 */
const MachineRunnersLanes = (props: MachineRunnersLanesProps) => {
  const { tr } = useI18n();
  // A job's page is `@lore/prompts`' route: core names it as a string.
  const router = useRouter<any>();
  const dateTime = useInject(DateTimeProvider);
  const now = dateTime.nowMillis();
  const label = (lane: MachineLane) =>
    lane === "write"
      ? tr("machine.lane.write")
      : lane === "read"
        ? tr("machine.lane.read")
        : tr("machine.lane.chat");
  const elapsed = (startedAt?: string) => {
    if (!startedAt) return undefined;
    const minutes = Math.max(
      0,
      Math.round((now - Date.parse(startedAt)) / 60_000),
    );
    return minutes < 60
      ? tr("machine.runners.minutes", { args: [String(minutes)] })
      : tr("machine.runners.hours", {
          args: [String(Math.floor(minutes / 60)), String(minutes % 60)],
        });
  };
  return (
    <SettingsSection
      id="lanes"
      title={tr("machine.runners.lanes")}
      description={
        props.settingsHref ? (
          <Link href={props.settingsHref} className="underline">
            {tr("machine.runners.lanes.edit")}
          </Link>
        ) : undefined
      }
    >
      {LANES.map((lane) => {
        const width = props.runners.lanes?.[lane] ?? 0;
        const running = props.jobs.filter((job) => job.lane === lane);
        const share = width > 0 ? Math.min(1, running.length / width) : 0;
        return (
          <SettingsRow
            key={lane}
            label={label(lane)}
            className="sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-start"
          >
            <div
              className="flex w-full flex-col gap-2"
              data-testid={`machine-lane-${lane}`}
            >
              <div className="flex items-center gap-3">
                <span
                  className="bg-muted inline-flex h-2 w-40 overflow-hidden rounded-full"
                  aria-hidden="true"
                >
                  <span
                    className={cn(
                      "h-full rounded-full",
                      running.length > width ? "bg-warning" : "bg-primary",
                    )}
                    style={{ width: `${share * 100}%` }}
                  />
                </span>
                <span
                  className="text-muted-foreground text-xs tabular-nums"
                  data-testid={`machine-lane-${lane}-use`}
                >
                  {tr("machine.runners.lane.use", {
                    args: [String(running.length), String(width)],
                  })}
                </span>
              </div>
              {running.length > 0 && (
                <ul className="flex flex-col gap-1 text-sm">
                  {running.map((job) => (
                    <li
                      key={job.id}
                      className="flex flex-wrap items-baseline gap-2"
                    >
                      {job.readable && job.projectSlug ? (
                        <Link
                          href={
                            job.sessionRoomId || job.ciRunTarget
                              ? jobHref(job.projectSlug, job)
                              : router.path("projectJob", {
                                  params: {
                                    projectSlug: job.projectSlug,
                                    jobId: job.id,
                                  },
                                })
                          }
                          className="font-medium hover:underline"
                          data-testid="machine-lane-job"
                        >
                          {job.quest
                            ? `${job.quest.reference}${job.quest.title ? ` ${job.quest.title}` : ""}`
                            : (job.prompt ?? tr("machine.runners.job"))}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">
                          {tr("machine.runners.otherProject", {
                            args: [job.projectTitle],
                          })}
                        </span>
                      )}
                      <span className="text-muted-foreground text-xs">
                        {[
                          job.readable ? job.projectTitle : undefined,
                          job.awaitsMachine
                            ? tr("machine.runners.awaits")
                            : elapsed(job.startedAt),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
};

export default MachineRunnersLanes;
