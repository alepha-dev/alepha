import {
  Badge,
  Button,
  Progress,
  cn,
  textLinkUnderlineClassName,
  useClipboard,
} from "@alepha/ui";
import { DetailAside, type DetailAsideRow } from "@alepha/ui/shell";
import type { HostJobController } from "@lore/core/api";
import {
  HOST_JOB_CHANGED,
  HOST_JOB_TERMINAL,
  questFlowBranchOf,
} from "@lore/core/schemas";
import {
  capabilityOption,
  currentProjectAtom,
  formatReference,
  hasCapability,
  MemberFeedHub,
  useMemberFeed,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useClient, useInject, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Check, Copy, GitBranch } from "lucide-react";

import type { QuestUsageController } from "../../../../../api/controllers/QuestUsageController.ts";
import type { EpicResource } from "../../../../../api/schemas/epicResourceSchema.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import PastPullRequestLinks from "../../shared/PastPullRequestLinks.tsx";
import QuestUsageTotalLine from "../quest/QuestUsageTotalLine.tsx";
import EpicReleaseControl from "./EpicReleaseControl.tsx";
import { epicBlockedBy, epicStatusChip } from "./epicStatus.ts";

export interface ProjectEpicAsideProps {
  epic: EpicResource;
  /**
   * Applied when the release control writes, so the aside and whatever else
   * holds this epic stay one row.
   */
  onChange: (epic: EpicResource) => void;
  /**
   * The epic's own quests, or `null` while they are still loading. Two rows
   * are derived from them rather than from the epic, so both are omitted on
   * `null` — an aside that says "0 areas" during a fetch is worse than one
   * that says nothing.
   */
  quests: QuestResource[] | null;
}

/**
 * The identity panel of the Epic page: the epic's number, name and status in
 * a compact header, then its progress and shape as a label/value list.
 *
 * Rows are omitted rather than rendered empty, which is the contract
 * {@link DetailAside} expects of its caller — so a fresh epic with no quests
 * shows its few rows and no blanks.
 */
