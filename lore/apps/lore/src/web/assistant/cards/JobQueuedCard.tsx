import type {
  HostJobController,
  ProjectMachineController,
} from "@lore/core/api";
import type { HostJobResource } from "@lore/core/schemas";
import { JobMoveMenu, laneOf } from "@lore/prompts/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Hourglass } from "lucide-react";

import { JobCardFormat } from "./JobCardFormat.ts";
import { useElapsed } from "./useElapsed.ts";

export interface JobQueuedCardProps {
  /**
   * The session's host job, while it is `queued`.
   */
  job: HostJobResource;
  /**
   * Once moved to another machine: a refetch of the job.
   */
  onMoved?: () => unknown;
}

/**
 * What a queued job's session shows in place of "Thinking…" (#Q5812): no
 * agent runs yet, the job waits for a slot. It names the machine and why it
 * waits (offline, its lane full, or a slot free and the job about to
 * start), how long it has waited, and how many of the project's jobs wait
 * ahead of it there, with Move to… where a move applies. It goes as soon as
 * the job runs.
 */
const JobQueuedCard = (props: JobQueuedCardProps) => {
  const { tr } = useI18n();
  const { job } = props;
  const machinesApi = useClient<ProjectMachineController>();
  const jobsApi = useClient<HostJobController>();
  const lane = laneOf(job);

  // The same read as Move to…, so the menu opens on it.
  const machines = useQuery(
    {
      key: ["project-machines", job.projectId, "move"],
      handler: () =>
        machinesApi.listMachines({ params: { projectId: job.projectId } }),
      onError: () => {},
    },
    [machinesApi, job.projectId],
  );
  // The machine's jobs in flight that this project sees: those queued
  // before this one in its lane are ahead of it.
  const inFlight = useQuery(
    {
      enabled: Boolean(job.machineId),
      key: ["job-queued-ahead", job.id, job.machineId],
      handler: () =>
        jobsApi.listProjectJobs({
          params: { projectId: job.projectId },
          query: {
            brief: true,
            machineId: job.machineId,
            endedSince: job.queuedAt,
          },
        }),
      onError: () => {},
    },
    [jobsApi, job.id, job.projectId, job.machineId, job.queuedAt],
  );

  const waitedMs = useElapsed(job.queuedAt, true, 30);
  const machine = machines.data?.items.find((it) => it.id === job.machineId);
  const slug = machine?.slug ?? job.machineSlug;
  const jobs = machine?.summary?.jobs;
  const reason = !slug
    ? tr("assistant.card.queued.noMachine")
    : !machine
      ? undefined
      : !machine.online
        ? tr("assistant.card.queued.offline", { args: [slug] })
        : jobs && jobs.running[lane] >= Math.max(1, jobs.width[lane])
          ? tr("assistant.card.queued.busy", {
              args: [
                slug,
                lane === "write"
                  ? tr("assistant.card.queued.lane.write")
                  : lane === "chat"
                    ? tr("assistant.card.queued.lane.chat")
                    : tr("assistant.card.queued.lane.read"),
                String(jobs.running[lane]),
                String(jobs.width[lane]),
              ],
            })
          : tr("assistant.card.queued.free", { args: [slug] });
  const ahead = inFlight.data
    ? inFlight.data.items.filter(
        (it) =>
          it.id !== job.id &&
          it.status === "queued" &&
          laneOf(it) === lane &&
          it.queuedAt < job.queuedAt,
      ).length
    : undefined;

  return (
    <div
      data-testid="job-queued-card"
      className="bg-card border-border me-4 max-w-md self-start overflow-hidden rounded-lg border text-xs"
    >
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <Hourglass
          aria-hidden="true"
          className="text-muted-foreground size-3.5 shrink-0"
        />
        <span className="font-medium">{tr("assistant.card.queued.title")}</span>
        {waitedMs !== undefined && (
          <span
            className="text-muted-foreground ms-auto shrink-0 tabular-nums"
            data-testid="job-queued-waited"
          >
            {tr("assistant.card.queued.waited", {
              args: [JobCardFormat.minutes(waitedMs)],
            })}
          </span>
        )}
      </div>
      <div className="text-muted-foreground flex flex-col gap-0.5 px-2.5 pt-1 pb-2">
        {reason && <span data-testid="job-queued-reason">{reason}</span>}
        {ahead !== undefined && ahead > 0 && (
          <span data-testid="job-queued-ahead">
            {tr(
              ahead === 1
                ? "assistant.card.queued.aheadOne"
                : "assistant.card.queued.ahead",
              { args: [String(ahead)] },
            )}
          </span>
        )}
      </div>
      <JobMoveMenu
        job={job}
        size="sm"
        className="mx-2.5 mb-2"
        onMoved={props.onMoved}
      />
    </div>
  );
};

export default JobQueuedCard;
