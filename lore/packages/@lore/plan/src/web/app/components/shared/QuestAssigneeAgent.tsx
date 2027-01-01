import {
  Badge,
  cn,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import { HOST_JOB_TERMINAL, type HostJobResource } from "@lore/core/schemas";
import {
  AgentAvatar,
  AgentJobStepper,
  BotAvatar,
  ElementReferenceBatcher,
} from "@lore/core/web";
import { QueryCache, useClient, useInject, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import type { QuestAssigneeProps } from "./QuestAssignee.tsx";

export interface QuestAssigneeAgentProps extends QuestAssigneeProps {
  jobId: string;
  project: { id: number; slug?: string };
}

/**
 * The agent of {@link QuestAssignee}, in front of the member: the part that
 * reads the job, so a quest no job works reads nothing.
 */
const QuestAssigneeAgent = (props: QuestAssigneeAgentProps) => {
  const { tr } = useI18n();
  const { jobId, project } = props;
  const projectId = project.id;
  const jobsApi = useClient<HostJobController>();
  const batcher = useInject(ElementReferenceBatcher);
  const cache = useInject(QueryCache);
  const [open, setOpen] = useState(false);
  // Keyed on the job, so every surface that shows it shares one read, and
  // grouped with the other jobs the page asks for (#Q6857): a table whose
  // rows are each worked by another job sends one request, not one per row.
  // Quiet on failure: the card then says nothing of the job's state. Read
  // when the row mounts, again when the card opens on an answer older than
  // `FRESH_MS`, and every 3 s while it stays open on a running job (#Q4434),
  // so its steps are not the page load's.
  const key = ["agent-job", jobId];
  // From the answer held, not from this row's own read: another row on the
  // same job may be the one that read it. `useQuery` renders again when the
  // entry changes.
  const held = cache.get(key)?.data as HostJobResource | undefined;
  const live = !!held && !HOST_JOB_TERMINAL.includes(held.status);
  const jobQuery = useQuery(
    {
      key,
      enabled: jobsApi.listProjectJobs.can(),
      handler: async () => {
        const [job] = await batcher.loadRows<HostJobResource>(
          `job:${projectId}`,
          [jobId],
          {
            fetcher: async (ids: string[]) =>
              (
                await jobsApi.listProjectJobs({
                  params: { projectId },
                  query: {
                    ids: ids.join(","),
                    brief: true,
                    limit: ids.length,
                  },
                })
              ).items,
            idOf: (it) => it.id,
            maxIds: QuestAssigneeAgent.MAX_IDS,
          },
        );
        return job;
      },
      runEvery: open && live ? 3000 : undefined,
      onError: () => {},
    },
    // `runEvery` is read on each render, so `open` and `live` stay out of
    // the deps: a change of either would start one more read.
    [jobsApi, batcher, jobId, projectId],
  );
  const status = jobQuery.data?.status;
  const ended = !!status && HOST_JOB_TERMINAL.includes(status);
  const slug = project.slug ?? String(project.id);
  const name = props.quest.agentName;
  const bot = props.quest.agentBot;
  const cli = name
    ? tr(`quest.agent.cli.${name}`, { default: name })
    : undefined;
  const agent = bot?.name ?? cli ?? tr("quest.agent.unknown");
  const memberName = props.memberName ?? tr("quest.agent.member.none");
  const label = tr("quest.agent.label", {
    args: [agent, jobId.slice(0, 8), memberName],
  });
  const picture = (className: string) =>
    bot ? (
      <BotAvatar name={bot.name} sprite={bot.sprite} className={className} />
    ) : (
      <AgentAvatar {...(name ? { agent: name } : {})} className={className} />
    );
  const avatar = picture(
    cn(
      props.size ?? "size-6",
      bot ? "bg-card rounded-[6px]" : "ring-card ring-2",
      ended && "grayscale",
    ),
  );
  const triggerClass = "relative z-10 inline-flex rounded-[9px]";
  // `isolate` keeps that `z-10` inside this pair (#Q4535): it orders the
  // agent above the member's avatar, never above a sticky table header the
  // row scrolls under.
  return (
    <span
      className="isolate inline-flex items-center"
      data-testid="quest-assignee"
    >
      <HoverCard
        onOpenChange={(next) => {
          setOpen(next);
          if (next && !cache.isFresh(key, QuestAssigneeAgent.FRESH_MS)) {
            void jobQuery.refetch();
          }
        }}
      >
        <HoverCardTrigger
          delay={200}
          render={
            props.link === false ? (
              <span
                className={triggerClass}
                aria-label={label}
                role="img"
                data-testid="quest-agent-job"
                data-ended={ended ? "true" : undefined}
              />
            ) : (
              <Link
                href={`/${slug}/jobs/${jobId}`}
                className={triggerClass}
                aria-label={label}
                data-testid="quest-agent-job"
                data-ended={ended ? "true" : undefined}
                onClick={(event) => event.stopPropagation()}
              />
            )
          }
        >
          {avatar}
        </HoverCardTrigger>
        <HoverCardContent
          side="top"
          className="flex w-72 flex-col gap-2"
          data-testid="quest-agent-card"
        >
          <div className="flex items-center gap-3">
            {picture(cn("size-10", ended && "grayscale"))}
            <div className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-semibold">{agent}</span>
                {status && (
                  <Badge
                    variant="tint"
                    tone={ended ? "neutral" : "success"}
                    className="shrink-0 px-1.5 py-0 text-[10px] leading-4 font-normal"
                    data-testid="quest-agent-card-status"
                  >
                    {tr(
                      ended
                        ? "quest.agent.card.ended"
                        : "quest.agent.card.running",
                    )}
                  </Badge>
                )}
              </span>
              <span className="text-muted-foreground truncate text-xs">
                {bot && cli ? `${cli}, ` : ""}
                {tr("quest.agent.card.job", { args: [jobId.slice(0, 8)] })}
              </span>
              <span className="text-muted-foreground truncate text-xs">
                {tr("quest.agent.card.for", { args: [memberName] })}
              </span>
            </div>
          </div>
          {/* The job's steps (#Q4434), the quest this card is opened from
              marked among them. */}
          {jobQuery.data?.steps && (
            <AgentJobStepper
              steps={jobQuery.data.steps}
              {...(jobQuery.data.pace ? { pace: jobQuery.data.pace } : {})}
              {...(jobQuery.data.overrun
                ? { overrun: jobQuery.data.overrun }
                : {})}
              running={status === "running"}
              {...(props.quest.shortId === undefined
                ? {}
                : { mark: props.quest.shortId })}
              {...(jobQuery.data.startedAt
                ? { startedAt: jobQuery.data.startedAt }
                : {})}
              timeoutSeconds={jobQuery.data.input.timeoutSeconds}
            />
          )}
          {ended && (
            <p
              className="text-foreground flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs"
              data-testid="quest-agent-card-ended"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-500" />
              <span>{tr("quest.agent.card.endedNotice")}</span>
            </p>
          )}
        </HoverCardContent>
      </HoverCard>
      {props.member && (
        <span className="-ms-2 inline-flex">{props.member}</span>
      )}
    </span>
  );
};

/**
 * How old the job held may be when a card opens before it is read again: a
 * pointer going down a column opens one card per row, often all of one job
 * (#Q6857).
 */
QuestAssigneeAgent.FRESH_MS = 5000;

/**
 * How many jobs one request names: the action's `ids` holds 4000
 * characters, a job id and its comma 37.
 */
QuestAssigneeAgent.MAX_IDS = 100;

export default QuestAssigneeAgent;
