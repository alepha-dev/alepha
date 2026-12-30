import {
  AiChatComposer,
  type AiChatComposerProps,
  AiChatPanel,
  type AiChatToolStep,
} from "@alepha/ui/ai";
import type { ChatAssistantController } from "@lore/chat/api";
import type {
  AssistantSessionResource,
  ChatMessageResource,
} from "@lore/chat/schemas";
import type { HostJobController } from "@lore/core/api";
import {
  HOST_JOB_CHANGED,
  JobCiRuns,
  JobSilence,
  type TraceStepCard,
} from "@lore/core/schemas";
import {
  ComposerTray,
  currentProjectAtom,
  InlineTypedReferences,
  type JobChildCardStep,
  JobCiMatch,
  jobLiveAtom,
  lastModePath,
  MemberFeedHub,
  pageStatusAtom,
  sidePanelAtom,
  useElapsed,
  useInspectorReference,
  useJobCiRuns,
  useJobLive,
  useMemberFeed,
  usePageCrumb,
} from "@lore/core/web";
import {
  JobSessionActions,
  JobSessionOperationalSection,
} from "@lore/prompts/web";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { useEffect, useMemo, useRef } from "react";

import AgentsBotSwitch from "./AgentsBotSwitch.tsx";
import AgentsWorkspace, { useBelowBreakpoint } from "./AgentsWorkspace.tsx";
import AssistantHarnessInspector from "./AssistantHarnessInspector.tsx";
import { assistantOpenAtom } from "./assistantOpenAtom.ts";
import AssistantQuotable from "./AssistantQuotable.tsx";
import AssistantReply from "./AssistantReply.tsx";
import { useAssistantRuntime } from "./assistantRuntime.ts";
import { AssistantCards } from "./cards/AssistantCards.ts";
import AssistantCardStep from "./cards/AssistantCardStep.tsx";
import JobQueuedCard from "./cards/JobQueuedCard.tsx";
import { sessionFilePath } from "./files/sessionFiles.ts";
import SessionStepFile from "./files/SessionStepFile.tsx";
import { useSessionCode } from "./files/useSessionCode.ts";
import { useSessionFiles } from "./files/useSessionFiles.ts";
import { jobGitHubCredential } from "./jobGitHubCredential.ts";
import JobPromptLauncher from "./JobPromptLauncher.tsx";
import { JobLiveEntry } from "./live/JobLiveEntry.ts";
import { SessionActivityReader } from "./live/SessionActivityReader.ts";
import SessionActivitySection from "./live/SessionActivitySection.tsx";
import { SessionLive } from "./live/SessionLive.ts";
import SessionLiveHeader from "./live/SessionLiveHeader.tsx";
import SessionLiveStrip from "./live/SessionLiveStrip.tsx";
import SessionRunningNow from "./live/SessionRunningNow.tsx";
import SessionSilentStrip from "./live/SessionSilentStrip.tsx";
import { useLiveLabel } from "./live/useLiveLabel.ts";
import { isJobAgentId, RUNNER_AGENT_ID } from "./useAssistantAgents.ts";
import { useJobChildCards } from "./useJobChildCards.tsx";

export interface AgentsPageProps {
  session?: AssistantSessionResource;
}

/**
 * Agents mode page (#Q5579): binds `/<project>/agents`, `/<project>/agents/new`,
 * and `/<project>/agents/:conversationId` to the root `AssistantRuntime` and
 * renders the conversation and inspector on the Folio workspace's panes.
 */
