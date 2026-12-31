import { Button, cn, textLinkUnderlineClassName, TimeAgo } from "@alepha/ui";
import { DataTable, type DataTableFilterFields } from "@alepha/ui/table";
import type { HostJobController } from "@lore/core/api";
import {
  HOST_JOB_SAFETY_POLL_MS,
  type HostJobResource,
} from "@lore/core/schemas";
import {
  AgentJobStepper,
  currentProjectAtom,
  jobHref,
  useRank,
} from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { CircleDot, Server, Snowflake, Sparkles, Square } from "lucide-react";
import { useState } from "react";

import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import { jobMachineOf } from "../host-jobs/jobLane.ts";
import JobStatusBadge from "../host-jobs/JobStatusBadge.tsx";
import { jobInFlight } from "../host-jobs/jobStatusIcon.ts";
import { argsText, durationText, jobPromptName } from "../host-jobs/jobText.ts";
import { useCancelJob } from "../host-jobs/useCancelJob.ts";
import { useJobChanged } from "../host-jobs/useJobChanged.ts";
import { useJobsFreeze } from "../host-jobs/useJobsFreeze.ts";
import { PROMPT_LIST_STALE_TIME } from "../promptQueryOptions.ts";

export interface PromptJobsTableProps {
  /**
   * The one prompt the table lists, always applied, its filter not drawn:
   * a prompt's own Jobs tab (#Q4355).
   */
  prompt?: string;
  /**
   * The prompt the prompt filter opens on, still changeable: Settings >
   * Prompts > Jobs opened from `?prompt=`.
   */
  seedPrompt?: string;
  /**
   * The status the table opens filtered on (`?status=` on the Jobs page),
   * which the reader can clear.
   */
  seedStatus?: string;
  className?: string;
}

/**
 * The project's prompt jobs (#Q4281), newest first, each with its prompt and
 * args, its cause, where it ran, how it ended and how long it took, filtered
 * by a search of what a row says (#Q6604), and by prompt, status and host on
 * the table's own filter bar (#Q4305), each offering what the loaded jobs hold, its tokens shown and its cost in the
 * column picker (#Q4502). Polled every few seconds while one is
 * in flight. Settings > Prompts > Jobs draws it whole; a prompt's page draws
 * it on that prompt, with no prompt filter (#Q4355).
 *
 * The whole table carries the project's freeze (#Q4917, #Q4919): an icon-only
 * toolbar button cancels the jobs no machine has picked up once confirmed and
 * starts nothing but a run by hand until unfrozen; while frozen, the snowflake animates (static
 * under reduced motion) and its tooltip says since when. `prompt:manage` only,
 * the rank that runs and triggers prompts.
 *
 * Its last column, Actions (#Q4916), cancels a queued or running job from
 * its row, asked first as on the job page: `machine:read`, which `cancelJob`
 * asks beside the read the list already did for each row.
 */
