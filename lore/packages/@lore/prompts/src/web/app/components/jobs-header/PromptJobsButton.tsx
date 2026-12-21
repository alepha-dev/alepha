import {
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TimeAgo,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import {
  HOST_JOB_SAFETY_POLL_MS,
  type HostJobResource,
} from "@lore/core/schemas";
import {
  currentProjectAtom,
  hasCapability,
  LandingBranchList,
  LandNowButton,
  ProjectStatusBarButton,
  jobHref,
  useProjectStatusBar,
  useRank,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  ArrowUpRight,
  Coffee,
  GitMerge,
  Snowflake,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useState } from "react";

import type { JobPingController } from "../../../../api/controllers/JobPingController.ts";
import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import { jobInFlight } from "../host-jobs/jobStatusIcon.ts";
import { jobPromptName } from "../host-jobs/jobText.ts";
import { useJobChanged } from "../host-jobs/useJobChanged.ts";
import { useJobsFreeze } from "../host-jobs/useJobsFreeze.ts";
import { PROMPT_LIST_STALE_TIME } from "../promptQueryOptions.ts";
import {
  jobsAnnouncementAtom,
  jobsListAtom,
  jobsStartedHereAtom,
} from "./jobsHeaderAtoms.ts";
import { JOB_HEADER_STATUS, jobArgsText } from "./jobsHeaderText.ts";
import PromptJobPingDialog from "./PromptJobPingDialog.tsx";
import PromptJobsRow from "./PromptJobsRow.tsx";

/**
 * The project status bar's jobs item (#Q4514, #Q5581), registered from
 * `PromptsShell` on `ProjectStatusBarRegistry` (left side, order 20, right
 * after pull requests): inside a project with Prompts on, for a member with
 * `machine:read`, which the jobs API asks.
 *
 * - **The item**: `SquareTerminal` with a running dot while a job runs, and
 *   `0 jobs` / `1 job` / `N jobs` (`0 jobs` in muted colour so the way into
 *   the list stays reachable while Prompts is enabled).
 * - **Its popover**: opens upward from the footer (`side="top"`), showing the
 *   counts and one row per job in flight or ended in the last 15 minutes; a
 *   row is a link to the job's page, `jobHref` (#Q5814).
 * - **What is landing** (#Q5846, in place of the status bar's Landing
 *   segment): the `land` job's row lists the branches it lands; with no
 *   landing job listed, the branches waiting to land show above the jobs,
 *   with their count and **Land now** when the viewer may start it.
 * - **Notify me when it's done** (#Q5897): a right click on a job in flight,
 *   or its bell, asks to be told once of its end. The dialog lives beside
 *   the popover, which closes under it.
 * - **What it says**: for about three seconds, widens in place inside the
 *   26 px bar with the name of a job this tab started, once queued and once
 *   ended. No motion under reduced motion.
 *
 * Data freshness uses live `job.changed` frames (`useJobChanged`, #Q4760)
 * plus a `HOST_JOB_SAFETY_POLL_MS` safety poll (never in a hidden tab).
 */
const PromptJobsButton = () => {
  const { tr } = useI18n();
  const api = useClient<HostJobController>();
  const prompts = useClient<PromptController>();
  const pingApi = useClient<JobPingController>();
  const { can } = useRank();
  const dateTime = useInject(DateTimeProvider);
  const [project] = useStore(currentProjectAtom);
  const [started, setStarted] = useStore(jobsStartedHereAtom);
  const [announcement, setAnnouncement] = useStore(jobsAnnouncementAtom);
  const alepha = useAlepha();
  const [{ open }] = useStore(jobsListAtom);
  const setOpen = (value: boolean) =>
    alepha.store.set(jobsListAtom, {
      ...alepha.store.get(jobsListAtom),
      open: value,
    });
  // The job "Notify me when it's done" was asked on, as last listed.
  const [notifying, setNotifying] = useState<HostJobResource>();
  const [now, setNow] = useState(() => dateTime.nowMillis());
  const shown =
    project?.id !== undefined &&
    hasCapability(project, "prompts") &&
    can("machine:read");
  const slug = project?.slug ?? String(project?.id ?? "");

  const list = useQuery(
    {
      enabled: shown,
      key: ["host-jobs-header", project?.id],
      staleTime: [30, "seconds"],
      keepPreviousData: true,
      // A job's status is pushed (#Q4760): this only catches a frame lost
      // while the socket was up, and never runs in a hidden tab.
      runEvery: shown ? HOST_JOB_SAFETY_POLL_MS : undefined,
      handler: async () => {
        // Agent jobs in flight or ended in the last 15 minutes, filtered by
        // the server, brief (#Q4817): the last 50 whole were about 260 KB
        // of prompt text and replies on every page's first load.
        const endedSince = new Date(
          dateTime.nowMillis() - PromptJobsButton.RECENT_MS,
        ).toISOString();
        const page = await api.listProjectJobs({
          params: { projectId: project?.id as number },
          query: {
            limit: 50,
            kind: "agent",
            endedSince,
            brief: true,
            excludeChat: true,
          },
        });
        return { items: page.items, frozenAt: page.frozenAt };
      },
      onError: () => {},
    },
    [api, project?.id, shown],
  );
  // A job of this project moved, or the feed reconnected: read again.
  useJobChanged((frame, hub) => {
    if (!shown || (frame && frame.projectId !== project?.id)) return;
    hub.refresh(["host-jobs-header", project?.id]);
    hub.refresh(["job-pings", project?.id]);
  });
  // The member's own pings (#Q5897), read when the list is looked at.
  const pings = useQuery(
    {
      enabled: shown && (open || !!notifying),
      key: ["job-pings", project?.id],
      staleTime: [30, "seconds"],
      keepPreviousData: true,
      handler: () =>
        pingApi.listJobPings({ params: { projectId: project?.id as number } }),
      onError: () => {},
    },
    [pingApi, project?.id, shown, open, !!notifying],
  );
  const pingOf = (jobId: string) =>
    pings.data?.items.find((it) => it.jobId === jobId);
  // The titles only (#Q4817), under the prompt list's key, so whatever
  // refreshes the list (a write, a run) refreshes them too.
  const titles = useQuery(
    {
      enabled: shown,
      key: ["project-prompts", project?.id, "titles"],
      staleTime: PROMPT_LIST_STALE_TIME,
      handler: () =>
        prompts.listPromptTitles({
          params: { projectId: project?.id as number },
        }),
      onError: () => {},
    },
    [prompts, project?.id, shown],
  );
  const titleOf = (name: string | undefined) =>
    (name &&
      titles.data?.items.find((it) => it.name === jobPromptName(name))
        ?.title) ||
    name ||
    "";

  // Guard client-side as well (#Q4925): chat sessions stay warm on Bay's chat
  // lane between turns and belong in Settings > Prompts > Jobs, never in the
  // project header button or popover.
  const jobs = (list.data?.items ?? []).filter(
    (job) => job.subjectType !== "chat_session" && job.input.lane !== "chat",
  );
  // What is landing, from the status bar's own query (#Q5846): one request
  // for the bar and this popover.
  const landing = useProjectStatusBar(project?.id, shown).data?.landing;
  const frozenAt = list.data?.frozenAt;
  const freezable = can("prompt:manage");
  const recent = now - PromptJobsButton.RECENT_MS;
  const listed = jobs
    .filter(
      (job) =>
        jobInFlight(job.status) ||
        (job.endedAt !== undefined && Date.parse(job.endedAt) >= recent),
    )
    .sort((a, b) => b.queuedAt.localeCompare(a.queuedAt));
  const landJobId = landing?.job?.id;
  const landJobListed =
    landJobId !== undefined && listed.some((job) => job.id === landJobId);
  const waiting =
    landing && !landJobListed && landing.branches.length > 0
      ? landing
      : undefined;
  const running = listed.filter((job) => job.status === "running").length;
  const queued = listed.filter((job) => job.status === "queued").length;
  const inFlight = running + queued;
  const freeze = useJobsFreeze({
    projectId: project?.id,
    queuedCount: queued,
    onBeforeConfirm: () => setOpen(false),
  });

  // The clock the rows' elapsed time and the 15 minutes read: every second
  // while the list is open on a running job, every 30 s otherwise.
  useEffect(() => {
    const every = open && running > 0 ? 1000 : 30000;
    const timer = globalThis.setInterval(
      () => setNow(dateTime.nowMillis()),
      every,
    );
    return () => globalThis.clearInterval(timer);
  }, [open, running, dateTime]);

  // A job this tab started that ended: said once, then forgotten.
  useEffect(() => {
    if (started.length === 0) return;
    const ended = jobs.filter(
      (job) => started.includes(job.id) && !jobInFlight(job.status),
    );
    if (ended.length === 0) return;
    const last = ended[0]!;
    setStarted(started.filter((id) => !ended.some((job) => job.id === id)));
    setAnnouncement({
      jobId: last.id,
      ...(last.prompt ? { prompt: last.prompt } : {}),
      args: jobArgsText(last),
      word: last.status as "succeeded",
      at: dateTime.nowMillis(),
    });
  }, [jobs, started]);

  // An announcement shows for about three seconds.
  useEffect(() => {
    if (!announcement) return;
    const timer = globalThis.setTimeout(
      () => setAnnouncement(undefined),
      PromptJobsButton.ANNOUNCE_MS,
    );
    return () => globalThis.clearTimeout(timer);
  }, [announcement?.at]);

  // What the mobile app's Jobs tab reads.
  useEffect(() => {
    alepha.store.set(jobsListAtom, {
      ...alepha.store.get(jobsListAtom),
      shown,
      inFlight,
    });
  }, [alepha, shown, inFlight]);
  // Closed with the page it hangs from.
  useEffect(
    () => () => {
      alepha.store.set(jobsListAtom, jobsListAtom.options.default);
    },
    [alepha],
  );

  if (!shown) return null;

  // The args as the list reads them (`#Q12 Fix the cart`), once it holds
  // the job; the run itself only knew their raw values.
  const announced = announcement
    ? jobs.find((job) => job.id === announcement.jobId)
    : undefined;
  const announcedArgs =
    announcement?.args ?? (announced ? jobArgsText(announced) : "");

  const counts = [
    running > 0 && tr("jobs.header.running", { args: [String(running)] }),
    queued > 0 && tr("jobs.header.queued", { args: [String(queued)] }),
  ]
    .filter(Boolean)
    .join(" · ");
  const label = tr("jobs.header.open");

  const jobsCountLabel = tr(
    inFlight === 1 ? "jobs.statusBar.one" : "jobs.statusBar.other",
    { args: [String(inFlight)] },
  );
  const buttonTone =
    announcement?.word === "succeeded"
      ? "success"
      : announcement?.word === "failed" || announcement?.word === "timed_out"
        ? "danger"
        : running > 0
          ? "warning"
          : inFlight > 0
            ? "primary"
            : "default";

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <ProjectStatusBarButton
              open={open}
              tone={buttonTone}
              aria-label={label}
              title={label}
              data-testid="jobs-header-button"
              data-in-flight={inFlight}
              className="transition-[color,background-color] duration-300 motion-reduce:transition-none"
            />
          }
        >
          <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
            <SquareTerminal className="size-3.5" aria-hidden="true" />
            {running > 0 && (
              <span
                aria-hidden="true"
                data-testid="jobs-header-ring"
                className="bg-warning-text ring-background absolute -top-0.5 -right-0.5 size-1.5 rounded-full ring-1 motion-safe:animate-pulse"
              />
            )}
          </span>
          {announcement ? (
            <span
              className="max-w-72 truncate font-medium max-md:max-w-40"
              data-testid="jobs-header-announcement"
            >
              {titleOf(announcement.prompt)}
              {announcedArgs && (
                <span className="text-muted-foreground font-normal">
                  {" "}
                  {announcedArgs}
                </span>
              )}
              {" · "}
              {tr(JOB_HEADER_STATUS[announcement.word])}
            </span>
          ) : (
            <>
              <span data-testid="jobs-header-count" className="max-md:hidden">
                {jobsCountLabel}
              </span>
              {/* Icon and number on a phone (#Q5842). */}
              <span
                data-testid="jobs-header-count-compact"
                className="md:hidden"
              >
                {inFlight}
              </span>
            </>
          )}
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          // The trigger sits on the sidebar's border: the card overhangs it
          // (#Q5862).
          alignOffset={-8}
          sideOffset={8}
          arrow
          className="ring-foreground/20 dark:ring-foreground/25 w-96 max-w-[calc(100vw-1rem)] p-0 shadow-xl dark:shadow-black/60"
          data-testid="jobs-header-popover"
        >
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <span className="text-sm font-semibold">
              {tr("jobs.header.title")}
            </span>
            <span className="text-muted-foreground text-xs">
              {counts || tr("jobs.header.idle")}
            </span>
            {(freezable || frozenAt) && (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="minimal"
                        className={cn(
                          "ms-auto aria-disabled:pointer-events-auto aria-disabled:opacity-50 aria-disabled:not-aria-busy:cursor-not-allowed aria-disabled:active:translate-y-0",
                          frozenAt &&
                            "bg-sky-500/10 text-sky-500 hover:bg-sky-500/20 hover:text-sky-600 dark:hover:text-sky-400",
                        )}
                        aria-label={
                          frozenAt
                            ? freezable
                              ? tr("jobs.unfreeze")
                              : tr("jobs.frozen")
                            : tr("jobs.freeze")
                        }
                        focusableWhenDisabled
                        disabled={!freezable}
                        loading={freeze.loading}
                        onClick={() => {
                          if (freezable) void freeze.run(!frozenAt);
                        }}
                        data-testid="jobs-header-freeze"
                        data-frozen={frozenAt ? "true" : "false"}
                      />
                    }
                  >
                    <Snowflake className="size-3.5" aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent data-testid="jobs-header-freeze-tooltip">
                    {frozenAt ? (
                      <span>
                        {tr("jobs.frozen")} <TimeAgo value={frozenAt} />
                      </span>
                    ) : (
                      tr("jobs.freeze")
                    )}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
          </div>
          {waiting && (
            <div
              className="border-b px-3 py-2"
              data-testid="jobs-header-landing"
            >
              <div className="flex items-center gap-2">
                <GitMerge
                  className="text-primary size-3.5 shrink-0"
                  aria-hidden
                />
                <span
                  className="text-xs font-medium"
                  data-testid="jobs-header-landing-count"
                >
                  {waiting.branches.length === 1
                    ? tr("jobs.header.landingOne")
                    : tr("jobs.header.landingMany", {
                        args: [String(waiting.branches.length)],
                      })}
                </span>
                {waiting.canLand && (
                  <span className="ms-auto">
                    <LandNowButton />
                  </span>
                )}
              </div>
              <LandingBranchList
                branches={waiting.branches}
                onNavigate={() => setOpen(false)}
                testIdPrefix="jobs-header-landing-"
                className="max-h-40 ps-5.5"
              />
            </div>
          )}
          {/* With nothing listed, a line between the header and the link
            rather than their two borders against each other (#Q4570),
            drawn like the dashboard's empty Running jobs tile: its small
            muted Coffee icon centred above the line (#Q4660). A 20 px
            lucide icon, not the companion, which is drawn for 120 px and
            up and is too big for a 24rem popover (#F1559). */}
          {listed.length === 0 && !waiting && (
            <div
              className="text-muted-foreground flex flex-col items-center justify-center gap-1.5 px-3 py-6 text-center text-[12.5px] text-balance"
              data-testid="jobs-header-empty"
            >
              <Coffee
                className="text-muted-foreground/60 size-5"
                aria-hidden
                data-testid="jobs-header-empty-icon"
              />
              <span>
                {tr("jobs.header.empty", {
                  args: [String(PromptJobsButton.RECENT_MS / 60_000)],
                })}
              </span>
            </div>
          )}
          {listed.length > 0 && (
            <ul className="max-h-[28rem] overflow-y-auto">
              {(() => {
                let runningSeen = 0;
                return listed.map((job) => {
                  const tailPreview =
                    job.status === "running"
                      ? runningSeen++ < PromptJobsButton.MAX_LIVE_TAIL_PREVIEWS
                      : false;
                  return (
                    <PromptJobsRow
                      key={job.id}
                      job={job}
                      title={titleOf(job.prompt) || job.kind}
                      now={now}
                      open={open}
                      tailPreview={tailPreview}
                      href={jobHref(slug, job)}
                      onOpen={() => setOpen(false)}
                      {...(jobInFlight(job.status)
                        ? {
                            onNotify: () => {
                              setOpen(false);
                              setNotifying(job);
                            },
                            notified: !!pingOf(job.id),
                          }
                        : {})}
                      {...(landing &&
                      job.id === landJobId &&
                      landing.branches.length > 0
                        ? { landing: landing.branches }
                        : {})}
                    />
                  );
                });
              })()}
            </ul>
          )}
          <Link
            href={`/${slug}/settings/prompts/jobs`}
            className="text-muted-foreground hover:text-foreground flex items-center justify-center gap-1.5 border-t px-3 py-2 text-xs"
            onClick={() => setOpen(false)}
            data-testid="jobs-header-all"
          >
            {tr("jobs.header.all")}
            <ArrowUpRight className="size-3" />
          </Link>
        </PopoverContent>
      </Popover>
      {notifying && (
        <PromptJobPingDialog
          key={notifying.id}
          job={jobs.find((it) => it.id === notifying.id) ?? notifying}
          title={titleOf(notifying.prompt) || notifying.kind}
          ping={pingOf(notifying.id)}
          loading={!pings.data && !pings.error}
          onClose={() => setNotifying(undefined)}
        />
      )}
    </>
  );
};

/**
 * How long an ended job stays listed: 15 minutes (#Q4514).
 */
PromptJobsButton.RECENT_MS = 15 * 60_000;

/**
 * Maximum number of concurrently running rows that fetch live log tail
 * previews when the popover opens (#Q5626): bounds N+1 fan-out and keeps
 * requests below the `ui.repeated-action` threshold.
 */
PromptJobsButton.MAX_LIVE_TAIL_PREVIEWS = 5;

/**
 * How long the button says a job's name: about three seconds.
 */
PromptJobsButton.ANNOUNCE_MS = 3000;

export default PromptJobsButton;