const AgentsPage = (props: AgentsPageProps) => {
  const { tr } = useI18n();
  const runtime = useAssistantRuntime();
  const state = useRouterState();
  // Cross-module route names (`projectAgents`, `projectAgentNew`,
  // `projectAgentConversation`, `projectDashboard`).
  const router = useRouter<any>();
  const [, setOpen] = useStore(assistantOpenAtom);
  const [, setSidePanel] = useStore(sidePanelAtom);
  const [project] = useStore(currentProjectAtom);
  const api = useClient<ChatAssistantController>();
  const hostJobApi = useClient<HostJobController>();
  const queryClient = useQueryClient();
  const alepha = useAlepha();
  const dateTime = useInject(DateTimeProvider);
  const memberFeedHub = useInject(MemberFeedHub);

  const routeName = state.name ?? "";
  const urlConversationId = state.params.conversationId as string | undefined;
  const projectId = runtime?.project.id ?? 0;
  const projectSlug = runtime?.project.slug ?? "";
  const hasRuntime = !!runtime;
  const currentConversationId = runtime?.chat.conversationId;
  const selectedAgentId = runtime?.selectedAgent?.id;
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;

  const isBelowLg = useBelowBreakpoint(1023);
  const isPhone = useBelowBreakpoint(767);
  const referencePanel = useInspectorReference({
    surface: "agents",
    projectId,
    projectSlug,
    enabled: !isBelowLg,
    scopeKey: currentConversationId,
    onOpen: () => runtimeRef.current?.setInspectorOpen(true),
  });

  // Only fall back to the route loader's session when it matches the active
  // conversation (avoid flashing the previous session's metadata while a
  // newer `router.push` is still in flight, #Q5667).
  const loaderSession =
    !currentConversationId || currentConversationId === urlConversationId
      ? props.session
      : undefined;
  const effectiveSession = runtime?.session ?? loaderSession;
  const customTitleFromSession = effectiveSession?.title?.trim() || undefined;
  const sessionTitleForCrumb =
    routeName === "projectAgentConversation"
      ? (customTitleFromSession ?? runtime?.conversationTitle ?? runtime?.title)
      : runtime?.title;
  usePageCrumb(routeName, sessionTitleForCrumb, { onPage: true });

  // Sync the selected agent from the loader/session when opening a
  // conversation by URL, without triggering `useAssistantChat`'s wipe.
  // Never fall back to `runtime.session` while `currentConversationId` still
  // points at the previous conversation, or a URL-driven cross-agent jump
  // would lock `syncedConversationRef` to the previous session's agent.
  const syncedConversationRef = useRef<string | undefined>(undefined);
  const loadedAgent =
    props.session?.agent ??
    (currentConversationId === urlConversationId
      ? runtime?.session?.agent
      : undefined);
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt || routeName !== "projectAgentConversation" || !urlConversationId) {
      // This page outlives its URL: a session left for New is synced again
      // when it is opened again.
      syncedConversationRef.current = undefined;
      return;
    }
    if (loadedAgent && syncedConversationRef.current !== urlConversationId) {
      syncedConversationRef.current = urlConversationId;
      rt.syncAgentForConversation(loadedAgent);
    }
  }, [hasRuntime, routeName, urlConversationId, loadedAgent]);

  // Open the URL's conversation when on `/agents/:conversationId` (#Q5667).
  // Keyed strictly on the URL (never `currentConversationId`) and always
  // marks `openedUrlRef` when a URL is observed so an in-flight navigation
  // whose `listChatMessages` resolves ahead of the route loader never bounces
  // back to the previous URL's conversation.
  const openedUrlRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt || routeName !== "projectAgentConversation" || !urlConversationId) {
      openedUrlRef.current = undefined;
      return;
    }
    if (openedUrlRef.current === urlConversationId) {
      return;
    }
    openedUrlRef.current = urlConversationId;
    if (rt.chat.conversationId !== urlConversationId) {
      rt.onOpenConversation(urlConversationId);
    }
  }, [hasRuntime, routeName, urlConversationId]);

  // Entering `/agents/new` starts empty (does not auto-open an existing
  // session). Sending turn 1 transitions `conversationId` from `undefined` to
  // the new room UUID and replaces the URL to `/agents/:conversationId`.
  // Wait until an empty `currentConversationId` has been observed before
  // navigating so StrictMode double-effects or intermediate renders while
  // `onNewSession` flushes never bounce back to the previous conversation.
  const requestedClearForNewRef = useRef(false);
  const seenEmptyOnNewRef = useRef(false);
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    if (routeName !== "projectAgentNew") {
      requestedClearForNewRef.current = false;
      seenEmptyOnNewRef.current = false;
      return;
    }
    if (!currentConversationId) {
      // Reached with no session open, but the last one's bot still answering
      // (`/clear`, then Back): New is with the bot its button shows.
      if (!seenEmptyOnNewRef.current) rt.releaseAgent?.();
      seenEmptyOnNewRef.current = true;
      return;
    }
    if (!seenEmptyOnNewRef.current) {
      if (!requestedClearForNewRef.current) {
        requestedClearForNewRef.current = true;
        rt.onNewSession();
      }
      return;
    }
    // A sidebar click or explicit `onOpenConversation` already owns its own
    // `router.push`; only turn 1 creating a brand-new room from `/agents/new`
    // replaces the URL here (#Q5667).
    if (currentConversationId === rt.lastOpenedConversationId) {
      return;
    }
    if (projectSlug) {
      void router.push("projectAgentConversation", {
        params: {
          projectSlug,
          conversationId: currentConversationId,
        },
        replace: true,
      });
    }
  }, [hasRuntime, routeName, currentConversationId, projectSlug, router]);

  // Landing on `/agents` (bare): open the conversation the float last showed,
  // else the newest conversation for the selected agent, else stay empty until
  // turn 1 creates one. Guarded by `redirectedLandingRef` so re-renders while
  // `router.push` resolves never repeat the open + navigation calls.
  const needLandingList =
    hasRuntime &&
    routeName === "projectAgents" &&
    !currentConversationId &&
    projectId > 0;
  const landingConversations = useQuery(
    {
      key: ["assistant-conversations", projectId, selectedAgentId],
      staleTime: [5, "seconds"],
      handler: () =>
        api.listAssistantConversations({
          params: { projectId },
          query: selectedAgentId ? { agentId: selectedAgentId } : {},
        }),
      enabled: needLandingList,
    },
    [api, projectId, selectedAgentId, needLandingList],
  );

  const redirectedLandingRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt || routeName !== "projectAgents" || !projectSlug) {
      redirectedLandingRef.current = undefined;
      return;
    }
    if (currentConversationId) {
      if (redirectedLandingRef.current === currentConversationId) return;
      redirectedLandingRef.current = currentConversationId;
      void router.push("projectAgentConversation", {
        params: {
          projectSlug,
          conversationId: currentConversationId,
        },
        replace: true,
      });
      return;
    }
    const items = landingConversations.data?.items ?? [];
    // `listAssistantConversations` orders pinned sessions ahead of unpinned
    // ones (#Q5590); bare `/agents` still lands on the newest session overall.
    const newest = items.reduce<(typeof items)[number] | undefined>(
      (best, item) => (!best || item.updatedAt > best.updatedAt ? item : best),
      undefined,
    );
    if (newest && redirectedLandingRef.current !== newest.id) {
      redirectedLandingRef.current = newest.id;
      rt.onOpenConversation(newest.id);
      void router.push("projectAgentConversation", {
        params: {
          projectSlug,
          conversationId: newest.id,
        },
        replace: true,
      });
    }
  }, [
    hasRuntime,
    routeName,
    currentConversationId,
    landingConversations.data,
    projectSlug,
    router,
  ]);

  const jobAgents = runtime?.jobAgents ?? [];
  const isJobSession =
    isJobAgentId(jobAgents, selectedAgentId) ||
    isJobAgentId(jobAgents, effectiveSession?.agent);
  // The job-mode bot whose launcher shows (#E240): the one picked, `Job`
  // by default.
  const launcherBot =
    jobAgents.find((agent) => agent.id === selectedAgentId) ??
    jobAgents.find((agent) => agent.id === RUNNER_AGENT_ID);
  const primaryHostJobId =
    effectiveSession?.hostJob?.id ?? effectiveSession?.jobId ?? "";
  const chatMessages = runtime?.chat.messages;
  const chatItems = runtime?.chat.items;
  const chatJobIds = runtime?.chat.jobIdByMessageId;
  const hostJobIds = useMemo(() => {
    if (!isJobSession) return [];
    const ids = new Set<string>();
    if (primaryHostJobId) ids.add(primaryHostJobId);
    for (const msg of chatMessages ?? []) {
      if (msg.agentRun?.jobId) ids.add(msg.agentRun.jobId);
    }
    return [...ids];
  }, [isJobSession, primaryHostJobId, chatMessages]);
  const toolSteps = useMemo<JobChildCardStep[]>(() => {
    if (!isJobSession) return [];
    const steps: JobChildCardStep[] = [];
    // The questions a job's answer asked (#Q5764), drawn at the `ask`
    // steps that asked them, the latest at the last one. A harness that
    // names the call otherwise (ACP) gets it at the answer's last step, so
    // a waiting question always has its card.
    const askOf = new Map<string, NonNullable<JobChildCardStep["pending"]>>();
    for (const msg of chatMessages ?? []) {
      const pending = msg.agentRun?.pending;
      if (!pending) continue;
      const asks = [...(msg.agentRun?.asked ?? []), pending].map((it) => ({
        ...it,
        messageId: msg.id,
      }));
      const tools = (chatItems ?? []).filter(
        (item) => item.role === "tool" && item.id.startsWith(`${msg.id}-tool-`),
      );
      const named = tools.filter((item) =>
        /(^|[._\s:-])ask$/i.test(item.name ?? ""),
      );
      const anchors = named.length ? named : tools.slice(-1);
      for (let k = 1; k <= Math.min(asks.length, anchors.length); k += 1) {
        askOf.set(anchors[anchors.length - k]!.id, asks[asks.length - k]!);
      }
    }
    // A tool line's id is `<message id>-tool-<n>` (`useAssistantChat`).
    const jobIdOf = (itemId: string): string | undefined =>
      chatJobIds?.[itemId.replace(/-tool-\d+$/, "")];
    // A run of consecutive tool calls is one folded trace (`AiChatPanel`'s
    // grouping): a message between two calls starts the next run.
    let run = -1;
    let inRun = false;
    for (const item of chatItems ?? []) {
      if (item.role !== "tool") {
        inRun = false;
        continue;
      }
      if (!inRun) {
        run += 1;
        inRun = true;
      }
      if (!item.name) continue;
      steps.push({
        run,
        ...(item.stepId ? { id: item.stepId } : {}),
        name: item.name,
        state: item.running
          ? "running"
          : item.denied
            ? "denied"
            : item.isError
              ? "failed"
              : "done",
        ...(item.background ? { background: true } : {}),
        ...(item.detail ? { detail: item.detail } : {}),
        ...(item.result !== undefined ? { result: item.result } : {}),
        ...(item.summary ? { summary: item.summary } : {}),
        ...(item.startedAt ? { startedAt: item.startedAt } : {}),
        ...(item.kind ? { kind: item.kind } : {}),
        ...(item.durationMs !== undefined
          ? { durationMs: item.durationMs }
          : {}),
        ...(item.previewTruncated ? { previewTruncated: true } : {}),
        ...(item.card ? { card: item.card as TraceStepCard } : {}),
        ...(item.jobUrl ? { jobUrl: item.jobUrl } : {}),
        ...(jobIdOf(item.id) ? { jobId: jobIdOf(item.id) } : {}),
        ...(askOf.has(item.id) ? { pending: askOf.get(item.id)! } : {}),
      });
    }
    return steps;
  }, [isJobSession, chatItems, chatJobIds, chatMessages]);
  const hostJobKey = ["job-session-host-job", primaryHostJobId];
  const hostJobQuery = useQuery(
    {
      key: hostJobKey,
      enabled: Boolean(isJobSession && primaryHostJobId),
      // The session's cards read the job under the same key, and mount once
      // this read has answered (#Q5924).
      staleTime: [2, "seconds"],
      // Its last output is not pushed: read while it runs, for its silence
      // (#Q6544).
      runEvery:
        effectiveSession?.hostJob?.status === "running"
          ? [1, "minute"]
          : undefined,
      handler: () => hostJobApi.getJob({ params: { jobId: primaryHostJobId } }),
    },
    [hostJobApi, isJobSession, primaryHostJobId],
  );
  const hostJobDetail = hostJobQuery.data;
  // What the job does now (#Q6540), read from its running answer.
  const liveLabel = useLiveLabel();
  const sessionLive = useMemo(
    () =>
      isJobSession &&
      effectiveSession?.hostJob?.status !== "queued" &&
      hostJobDetail?.status !== "queued"
        ? SessionLive.read(chatMessages ?? NO_MESSAGES)
        : undefined,
    [
      isJobSession,
      chatMessages,
      effectiveSession?.hostJob?.status,
      hostJobDetail?.status,
    ],
  );
  // The CI runs its calls started (#Q6574): a call answers at once, and the
  // job waits on the run, or ended its turn, while it moves.
  const ciRuns = useJobCiRuns({ projectId, hostJobIds, follows: true });
  const shownLive = SessionLive.withCi(sessionLive, ciRuns);
  // What the lists and the tab's title say of it, before a frame says it.
  const jobLive = useJobLive(Boolean(shownLive));
  const jobLiveState =
    shownLive && currentConversationId
      ? jobLive.of({
          ...hostJobDetail,
          status: "running",
          roomId: currentConversationId,
          jobId: hostJobDetail?.id,
          idleSeconds: hostJobDetail?.input.idleSeconds,
        })
      : undefined;
  const pageStatus = jobLiveState ? jobLive.text(jobLiveState) : undefined;
  useEffect(() => {
    alepha.store.set(pageStatusAtom, pageStatus);
    return () => {
      alepha.store.set(pageStatusAtom, undefined);
    };
  }, [alepha, pageStatus]);
  const waitingLive =
    shownLive?.phase === "waiting" || shownLive?.ci ? shownLive : undefined;
  const movingCi = useMemo(() => {
    const { byStep } = JobCiMatch.match(ciRuns, toolSteps);
    return ciRuns
      .filter((run) => JobCiRuns.moving(run))
      .map((run) => ({
        run,
        stepId: toolSteps.find((step) =>
          byStep.get(JobCiMatch.keyOf(step))?.includes(run),
        )?.id,
      }));
  }, [ciRuns, toolSteps]);
  // A job that writes nothing (#Q6544), counted by the quarter minute here:
  // the strip and the top bar count each second on their own.
  useElapsed(sessionLive ? hostJobDetail?.lastEventAt : undefined, true, 15);
  const silent =
    sessionLive && hostJobDetail
      ? JobSilence.read(
          { ...hostJobDetail, idleSeconds: hostJobDetail.input.idleSeconds },
          dateTime.nowMillis(),
        )
      : undefined;
  const silentSince = silent
    ? (hostJobDetail?.lastEventAt ?? hostJobDetail?.startedAt)
    : undefined;
  // It moved since: its last output is read again, which ends the silence.
  useEffect(() => {
    if (silentSince) queryClient.invalidate(hostJobKey);
  }, [chatMessages]);
  useEffect(() => {
    if (!isJobSession || !currentConversationId) return;
    const entries = alepha.store.get(jobLiveAtom);
    const entry = JobLiveEntry.read(chatMessages ?? NO_MESSAGES, 0);
    if (!entry || entries[currentConversationId]) return;
    alepha.store.set(jobLiveAtom, {
      ...entries,
      [currentConversationId]: entry,
    });
  }, [alepha, isJobSession, currentConversationId, chatMessages]);
  const hasActivity = useMemo(
    () =>
      isJobSession &&
      SessionActivityReader.read(
        chatMessages ?? NO_MESSAGES,
        dateTime.nowMillis(),
      ) !== undefined,
    [isJobSession, chatMessages, dateTime],
  );
  // The quest the job works (#Q5765): its subject when it is a quest, else
  // the quest its key is pinned to.
  const jobQuestNumber =
    hostJobDetail?.subjectType === "quest" &&
    /^\d+$/.test(hostJobDetail.subjectId ?? "")
      ? Number(hostJobDetail.subjectId)
      : hostJobDetail?.input.key?.questId;
  // The files the session touches, one of them open in the inspector's place
  // (#Q6154): only for a repository Lore hosts and the viewer reads.
  const live = Boolean(
    runtime?.chat.answering || effectiveSession?.hostJob?.status === "running",
  );
  const files = useSessionFiles({
    messages: chatMessages ?? NO_MESSAGES,
    workspace: effectiveSession?.workspace,
    // Paused while the reader has a reference open in the pane.
    live: live && !referencePanel.active,
    scope: currentConversationId,
    onOpen: () => {
      referencePanel.close();
      runtimeRef.current?.setInspectorOpen(true);
    },
  });
  const code = useSessionCode({
    branch: effectiveSession?.hostJob?.branch ?? effectiveSession?.ref,
    commit: effectiveSession?.commit,
    enabled: files.steps.length > 0,
  });
  const jobChildCards = useJobChildCards({
    projectId,
    projectSlug,
    hostJobId: primaryHostJobId,
    hostJobIds,
    running:
      isJobSession &&
      Boolean(
        runtime?.chat.answering ||
        effectiveSession?.hostJob?.status === "queued" ||
        effectiveSession?.hostJob?.status === "running",
      ),
    toolSteps,
    ...(effectiveSession?.hostJob?.branch
      ? { branch: effectiveSession.hostJob.branch }
      : {}),
    ...(effectiveSession?.workspace
      ? { workspace: effectiveSession.workspace }
      : {}),
    ...(jobQuestNumber !== undefined ? { questNumber: jobQuestNumber } : {}),
    ...(currentConversationId ? { roomId: currentConversationId } : {}),
    canSteer: Boolean(effectiveSession?.hostJob?.canSteer),
    ...(runtime ? { focusStep: runtime.focusStep } : {}),
    ...(code
      ? {
          openFile: (path: string) =>
            files.open(
              sessionFilePath({ detail: path }, effectiveSession)?.path ?? path,
            ),
        }
      : {}),
  });

  // A `review-epic` job's session docks its epic's open review questions
  // above the composer (#Q5880); its key is pinned to the epic's number.
  const reviewEpicNumber =
    isJobSession && hostJobDetail?.prompt === "review-epic"
      ? hostJobDetail.input.key?.epicId
      : undefined;
  const renderComposer = runtime?.panelProps.renderComposer;
  // The summary goes where the member could type it: not to a job that is
  // queued, nor to one running that takes no message (as the composer).
  const trayJob = effectiveSession?.hostJob;
  const traySends =
    Boolean(trayJob?.canSteer) &&
    trayJob?.status !== "queued" &&
    !trayJob?.awaitsMachine &&
    !(trayJob?.status === "running" && !trayJob.pokeable);
  // The same function for a job's whole session: what is above the box comes
  // and goes with it mounted, so a message being typed is kept.
  const composerWithTray = isJobSession
    ? (composer: AiChatComposerProps) => (
        <div className="flex flex-col gap-2">
          {reviewEpicNumber !== undefined && (
            <ComposerTray
              context={{
                projectId,
                projectSlug,
                epicNumbers: [reviewEpicNumber],
                ...(currentConversationId
                  ? { roomId: currentConversationId }
                  : {}),
                ...(traySends ? { send: composer.onSend } : {}),
              }}
            />
          )}
          {silent && hostJobDetail ? (
            <SessionSilentStrip
              job={hostJobDetail}
              onChanged={() => queryClient.invalidate(hostJobKey)}
            />
          ) : (
            waitingLive && <SessionLiveStrip live={waitingLive} />
          )}
          {renderComposer ? (
            renderComposer(composer)
          ) : (
            <AiChatComposer {...composer} />
          )}
        </div>
      )
    : undefined;

  const sessionJobStatus = effectiveSession?.hostJob?.status;
  // A queued job runs no agent yet (#Q5812), nor does one its machine has not
  // picked up (#Q6536): its card says what it waits on instead of
  // "Thinking…", until either read says it started.
  const queuedJob =
    isJobSession &&
    (hostJobDetail?.awaitsMachine
      ? !effectiveSession?.hostJob ||
        sessionJobStatus === "queued" ||
        effectiveSession.hostJob.awaitsMachine
      : hostJobDetail?.status === "queued" &&
        (sessionJobStatus ?? "queued") === "queued")
      ? hostJobDetail
      : undefined;

  // Refresh the backing host job and session metadata whenever the server
  // pushes a `job.changed` frame (e.g., `queued` -> `running` -> terminal) or
  // after a member-feed resync, so live steering unlocks and header/inspector
  // operational controls stay current without polling (#E236, #Q5600).
  useMemberFeed<{ jobId?: string }>(
    HOST_JOB_CHANGED,
    (frame) => {
      if (!isJobSession || !primaryHostJobId) return;
      if (frame.jobId !== primaryHostJobId) return;
      memberFeedHub.refresh(["job-session-host-job", primaryHostJobId]);
      if (currentConversationId) {
        memberFeedHub.refresh([
          "assistant-session",
          projectId,
          currentConversationId,
        ]);
      }
    },
    () => {
      if (!isJobSession || !primaryHostJobId) return;
      memberFeedHub.refresh(["job-session-host-job", primaryHostJobId]);
      if (currentConversationId) {
        memberFeedHub.refresh([
          "assistant-session",
          projectId,
          currentConversationId,
        ]);
      }
    },
  );

  const lastHostJobSyncRef = useRef<
    { jobId: string; status: string | undefined } | undefined
  >(undefined);
  useEffect(() => {
    if (!isJobSession || !primaryHostJobId) {
      lastHostJobSyncRef.current = undefined;
      return;
    }
    const prev = lastHostJobSyncRef.current;
    if (
      prev &&
      prev.jobId === primaryHostJobId &&
      prev.status !== sessionJobStatus &&
      sessionJobStatus
    ) {
      memberFeedHub.refresh(["job-session-host-job", primaryHostJobId]);
    }
    lastHostJobSyncRef.current = {
      jobId: primaryHostJobId,
      status: sessionJobStatus,
    };
  }, [isJobSession, primaryHostJobId, sessionJobStatus, memberFeedHub]);

  if (!runtime || !runtime.available) {
    return null;
  }

  const showJobLauncher =
    isJobSession && !currentConversationId && !urlConversationId;

  const handleFloat = () => {
    setSidePanel({ panel: "assistant" });
    setOpen(true);
    const remembered = lastModePath(projectSlug, "project");
    if (remembered) {
      void router.push(remembered);
      return;
    }
    void router.push("projectDashboard", { params: { projectSlug } });
  };

  const sessionTitleText =
    customTitleFromSession || runtime.conversationTitle || runtime.title;
  // The open session's bot, which may no longer be listed, else New's.
  const botId = currentConversationId
    ? (effectiveSession?.agent ?? selectedAgentId)
    : selectedAgentId;
  const bot =
    [...jobAgents, ...runtime.agents].find((it) => it.id === botId) ??
    (!botId || botId === "lore"
      ? { id: "lore", name: tr("assistant.title"), builtin: "lore" }
      : { id: botId, name: runtime.title, builtin: botId });
  const handleSelectBot = (agentId: string | undefined) => {
    runtime.selectAgent(agentId);
    runtime.onNewSession();
    void router.push("projectAgentNew", { params: { projectSlug } });
  };
  const referenceClick = !isBelowLg ? referencePanel.openHref : undefined;

  return (
    <AgentsWorkspace
      title={
        <InlineTypedReferences
          text={sessionTitleText}
          projectId={projectId}
          projectSlug={projectSlug}
          onReferenceClick={referenceClick}
        />
      }
      {...(isPhone
        ? {
            bot: (
              <AgentsBotSwitch
                bot={bot}
                agents={runtime.agents}
                jobAgents={jobAgents}
                showLore={runtime.chatAllowed}
                projectTitle={runtime.project.title}
                onSelect={handleSelectBot}
              />
            ),
            titleHidden: sessionTitleText === bot.name,
          }
        : {})}
      session={effectiveSession}
      inspectorOpen={runtime.inspectorOpen}
      inspectorWide={Boolean(code && files.shown && !referencePanel.active)}
      isBelowLg={isBelowLg}
      onToggleInspector={runtime.toggleInspector}
      onFloat={!isJobSession && runtime.chatAllowed ? handleFloat : undefined}
      floatLabel={tr("assistant.float")}
      openInspectorLabel={tr("assistant.inspector.open")}
      headerState={
        shownLive ? (
          <SessionLiveHeader live={shownLive} silentSince={silentSince} />
        ) : undefined
      }
      headerActions={
        isJobSession && hostJobDetail ? (
          <JobSessionActions
            job={hostJobDetail}
            projectId={projectId}
            projectSlug={projectSlug}
            onChanged={() => {
              queryClient.invalidate(hostJobKey);
              if (currentConversationId) {
                queryClient.invalidate([
                  "assistant-session",
                  projectId,
                  currentConversationId,
                ]);
              }
            }}
          />
        ) : undefined
      }
      center={
        showJobLauncher ? (
          <JobPromptLauncher
            projectId={projectId}
            projectSlug={projectSlug}
            bot={launcherBot}
            onStarted={(roomId) => {
              runtime.onOpenConversation(roomId);
              if (projectSlug) {
                void router.push("projectAgentConversation", {
                  params: { projectSlug, conversationId: roomId },
                });
              }
            }}
          />
        ) : (
          <AiChatPanel
            key={runtime.panelKey}
            {...runtime.panelProps}
            {...(composerWithTray ? { renderComposer: composerWithTray } : {})}
            renderContent={(content: string) => (
              <AssistantQuotable onQuote={runtime.onQuote}>
                <AssistantReply
                  content={content}
                  projectId={projectId}
                  projectSlug={projectSlug}
                  onReferenceClick={referenceClick}
                />
              </AssistantQuotable>
            )}
            renderUserContent={(content: string) => (
              <InlineTypedReferences
                text={content}
                projectId={projectId}
                projectSlug={projectSlug}
                onReferenceClick={referenceClick}
              />
            )}
            emptyHero={runtime.expandedEmptyHero}
            // The URL of a session names one to open, never a new one.
            emptyComposer={!urlConversationId}
            emptyFooter={runtime.expandedEmptyFooter}
            suggestions={[]}
            maximized
            hideHeader
            focusedStepId={runtime.focusedStepId}
            renderMessageActions={runtime.renderMessageActions}
            renderToolDetail={(step: AiChatToolStep) => {
              const at = code && sessionFilePath(step, effectiveSession);
              if (!at) return undefined;
              const view = step.kind === "edit" ? "diff" : "file";
              return (
                <SessionStepFile
                  path={at.path}
                  active={
                    files.shown?.path === at.path && files.shown.view === view
                  }
                  onOpen={() => files.open(at.path, { view, line: at.line })}
                />
              );
            }}
            renderToolCard={(step: AiChatToolStep) => {
              // A card the bot showed (#E249), else a job's step card.
              const payload = AssistantCards.payloadOf(step.card);
              return payload ? (
                <AssistantCardStep
                  payload={payload}
                  projectId={projectId}
                  projectSlug={projectSlug}
                  botName={runtime.title}
                  onReferenceClick={referenceClick}
                />
              ) : (
                jobChildCards.renderToolCard?.(step)
              );
            }}
            renderAfterItems={jobChildCards.renderAfterItems}
            busyLabel={
              shownLive && shownLive.phase !== "thinking"
                ? liveLabel(shownLive)
                : undefined
            }
            busyIndicator={
              queuedJob ? (
                <JobQueuedCard
                  job={queuedJob}
                  onMoved={() => queryClient.invalidate(hostJobKey)}
                />
              ) : undefined
            }
          />
        )
      }
      inspector={
        <AssistantHarnessInspector
          projectId={projectId}
          projectSlug={projectSlug}
          messages={runtime.chat.messages}
          session={effectiveSession}
          restarting={runtime.restarting}
          onFocusStep={runtime.focusStep}
          onRestartWarmSession={runtime.onRestartWarmSession}
          onClose={() => {
            referencePanel.close();
            runtime.toggleInspector();
          }}
          closeLabel={tr("assistant.inspector.close")}
          files={files}
          code={code}
          live={live}
          onQuote={runtime.onQuote}
          reference={referencePanel.active}
          onBackReference={referencePanel.close}
          onOpenReference={!isBelowLg ? referencePanel.openHref : undefined}
          githubCredential={
            isJobSession
              ? jobGitHubCredential(hostJobDetail, project?.repositoryUrl)
              : undefined
          }
          liveSections={
            isJobSession && (shownLive || hasActivity) ? (
              <>
                <SessionRunningNow
                  steps={sessionLive?.steps ?? []}
                  ciRuns={movingCi}
                  onFocusStep={runtime.focusStep}
                />
                <SessionActivitySection
                  messages={chatMessages ?? NO_MESSAGES}
                  live={Boolean(sessionLive)}
                  separator={Boolean(
                    shownLive?.steps.length || movingCi.length,
                  )}
                />
              </>
            ) : undefined
          }
          jobOperational={
            isJobSession && hostJobDetail ? (
              <JobSessionOperationalSection
                job={hostJobDetail}
                projectSlug={projectSlug}
              />
            ) : undefined
          }
        />
      }
    />
  );
};

export default AgentsPage;

const NO_MESSAGES: ChatMessageResource[] = [];