const PromptJobsTable = (props: PromptJobsTableProps) => {
  const { tr, l } = useI18n();
  const api = useClient<HostJobController>();
  const prompts = useClient<PromptController>();
  const [project] = useStore(currentProjectAtom);
  const fixed = props.prompt;
  const asked = props.seedPrompt;
  const { can } = useRank();

  const { data, loading, refetch } = useQuery(
    {
      enabled: Boolean(project),
      key: ["host-jobs", project?.id],
      keepPreviousData: true,
      // A job's status is pushed (#Q4760): this only catches a frame lost
      // while the socket was up, and never runs in a hidden tab.
      runEvery: project ? HOST_JOB_SAFETY_POLL_MS : undefined,
      handler: async () => {
        if (!project) return undefined;
        return api.listProjectJobs({
          params: { projectId: project.id },
          // Brief (#Q5889): the table draws neither the prompt nor the reply.
          query: { limit: 200, brief: true },
        });
      },
    },
    [project?.id],
  );
  // A job of this project moved, or the feed reconnected: read again.
  useJobChanged((frame, hub) => {
    if (!project || (frame && frame.projectId !== project.id)) return;
    hub.refresh(["host-jobs", project.id]);
  });
  // The confirm-and-cancel the job page and the side panel share; the row
  // turns Cancelled from the member feed, and the read here catches a lost
  // frame.
  const cancel = useCancelJob(() => refetch());
  // The row whose Cancel was pressed: that one spins.
  const [cancelling, setCancelling] = useState<string>();
  const list = useQuery(
    {
      enabled: Boolean(project),
      key: ["project-prompts", project?.id, "titles"],
      staleTime: PROMPT_LIST_STALE_TIME,
      handler: () =>
        prompts.listPromptTitles({
          params: { projectId: project?.id as number },
        }),
      onError: () => {},
    },
    [prompts, project?.id],
  );
  // What a freeze cancels: CI jobs are left alone, and a job its machine has
  // not picked up waits like a queued one (#Q6539).
  const waitingCount = (data?.items ?? []).filter(
    (it) => it.kind !== "ci" && (it.status === "queued" || it.awaitsMachine),
  ).length;
  const freeze = useJobsFreeze({
    projectId: project?.id,
    waitingCount,
  });
  if (!project) return null;
  const slug = project.slug ?? String(project.id);
  const frozenAt = data?.frozenAt;
  // The whole table only: a prompt's own Jobs tab is one prompt's.
  const freezable = fixed === undefined && can("prompt:manage");
  const titleOf = new Map(
    (list.data?.items ?? []).map((it) => [it.name, it.title]),
  );
  const jobs = (data?.items ?? []).filter(
    (it) => fixed === undefined || it.prompt === fixed,
  );
  const distinct = (values: Array<string | undefined>) =>
    [...new Set(values.filter((it): it is string => !!it))].sort((a, b) =>
      a.localeCompare(b),
    );
  const options = (values: string[], label = (it: string) => it) =>
    values.map((it) => ({ value: it, label: label(it) }));
  // On the bar from the start, each offering what the loaded jobs hold. The
  // prompt asked for by `?prompt=` is offered even before a job of it loads.
  const promptField = {
    prompt: {
      schema: z.text({ maxLength: 64 }),
      label: tr("jobs.col.prompt"),
      icon: Sparkles,
      items: options(
        distinct([
          ...jobs.map((it) => it.prompt),
          ...(asked !== undefined ? [asked] : []),
        ]),
        (name) => titleOf.get(jobPromptName(name)) ?? name,
      ),
      control: { clearLabel: tr("jobs.filter.allPrompts") },
    },
  } satisfies DataTableFilterFields;
  const filterFields = {
    // Among the loaded jobs, like the filters beside it (#Q6604).
    search: { preset: "search" },
    // A prompt's own table has one prompt: no filter to pick it with.
    ...(fixed === undefined ? promptField : {}),
    status: {
      schema: z.text({ maxLength: 16 }),
      label: tr("jobs.col.status"),
      icon: CircleDot,
      column: "status",
      items: options(distinct(jobs.map((it) => it.status))),
      control: { clearLabel: tr("jobs.filter.allStatuses") },
    },
    host: {
      schema: z.text({ maxLength: 64 }),
      label: tr("jobs.col.host"),
      icon: Server,
      column: "machineSlug",
      items: options(distinct(jobs.map((it) => it.machineSlug))),
      control: { clearLabel: tr("jobs.filter.allHosts") },
    },
  } satisfies DataTableFilterFields;
  // By hand (by whom), by an event (which), by the schedule, or after the
  // run before it.
  const causeText = (job: HostJobResource): string => {
    if (job.cause?.kind === "event") {
      return tr("jobs.cause.event", { args: [job.cause.event ?? ""] });
    }
    if (job.cause?.kind === "schedule") return tr("jobs.cause.schedule");
    if (job.cause?.kind === "continuation") {
      return job.cause.parentJobId
        ? tr("jobs.cause.continuation", {
            args: [job.cause.parentJobId.slice(0, 8)],
          })
        : tr("jobs.cause.continuationBare");
    }
    // Loop until done (#Q5818): started at once after the run before it.
    if (job.cause?.kind === "chain") {
      return job.cause.parentJobId
        ? tr("jobs.cause.chain", { args: [job.cause.parentJobId.slice(0, 8)] })
        : tr("jobs.cause.chainBare");
    }
    return job.startedByName
      ? tr("jobs.cause.handBy", { args: [job.startedByName] })
      : tr("jobs.cause.hand");
  };
  const titleText = (job: HostJobResource): string =>
    job.prompt
      ? (titleOf.get(jobPromptName(job.prompt)) ?? job.prompt)
      : job.kind;
  const argsLine = (job: HostJobResource): string =>
    argsText(job) ||
    (job.subjectType ? `${job.subjectType} ${job.subjectId ?? ""}` : "");
  // What a row says, and its prompt's name behind the title.
  const searchedText = (job: HostJobResource): string =>
    [titleText(job), job.prompt, argsLine(job), causeText(job), job.machineSlug]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();

  return (
    <DataTable<HostJobResource, typeof filterFields>
      className={props.className}
      flat
      data={jobs}
      actions={
        fixed === undefined && (freezable || frozenAt)
          ? [
              frozenAt
                ? {
                    icon: Snowflake,
                    label: freezable ? tr("jobs.unfreeze") : tr("jobs.frozen"),
                    tooltip: (
                      <span>
                        {tr("jobs.frozen")} <TimeAgo value={frozenAt} />
                      </span>
                    ),
                    className:
                      "bg-sky-500/10 text-sky-500 hover:bg-sky-500/20 hover:text-sky-600 dark:hover:text-sky-400",
                    disabled: !freezable,
                    loading: freeze.loading,
                    onClick: () => {
                      if (freezable) void freeze.run(false);
                    },
                  }
                : {
                    icon: Snowflake,
                    label: tr("jobs.freeze"),
                    loading: freeze.loading,
                    onClick: () => void freeze.run(true),
                  },
            ]
          : undefined
      }
      // Skeleton rows until the first read settles, never the empty state
      // (#Q4806). Only while there is no answer yet: a refresh keeps the
      // previous one, and an empty list refreshed must not turn back into a
      // skeleton.
      query={{ data, loading }}
      filters={{
        fields: filterFields,
        // The Prompts tab's "Jobs" entry: `?prompt=<name>`.
        ...((asked !== undefined && fixed === undefined) ||
        props.seedStatus !== undefined
          ? {
              seedValues: {
                ...(asked !== undefined && fixed === undefined
                  ? { prompt: asked }
                  : {}),
                ...(props.seedStatus !== undefined
                  ? { status: props.seedStatus }
                  : {}),
              },
            }
          : {}),
      }}
      // Exact, where the built-in matching takes a string as a substring:
      // `triage` must not also list `triage-errors`.
      filter={(job, values) => {
        // Without its prompt field on a prompt's own table.
        const filters = values as {
          search?: string;
          prompt?: string;
          status?: string;
          host?: string;
        };
        const search = filters.search?.trim().toLowerCase();
        return (
          (!search || searchedText(job).includes(search)) &&
          (!filters.prompt || job.prompt === filters.prompt) &&
          (!filters.status || job.status === filters.status) &&
          (!filters.host || job.machineSlug === filters.host)
        );
      }}
      emptyState={{
        title: tr("jobs.empty"),
        description: tr("jobs.empty.description"),
      }}
      columns={{
        queuedAt: {
          label: tr("jobs.col.when"),
          sortable: true,
          mobile: "meta",
          cell: (job) => (
            <Link
              href={jobHref(slug, job)}
              className={cn(textLinkUnderlineClassName, "text-xs")}
            >
              {l(job.queuedAt, { date: "lll" })}
            </Link>
          ),
        },
        prompt: {
          label: tr("jobs.col.prompt"),
          mobile: "title",
          // The column that takes what the others leave (#Q4571): without
          // `max-w-0` the longest args line is the column's natural width,
          // and the table overflows the page to fit it; with it the args
          // ellipsise, their whole text in the title.
          className: "w-full max-w-0 min-w-48",
          cell: (job) => {
            const title = titleText(job);
            const args = argsLine(job);
            return (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span
                  className="truncate text-sm font-medium"
                  data-testid="job-prompt"
                  title={title}
                >
                  {title}
                </span>
                <span
                  className="text-muted-foreground truncate text-xs"
                  data-testid="job-args"
                  title={args || undefined}
                >
                  {args}
                </span>
              </span>
            );
          },
        },
        cause: {
          label: tr("jobs.col.cause"),
          cell: (job) => (
            <span className="text-muted-foreground text-xs">
              {causeText(job)}
            </span>
          ),
        },
        machineSlug: {
          label: tr("jobs.col.host"),
          sortable: true,
          cell: (job) => (
            <span className="text-muted-foreground text-xs">
              {jobMachineOf(job, tr("jobs.machine.auto")) ?? ""}
            </span>
          ),
        },
        status: {
          label: tr("jobs.col.status"),
          mobile: "body",
          // Its steps under its status, compact (#Q4434): segments and
          // "4/7", riding on the list's own read.
          cell: (job) => (
            <span className="flex flex-col items-start gap-1">
              <JobStatusBadge
                status={job.status}
                waiting={job.waiting}
                awaitsMachine={job.awaitsMachine}
              />
              {job.steps && (
                <AgentJobStepper
                  compact
                  steps={job.steps}
                  {...(job.pace ? { pace: job.pace } : {})}
                  {...(job.overrun ? { overrun: job.overrun } : {})}
                  running={job.status === "running"}
                />
              )}
            </span>
          ),
        },
        duration: {
          label: tr("jobs.col.duration"),
          // Sorted on the time it ran (#Q4293); a job still running or
          // never started sorts as none.
          sortable: true,
          sortValue: (job) =>
            job.startedAt && job.endedAt
              ? Date.parse(job.endedAt) - Date.parse(job.startedAt)
              : undefined,
          cell: (job) => (
            <span className="text-muted-foreground text-xs tabular-nums">
              {job.startedAt && job.endedAt
                ? durationText(
                    (Date.parse(job.endedAt) - Date.parse(job.startedAt)) /
                      1000,
                  )
                : ""}
            </span>
          ),
        },
        inputTokens: {
          label: tr("jobs.col.tokens"),
          // What a burst of heavy runs shows (#Q4502): the input tokens,
          // compact, the output beside them; blank for an older Bay.
          sortable: true,
          sortValue: (job) => job.inputTokens,
          align: "right",
          cell: (job) => (
            <span
              className="text-muted-foreground text-xs tabular-nums"
              data-testid="job-tokens"
              title={
                job.inputTokens === undefined && job.outputTokens === undefined
                  ? undefined
                  : tr("jobs.tokens.title", {
                      args: [
                        (job.inputTokens ?? 0).toLocaleString(),
                        (job.outputTokens ?? 0).toLocaleString(),
                      ],
                    })
              }
            >
              {job.inputTokens === undefined && job.outputTokens === undefined
                ? ""
                : `${tokensText(job.inputTokens ?? 0)} / ${tokensText(job.outputTokens ?? 0)}`}
            </span>
          ),
        },
        costUsd: {
          label: tr("jobs.col.cost"),
          // An estimate at API list prices, which a host signed in with a
          // subscription is never billed (#Q4502): in the column picker.
          defaultHidden: true,
          // What the run cost, as its agent CLI said and Bay sent with
          // its end (#Q4293); blank for an older Bay.
          sortable: true,
          align: "right",
          cell: (job) => (
            <span
              className="text-muted-foreground text-xs tabular-nums"
              data-testid="job-cost"
            >
              {job.costUsd === undefined ? "" : `$${job.costUsd.toFixed(2)}`}
            </span>
          ),
        },
        actions: {
          label: tr("jobs.col.actions"),
          // Last and narrow: a control only on a job in flight.
          className: "w-0 whitespace-nowrap",
          align: "right",
          cell: (job) =>
            jobInFlight(job.status) && can("machine:read") ? (
              <Button
                size="sm"
                variant="minimal"
                intent="danger"
                loading={cancel.loading && cancelling === job.id}
                onClick={(event) => {
                  // The row's link is not followed.
                  event.preventDefault();
                  event.stopPropagation();
                  setCancelling(job.id);
                  void cancel.run(job.id);
                }}
                data-testid="job-row-cancel"
              >
                <Square className="size-3.5" />
                {tr("jobs.cancel")}
              </Button>
            ) : null,
        },
      }}
    />
  );
};

/**
 * A token count as a glance reads it: `950`, `12k`, `530k`, `1.2M`.
 */
const tokensText = (count: number): string => {
  const short = (value: number, unit: string) =>
    `${value < 10 ? Number(value.toFixed(1)) : Math.round(value)}${unit}`;
  if (count < 1000) return String(count);
  if (count < 999_500) return short(count / 1000, "k");
  return short(count / 1_000_000, "M");
};

export default PromptJobsTable;
