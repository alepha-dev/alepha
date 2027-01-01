import type {
  HostJobController,
  ProjectMachineController,
} from "@lore/core/api";
import { HOST_JOB_CHANGED, type HostJobResource } from "@lore/core/schemas";
import { MemberFeedHub, useElapsed, useMemberFeed } from "@lore/core/web";
import { JobMoveMenu, laneOf } from "@lore/prompts/web";
import type { DurationLike } from "alepha/datetime";
import { useClient, useInject, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Hourglass } from "lucide-react";
import { useEffect } from "react";

import { JobCardFormat } from "./JobCardFormat.ts";

export interface JobQueuedCardProps {
  /**
   * The session's host job, while it is `queued` or its machine has not
   * picked it up (`awaitsMachine`, #Q6536).
   */
  job: HostJobResource;
  /**
   * Once moved to another machine: a refetch of the job.
   */
  onMoved?: () => unknown;
}

/**
 * How often the card reads the machine and the jobs ahead again while the
 * job waits, beside the project's `job.changed` frames: another project's
 * job, or the machine going offline, sends this project no frame.
 */
const QUEUED_CARD_POLL: DurationLike = [30, "seconds"];

/**
 * What a queued job's session shows in place of "Thinking…" (#Q5812): no
 * agent runs yet, the job waits for a slot. It names the machine and why it
 * waits (offline, no lane for the job, its lane full, or a slot free and the
 * job about to start), how long it has waited, and how many of the
 * project's jobs wait ahead of it there, with Move to… where a move applies.
 * Both reads refresh while the job waits (#Q5827), on the project's
 * `job.changed` frames and a slow poll, and stop with the card, which goes
 * as soon as the job runs. A job sent to a machine that has not picked it up
 * (#Q6536) holds its slot already: it waits for the machine alone. A job
 * with no machine (#Q6755) waits for a free one, with the server's reason,
 * behind the project's jobs that wait with no machine in its lane.
 */
const JobQueuedCard = (props: JobQueuedCardProps) => {
  const { tr } = useI18n();
  const { job } = props;
  const machinesApi = useClient<ProjectMachineController>();
  const jobsApi = useClient<HostJobController>();
  const lane = laneOf(job);
  // The same read as Move to…, so the menu opens on it.
  const machinesKey = ["project-machines", job.projectId, "move"];
  const machines = useQuery(
    {
      key: machinesKey,
      handler: () =>
        machinesApi.listMachines({ params: { projectId: job.projectId } }),
      runEvery: QUEUED_CARD_POLL,
      // A refresh keeps the reason on screen until its answer replaces it.
      keepPreviousData: true,
      onError: () => {},
    },
    [machinesApi, job.projectId],
  );
  // The machine's jobs in flight that this project sees: those queued
  // before this one in its lane are ahead of it.
  // A job with no machine (#Q6755): the project's jobs that wait with no
  // machine, queued before it in its lane, are ahead of it.
  const aheadKey = ["job-queued-ahead", job.projectId, job.id, job.machineId];
  const inFlight = useQuery(
    {
      enabled: Boolean(job.machineId) || Boolean(job.shared),
      key: aheadKey,
      runEvery: QUEUED_CARD_POLL,
      keepPreviousData: true,
      handler: () =>
        jobsApi.listProjectJobs({
          params: { projectId: job.projectId },
          query: {
            brief: true,
            ...(job.machineId ? { machineId: job.machineId } : {}),
            endedSince: job.queuedAt,
          },
        }),
      onError: () => {},
    },
    [jobsApi, job.id, job.projectId, job.machineId, job.queuedAt],
  );

  // Another of the project's jobs started, ended or moved: the lane and the
  // queue ahead may have changed.
  const hub = useInject(MemberFeedHub);
  useMemberFeed<{ projectId?: number }>(
    HOST_JOB_CHANGED,
    (frame) => {
      if (frame.projectId !== undefined && frame.projectId !== job.projectId) {
        return;
      }
      hub.refresh(machinesKey);
      hub.refresh(aheadKey);
    },
    () => {
      hub.refresh(machinesKey);
      hub.refresh(aheadKey);
    },
  );

  const own = inFlight.data?.items.find((it) => it.id === job.id);
  const ownStarted =
    own !== undefined && own.status !== "queued" && !own.awaitsMachine;
  // The card's own read sees the job past `queued`, its frame lost: the
  // page reads the job again (`AgentsPage`'s key), which takes the card
  // away and its polls with it, so none outlives the wait.
  useEffect(() => {
    if (ownStarted) hub.refresh(["job-session-host-job", job.id]);
  }, [ownStarted, hub, job.id]);

  const waitedMs = useElapsed(job.queuedAt, true, 30);
  const machine = machines.data?.items.find((it) => it.id === job.machineId);
  const slug = machine?.slug ?? job.machineSlug;
  const jobs = machine?.summary?.jobs;
  const laneName =
    lane === "write"
      ? tr("assistant.card.queued.lane.write")
      : lane === "chat"
        ? tr("assistant.card.queued.lane.chat")
        : tr("assistant.card.queued.lane.read");
  // Nothing is said of a machine the list does not hold (its read failed,
  // or it is not the project's to see): its state is unknown, and it is not
  // "no machine".
  const reason = !job.machineId
    ? job.shared
      ? job.waitReason
        ? tr("assistant.card.queued.sharedWhy", { args: [job.waitReason] })
        : tr("assistant.card.queued.shared")
      : tr("assistant.card.queued.noMachine")
    : !machine || !slug
      ? undefined
      : !machine.online
        ? tr("assistant.card.queued.offline", { args: [slug] })
        : job.awaitsMachine
          ? tr("assistant.card.queued.sent", { args: [slug] })
          : // Kept for an exclusive CI job: free slots do not help it.
            job.waitReason
            ? tr("assistant.card.queued.held", { args: [job.waitReason] })
            : // A list read without the summary says nothing of the lanes.
              !machine.summary
              ? undefined
              : // A machine whose runners report no lanes, or none of this
                // kind, never starts the job: it is not "free".
                !jobs || jobs.width[lane] <= 0
                ? tr("assistant.card.queued.noLane", { args: [slug, laneName] })
                : jobs.running[lane] >= jobs.width[lane]
                  ? tr("assistant.card.queued.busy", {
                      args: [
                        slug,
                        laneName,
                        String(jobs.running[lane]),
                        String(jobs.width[lane]),
                      ],
                    })
                  : tr("assistant.card.queued.free", { args: [slug] });
  const ahead =
    inFlight.data && !job.awaitsMachine
      ? inFlight.data.items.filter(
          (it) =>
            it.id !== job.id &&
            it.status === "queued" &&
            (job.machineId || !it.machineId) &&
            laneOf(it) === lane &&
            it.queuedAt < job.queuedAt,
        ).length
      : undefined;

  return (
    <div
      data-testid="job-queued-card"
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <Hourglass
          aria-hidden="true"
          className="text-muted-foreground size-3.5 shrink-0"
        />
        <span className="font-medium">
          {tr(
            job.awaitsMachine
              ? "assistant.card.queued.awaitsMachine"
              : "assistant.card.queued.title",
          )}
        </span>
        {waitedMs !== undefined && (
          <span
            className="text-muted-foreground ms-auto shrink-0 tabular-nums"
            data-testid="job-queued-waited"
          >
            {waitedMs < 60_000
              ? tr("assistant.card.queued.waitedNow")
              : tr("assistant.card.queued.waited", {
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