const ProjectEpicAside = (props: ProjectEpicAsideProps) => {
  const i18n = useI18n();
  const { tr } = i18n;
  const dt = useInject(DateTimeProvider);
  const router = useRouter();
  const { completed, total } = props.epic.progress;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
  // Awaiting merge reads apart from completed (#Q4691).
  const chip = epicStatusChip(props.epic);
  const StatusIcon = chip.icon;
  const blockedBy = epicBlockedBy(props.epic);
  const usageApi = useClient<QuestUsageController>();
  const [project] = useStore(currentProjectAtom);
  // Cost is a Plan option (#Q5219): off, the epic says nothing of it.
  const costEnabled = capabilityOption(project, "plan", "cost");
  const usage = useQuery(
    {
      key: ["epic-usage", props.epic.id],
      handler: () => usageApi.getEpicUsage({ params: { id: props.epic.id } }),
      enabled: costEnabled,
      // The epic's page without its cost is still the epic's page.
      onError: () => {},
    },
    [usageApi, props.epic.id, costEnabled],
  );

  const jobsApi = useClient<HostJobController>();
  const jobId = hasCapability(project, "prompts")
    ? props.epic.agentWorkJobId
    : undefined;
  // The key `QuestAssignee` reads the same job under, so both share one read.
  const job = useQuery(
    {
      key: ["agent-job", jobId],
      enabled: !!jobId && jobsApi.getJob.can(),
      handler: () => jobsApi.getJob({ params: { jobId: jobId as string } }),
      // A job deleted with its history leaves no row behind.
      onError: () => {},
    },
    [jobsApi, jobId],
  );
  // The badge follows the job (#Q4760): one frame when its status changes,
  // and a read again once a dropped socket is back.
  const feed = useInject(MemberFeedHub);
  useMemberFeed<{ jobId: string }>(
    HOST_JOB_CHANGED,
    (frame) => {
      if (jobId && frame.jobId === jobId) feed.refresh(["agent-job", jobId]);
    },
    () => {
      if (jobId) feed.refresh(["agent-job", jobId]);
    },
  );
  const jobEnded = !!job.data && HOST_JOB_TERMINAL.includes(job.data.status);
  const { copy, copied } = useClipboard();
  const reference = formatReference("epic", props.epic.number);

  const rows: DetailAsideRow[] = [
    // The predecessor, which this page never showed before epic #31 made
    // the field a gate (`EpicCreateSheet` has no field for it; only MCP and
    // the API write it). "Blocked by" while it is not completed and this
    // epic's first accept would be refused, "After" once it is.
    ...(props.epic.dependsOnNumber !== undefined
      ? [
          {
            label: tr("epic.aside.predecessor"),
            value: (
              <Link
                href={router.path("projectEpic", {
                  params: {
                    projectSlug: router.state.params.projectSlug,
                    epicNumber: String(props.epic.dependsOnNumber),
                  },
                })}
                className={cn(
                  textLinkUnderlineClassName,
                  "hover:text-foreground text-sm",
                )}
              >
                {tr(
                  blockedBy !== undefined
                    ? "epic.aside.predecessor.blocked"
                    : "epic.aside.predecessor.after",
                  { args: [String(props.epic.dependsOnNumber)] },
                )}
              </Link>
            ),
          },
        ]
      : []),
    {
      label: tr("epic.aside.release"),
      // A control, not a label. Attaching from the release side is #1559; the
      // epic's own page is where this attachment is actually made, and a row
      // that only reports it would leave the FK writable by nothing but MCP.
      value: <EpicReleaseControl epic={props.epic} onChange={props.onChange} />,
    },
    // The job that works the epic, or last did (#Q5888): only while the
    // project runs agent jobs and the job can still be read.
    ...(job.data && project
      ? [
          {
            label: tr("epic.aside.job"),
            value: (
              <span className="flex flex-wrap items-center gap-1.5">
                <Link
                  href={`/${project.slug ?? String(project.id)}/jobs/${job.data.id}`}
                  className={cn(
                    textLinkUnderlineClassName,
                    "hover:text-foreground text-sm",
                  )}
                  data-testid="epic-aside-job"
                >
                  {tr("quest.agent.card.job", {
                    args: [job.data.id.slice(0, 8)],
                  })}
                </Link>
                <Badge variant="tint" tone={jobEnded ? "neutral" : "success"}>
                  {tr(
                    jobEnded
                      ? "quest.agent.card.ended"
                      : job.data.status === "queued"
                        ? "epic.aside.job.queued"
                        : "quest.agent.card.running",
                  )}
                </Badge>
              </span>
            ),
          },
        ]
      : []),
    ...(project?.repositoryProvider === "lore" || project?.repositoryUrl
      ? (() => {
          const branch = questFlowBranchOf({
            kind: "epic",
            number: props.epic.number,
          });
          const externalHref =
            project?.repositoryProvider !== "lore" && project?.repositoryUrl
              ? `${project.repositoryUrl.replace(/\/+$/, "").replace(/\.git$/, "")}${
                  project.repositoryProvider === "gitlab"
                    ? "/-/compare/"
                    : "/compare/"
                }main...${branch}`
              : undefined;
          return [
            {
              label: tr("epic.aside.branch"),
              value:
                project?.repositoryProvider === "lore" && project.slug ? (
                  <Link
                    href={
                      `/${project.slug}/code/compare/main...${branch}` as `/${string}`
                    }
                    className={cn(
                      textLinkUnderlineClassName,
                      "hover:text-foreground inline-flex items-center gap-1.5 font-mono text-xs",
                    )}
                    data-testid="epic-aside-branch"
                  >
                    <GitBranch className="size-3.5" aria-hidden />
                    {branch}
                  </Link>
                ) : externalHref ? (
                  <a
                    href={externalHref}
                    target="_blank"
                    rel="noreferrer"
                    className={cn(
                      textLinkUnderlineClassName,
                      "hover:text-foreground inline-flex items-center gap-1.5 font-mono text-xs",
                    )}
                    data-testid="epic-aside-branch"
                  >
                    <GitBranch className="size-3.5" aria-hidden />
                    {branch}
                  </a>
                ) : (
                  <span
                    className="inline-flex items-center gap-1.5 font-mono text-xs"
                    data-testid="epic-aside-branch"
                  >
                    <GitBranch className="size-3.5" aria-hidden />
                    {branch}
                  </span>
                ),
            },
          ];
        })()
      : []),
    // The pull requests a completed epic shipped through before Quest Flow
    // (#E246): read-only history, shown once the epic is completed.
    ...(props.epic.status === "completed" && props.epic.pullRequests?.length
      ? [
          {
            label: tr("epic.aside.pullRequests"),
            value: (
              <span className="text-sm">
                <PastPullRequestLinks
                  pullRequests={props.epic.pullRequests}
                  align="start"
                />
              </span>
            ),
          },
        ]
      : []),
    {
      label: tr("epic.aside.progress"),
      value: (
        <div className="flex flex-col gap-1.5">
          <Progress value={pct} />
          <span className="text-muted-foreground text-xs tabular-nums">
            {tr("epic.aside.progress.value", {
              args: [String(completed), String(total)],
            })}
          </span>
        </div>
      ),
    },
  ];

  // What its quests cost (#E212): no row until one recorded usage.
  if (costEnabled && usage.data && usage.data.quests > 0) {
    rows.push({
      label: tr("epic.aside.cost"),
      value: (
        <div
          className="flex flex-col items-start gap-0.5"
          data-testid="epic-cost"
        >
          <QuestUsageTotalLine total={usage.data.total} align="start" />
          <span className="text-muted-foreground text-xs">
            {usage.data.quests === 1
              ? tr("epic.aside.cost.quests.one")
              : tr("epic.aside.cost.quests.other", {
                  args: [String(usage.data.quests)],
                })}
          </span>
        </div>
      ),
    });
  }

  if (props.quests && props.quests.length > 0) {
    const ids = new Set(props.quests.map((q) => q.id));
    // A root is a quest nothing INSIDE this epic blocks. A `dependsOn`
    // pointing at a quest in another epic still counts as a root here,
    // deliberately: this row describes the epic's own shape, and the flow
    // tab is where an out-of-epic blocker is shown as a stub node.
    const roots = props.quests.filter(
      (q) => q.dependsOn == null || !ids.has(q.dependsOn),
    ).length;
    rows.push({
      label: tr("epic.aside.upNext"),
      value: (
        <span className="text-sm">
          {tr("epic.aside.upNext.value", {
            args: [String(roots), String(props.quests.length - roots)],
          })}
        </span>
      ),
    });

    const areas = [...new Set(props.quests.map((q) => q.area))].sort();
    rows.push({
      label: tr("epic.aside.areas"),
      value: (
        <div className="flex flex-wrap gap-1">
          {areas.map((area) => (
            <Badge key={area} variant="secondary" className="font-normal">
              {area}
            </Badge>
          ))}
        </div>
      ),
    });
  }

  rows.push({
    label: tr("epic.aside.lastActivity"),
    value: (
      <span className="text-sm">{dt.of(props.epic.updatedAt).fromNow()}</span>
    ),
  });
  rows.push({
    label: tr("epic.aside.created"),
    value: (
      <span className="text-sm">
        {i18n.l(props.epic.createdAt, { date: "ll" })}
      </span>
    ),
  });

  /*
   * The number, the name and the status sit above the card (#Q5888) rather
   * than as its first three rows. Through `header`, not `title`: the title
   * truncates to one line and an epic's name is often a sentence (#Q2352),
   * so this one wraps in full.
   *
   * `avatar={false}`: an epic has no picture concept at all, and the letter
   * fallback is for something that HAS one and is missing it.
   */
  return (
    <DetailAside
      avatar={false}
      rows={rows}
      header={
        <div className="flex flex-col items-start gap-1.5">
          <div className="flex w-full items-start gap-1">
            <p className="min-w-0 flex-1 text-sm leading-snug font-medium break-words">
              {reference}
              <span className="text-muted-foreground"> - </span>
              {props.epic.title}
            </p>
            <Button
              type="button"
              variant="minimal"
              size="icon-xs"
              onClick={() => void copy(reference)}
              aria-label={tr("epic.aside.copy", { args: [reference] })}
              className="text-muted-foreground hover:text-foreground -mt-0.5 shrink-0"
              data-testid="epic-aside-copy"
            >
              {copied ? (
                <Check className="size-3.5" />
              ) : (
                <Copy className="size-3.5" />
              )}
            </Button>
          </div>
          {/* The same chip the list renders, from the same two tables
              (`epicStatus.ts`). */}
          <Badge
            variant="tint"
            tone={chip.tone}
            data-testid="epic-aside-status"
          >
            <StatusIcon className="size-3" />
            {tr(chip.labelKey)}
          </Badge>
        </div>
      }
    />
  );
};

export default ProjectEpicAside;
