import {
  type AiChatActivity,
  type AiChatComposerProps,
  type AiChatFile,
  AiChatFloat,
  type AiChatItem,
  AiChatPanel,
  type AiChatSuggestion,
  type AiChatToolStep,
  useAiChatFloatDrag,
} from "@alepha/ui/ai";
import type {
  ChatAssistantController,
  ChatMessageController,
} from "@lore/chat/api";
import { useChatToolSummary } from "@lore/chat/web";
import type { SearchController } from "@lore/core/api";
import { HOST_JOB_CHANGED } from "@lore/core/schemas";
import {
  assistantAskAtom,
  AssistantSuggestionRegistry,
  BotAvatar,
  canInProject,
  type ChatInputReference,
  currentProjectAtom,
  DiscussionAttachments,
  InlineTypedReferences,
  LoreLens,
  MemberFeedHub,
  useMemberFeed,
} from "@lore/core/web";
import {
  useAction,
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import AgentsBotSwitch from "./AgentsBotSwitch.tsx";
import AssistantComposer from "./AssistantComposer.tsx";
import { assistantConfirmCard } from "./assistantConfirmCard.ts";
import AssistantHarnessEmpty from "./AssistantHarnessEmpty.tsx";
import AssistantHeaderButton from "./AssistantHeaderButton.tsx";
import AssistantHistory from "./AssistantHistory.tsx";
import {
  readInspectorOpen,
  writeInspectorOpen,
} from "./assistantInspectorChoice.ts";
import AssistantMessageActions from "./AssistantMessageActions.tsx";
import {
  assistantActivityAtom,
  assistantOpenAtom,
  assistantStatusAtom,
  isAgentsRoute,
} from "./assistantOpenAtom.ts";
import AssistantQuotable from "./AssistantQuotable.tsx";
import AssistantReply from "./AssistantReply.tsx";
import { publishAssistantRuntime } from "./assistantRuntime.ts";
import AssistantStarters from "./AssistantStarters.tsx";
import { AssistantToolSteps } from "./AssistantToolSteps.ts";
import AssistantWelcome from "./AssistantWelcome.tsx";
import { AssistantCards } from "./cards/AssistantCards.ts";
import AssistantCardStep from "./cards/AssistantCardStep.tsx";
import { JobLoreItems } from "./cards/JobLoreItems.ts";
import LoreWritingStatus from "./cards/lore/LoreWritingStatus.tsx";
import {
  isJobAgentId,
  RUNNER_AGENT_ID,
  useAssistantAgents,
} from "./useAssistantAgents.ts";
import { useAssistantChat } from "./useAssistantChat.ts";
import { useAssistantInvalidates } from "./useAssistantInvalidates.ts";
import { ENGINE_POLL, useAssistantStatus } from "./useAssistantStatus.ts";
import { useAssistantToolLabel } from "./useAssistantToolLabel.ts";
import { useJobChildCards } from "./useJobChildCards.tsx";

/**
 * Lore's assistant (#Q3211, #Q4898, #Q5579), mounted once at the layout's root
 * through core's `ShellExtensionRegistry`, so the conversation outlives every
 * page and is shared live between the floating card (`AiChatFloat`) and Agents
 * mode (`AgentsPage` + `AgentsSidebar`).
 *
 * Closing fades the card out (#Q4568), gives focus to the header's chat button,
 * and never stops a turn: the host job runs on, `ChatLive` streams updates, and
 * `assistantActivityAtom` shows running/waiting/unread on the Agents mode's
 * dot in the project rail.
 */
const AssistantPanel = () => {
  const { tr } = useI18n();
  const routerState = useRouterState();
  const onAgentsRoute = isAgentsRoute(routerState.name);
  const status = useAssistantStatus({ follow: onAgentsRoute });
  const jobsAllowed = status.jobsAllowed;
  // With no engine, a member who may chat still sees Lore on the Bots page,
  // which says why it cannot answer (#Q6607). With Prompts off too, that page
  // does not exist (`AssistantRouter.gate`).
  const chatAllowed =
    status.allowed || (jobsAllowed && status.unavailable !== undefined);
  const enabled = chatAllowed || jobsAllowed;
  const [open, setOpen] = useStore(assistantOpenAtom);
  const [, setActivity] = useStore(assistantActivityAtom);
  const [, setStatusAtom] = useStore(assistantStatusAtom);
  const [project] = useStore(currentProjectAtom);
  const toolLabel = useAssistantToolLabel();
  const toolSummary = useChatToolSummary();
  const refresh = useAssistantInvalidates();
  const registry = useInject(AssistantSuggestionRegistry);
  // Cross-module route names (`projectAgentNew`, `projectAgentConversation`).
  const router = useRouter<any>();
  const {
    agents,
    jobAgents,
    selected: agent,
    effectiveAgentId,
    picked: newAgent,
    select,
    follow,
    unfollow,
  } = useAssistantAgents({ chatAllowed, jobsAllowed });
  const isJobAgent = isJobAgentId(jobAgents, effectiveAgentId);

  const alepha = useAlepha();
  const [ask] = useStore(assistantAskAtom);
  const projectId = project?.id;
  const available = enabled && projectId !== undefined;
  const floatAvailable = status.allowed && projectId !== undefined;

  // Publish assistant availability for `ProjectShellRegistry` (no hooks in
  // the registry, #Q5579, #E236). Nothing while the status loads (#Q6836):
  // "not allowed" took the Bots tab away until the answer came. What the
  // atom holds then is this project's last answer, or another project's,
  // which its readers tell by `projectId`.
  useEffect(() => {
    if (!projectId) {
      setStatusAtom(undefined);
      return;
    }
    if (!status.known) return;
    setStatusAtom({
      projectId,
      enabled: status.enabled,
      allowed: status.allowed,
      jobsEnabled: status.jobsEnabled,
      jobsAllowed: status.jobsAllowed,
    });
  }, [
    projectId,
    status.known,
    status.enabled,
    status.allowed,
    status.jobsEnabled,
    status.jobsAllowed,
    setStatusAtom,
  ]);

  const chat = useAssistantChat({
    projectId: projectId ?? 0,
    agentId: effectiveAgentId,
    invalidates: refresh.invalidates,
    onToolsRan: refresh.onToolsRan,
  });

  // A file for the next message (#Q5160), uploaded as Lore Chat's are: the
  // agent opens it with `chat_attachment_get`. A failure toasts through
  // the action and answers `undefined`.
  const messagesApi = useClient<ChatMessageController>();
  const uploadFile = useAction<[file: File], AiChatFile>(
    {
      handler: async (_context, file) => {
        const uploaded = await messagesApi.uploadChatAttachment({
          params: { projectId: projectId ?? 0 },
          body: { file },
        });
        return {
          id: uploaded.id,
          name: uploaded.name,
          mimeType: uploaded.mimeType,
          size: uploaded.size,
          url: uploaded.url,
        };
      },
    },
    [messagesApi, projectId],
  );

  const drag = useAiChatFloatDrag();
  const [inspectorOpen, setInspectorOpenState] = useState(() =>
    readInspectorOpen(),
  );
  const [focusedStepId, setFocusedStepId] = useState<string | undefined>();
  const [draftOverrides, setDraftOverrides] = useState<{
    modelOverride?: string | null;
    sourceOverride?: "none" | "write" | null;
    hostOverride?: string;
    /**
     * The agent `modelOverride` belongs to, when it is not the bot's own
     * (#Q6842): one signed in on the machine.
     */
    agentOverride?: string;
  }>({});
  // The machine picked for a session not started yet: what it can run is read
  // on that one (#Q6746).
  const draftHostId = chat.conversationId
    ? undefined
    : draftOverrides.hostOverride;
  const [draftFill, setDraftFill] = useState<
    { id: number; text: string } | undefined
  >();
  // A passage of a reply quoted into the composer (#Q5755), dropped when
  // another conversation opens.
  const [quote, setQuote] = useState<string | undefined>();
  const [closing, setClosing] = useState(false);
  const [panelKey, setPanelKey] = useState(0);
  // Counts the new sessions started: from a chat with no room yet to another,
  // the conversation's id says nothing.
  const [draftSeq, setDraftSeq] = useState(0);
  const syncingAgentRef = useRef(false);
  const lastOpenedConversationRef = useRef<string | undefined>(undefined);
  // The bot of the conversation being opened, when the list it was opened
  // from says it.
  const openedAgentRef = useRef<{ id: string; agentKey: string } | undefined>(
    undefined,
  );

  const setInspectorOpen = (next: boolean) => {
    writeInspectorOpen(next);
    setInspectorOpenState(next);
  };

  const toggleInspector = () => {
    setInspectorOpenState((current) => {
      const next = !current;
      writeInspectorOpen(next);
      return next;
    });
  };

  const assistantApi = useClient<ChatAssistantController>();
  const searchApi = useClient<SearchController>();
  const restartAction = useAction(
    {
      handler: async () => {
        if (!projectId || !chat.conversationId) return;
        await assistantApi.restartAssistantSession({
          params: { projectId, roomId: chat.conversationId },
        });
      },
      invalidates: [
        ["assistant-session", projectId, chat.conversationId],
        ["assistant-conversations", projectId],
      ],
    },
    [assistantApi, projectId, chat.conversationId],
  );
  const urlConversationId =
    routerState.name === "projectAgentConversation"
      ? (routerState.params.conversationId as string | undefined)
      : undefined;
  const waitingForUrlConversation =
    Boolean(urlConversationId) && chat.conversationId !== urlConversationId;
  const [held, setHeld] = useState(false);
  const sessionQuery = useQuery(
    {
      key: chat.conversationId
        ? ["assistant-session", projectId, chat.conversationId]
        : [
            "assistant-session",
            projectId,
            undefined,
            effectiveAgentId,
            draftHostId,
          ],
      enabled:
        available &&
        (open || onAgentsRoute) &&
        (projectId ?? 0) > 0 &&
        !waitingForUrlConversation,
      staleTime: [2, "seconds"],
      runEvery: held ? ENGINE_POLL : undefined,
      handler: () =>
        assistantApi.getAssistantSession({
          params: { projectId: projectId! },
          query: {
            ...(chat.conversationId ? { roomId: chat.conversationId } : {}),
            ...(!chat.conversationId && effectiveAgentId
              ? { agentId: effectiveAgentId }
              : {}),
            ...(draftHostId ? { hostId: draftHostId } : {}),
          },
        }),
    },
    [
      assistantApi,
      available,
      open,
      onAgentsRoute,
      projectId,
      chat.conversationId,
      effectiveAgentId,
      draftHostId,
    ],
  );
  // What is asked again is dropped first: the conversation keeps the session
  // it last read until the new one is there, and a new one with a machine
  // picked keeps what the bot's own answered.
  const readSession = useRef<{
    conversationId?: string;
    agentId?: string;
    data?: typeof sessionQuery.data;
  }>({});
  if (sessionQuery.data) {
    readSession.current = {
      conversationId: chat.conversationId,
      agentId: effectiveAgentId,
      data: sessionQuery.data,
    };
  }
  const session =
    sessionQuery.data ??
    ((chat.conversationId || draftHostId) &&
    readSession.current.conversationId === chat.conversationId &&
    (chat.conversationId || readSession.current.agentId === effectiveAgentId)
      ? readSession.current.data
      : undefined);
  // The session says it for its own bot. Until it is read, Lore's is known.
  // A machine lists an agent of its own only when that one can answer, the
  // bot's own agent missing there or not (#Q6842).
  const unavailable = session
    ? !chat.conversationId && draftOverrides.agentOverride
      ? undefined
      : session.unavailable
    : effectiveAgentId
      ? undefined
      : status.unavailable;
  const isHeld = Boolean(session?.unavailable);
  if (held !== isHeld) setHeld(isHeld);
  // A turn that starts or ends moves the session, a turn sent from another
  // tab included. Through `refresh`, as the chat and `job.changed` ask for
  // the same read at that moment (#Q5924).
  const memberFeed = useInject(MemberFeedHub);
  const wasAnsweringRef = useRef(chat.answering);
  useEffect(() => {
    if (wasAnsweringRef.current === chat.answering) return;
    wasAnsweringRef.current = chat.answering;
    if (!projectId || !chat.conversationId) return;
    memberFeed.refresh(["assistant-session", projectId, chat.conversationId]);
  }, [memberFeed, projectId, chat.answering, chat.conversationId]);

  // A bot's job ends minutes after its last answer: what a session that
  // writes did not push is known then (#Q6492).
  useMemberFeed<{ jobId?: string }>(HOST_JOB_CHANGED, (frame) => {
    if (!projectId || !chat.conversationId || session?.hostJob) return;
    if (!session?.jobId || frame.jobId !== session.jobId) return;
    memberFeed.refresh(["assistant-session", projectId, chat.conversationId]);
  });

  // Track open -> close transitions so the floating card fades out in place.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      if (closing) setPanelKey((key) => key + 1);
      setClosing(false);
    } else if (!onAgentsRoute) {
      setClosing(true);
    }
  }
  if (onAgentsRoute && closing) {
    setClosing(false);
  }

  // Navigating INTO Agents mode closes the float atom cleanly (#Q5579). Only
  // act on the false -> true transition so clicking "Float over project" from
  // Agents mode (which sets open=true before router.push resolves) is not
  // immediately undone on the next render.
  const wasOnAgentsRef = useRef(onAgentsRoute);
  useEffect(() => {
    const enteredAgents = !wasOnAgentsRef.current && onAgentsRoute;
    wasOnAgentsRef.current = onAgentsRoute;
    if (enteredAgents && open) {
      setOpen(false);
    }
  }, [onAgentsRoute, open, setOpen]);

  // Another agent or project starts a fresh panel inside the same card, keeping
  // drag position (#Q4844). Skipped when syncing the agent from a direct URL
  // reload so the loaded conversation stays mounted (#Q5579).
  const [shownAgentId, setShownAgentId] = useState(effectiveAgentId);
  const [shownScopeId, setShownScopeId] = useState(projectId);
  if (shownAgentId !== effectiveAgentId || shownScopeId !== projectId) {
    setShownAgentId(effectiveAgentId);
    setShownScopeId(projectId);
    if (syncingAgentRef.current) {
      syncingAgentRef.current = false;
    } else {
      setDraftOverrides({});
      setPanelKey((key) => key + 1);
    }
  }

  // Exclude job-mode bots from the floating `AiChatFloat` card (#E236 Review
  // Decision 5, #E240): opening the floating card while one was last
  // selected in Agents mode switches the float back to `Lore`. One whose
  // session was only opened gives way to the bot New is set to (#Q5958).
  useEffect(() => {
    if (!open || onAgentsRoute || !isJobAgent) return;
    if (isJobAgentId(jobAgents, newAgent?.id)) {
      select(undefined);
    } else {
      unfollow();
    }
  }, [open, onAgentsRoute, isJobAgent]);

  // Publish availability to `assistantAskAtom` (#Q4845).
  useEffect(() => {
    const current = alepha.store.get(assistantAskAtom);
    if (current.available !== floatAvailable) {
      alepha.store.set(assistantAskAtom, {
        ...current,
        available: floatAvailable,
      });
    }
  }, [floatAvailable, alepha]);

  // A page asks Lore something through `assistantAskAtom` (#Q4845): pin Lore
  // and open the panel first, then send once `agent` is unset so switching off
  // a remembered agent never races the scope reset.
  const request = ask.request;
  useEffect(() => {
    if (!request || !available) return;
    select(undefined);
    if (!onAgentsRoute) setOpen(true);
  }, [request?.id, available, onAgentsRoute]);

  const sentRequest = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!request || !available || effectiveAgentId) return;
    if (sentRequest.current === request.id) return;
    sentRequest.current = request.id;
    const current = alepha.store.get(assistantAskAtom);
    if (current.request?.id === request.id) {
      alepha.store.set(assistantAskAtom, {
        available: current.available,
        ...(current.busy !== undefined ? { busy: current.busy } : {}),
      });
    }
    void chat.start(request.message);
  }, [request?.id, available, effectiveAgentId]);

  // A passage a page quotes (#E257): the panel opens on Lore with it in the
  // composer, for the reader's own question. Nothing is sent.
  const asked = ask.quote;
  const [quotedId, setQuotedId] = useState<string | undefined>();
  if (asked && available && asked.id !== quotedId) {
    setQuotedId(asked.id);
    setQuote(asked.text);
  }
  useEffect(() => {
    if (!asked || !available) return;
    select(undefined);
    if (!onAgentsRoute) setOpen(true);
    const { quote: _taken, ...rest } = alepha.store.get(assistantAskAtom);
    alepha.store.set(assistantAskAtom, rest);
  }, [asked?.id, available]);

  // A conversation belongs to its project (#Q4884): switching projects closes
  // the panel (even across Home where projectId is temporarily undefined).
  const lastProject = useRef(projectId);
  useEffect(() => {
    if (projectId === undefined) return;
    const previous = lastProject.current;
    lastProject.current = projectId;
    if (previous !== undefined && previous !== projectId) {
      setOpen(false);
    }
  }, [projectId]);

  // Track conversation activity for the Agents mode's dot while closed
  // (#Q4563).
  const running = chat.answering && !chat.pending;
  const waiting = chat.pending?.kind === "confirm";
  const [unread, setUnread] = useState(false);
  const wasAnswering = useRef(chat.answering);
  const activityProject = useRef(projectId);
  const viewingConversation = open || onAgentsRoute;
  useEffect(() => {
    // Another project starts with nothing unread (#Q6179). `chat` still says
    // `answering` in this pass and drops it in the next, as it clears its
    // conversation: that is no answer that landed.
    if (activityProject.current !== projectId) {
      activityProject.current = projectId;
      wasAnswering.current = false;
      setUnread(false);
      return;
    }
    if (viewingConversation) {
      // oxlint-disable-next-line react/set-state-in-effect -- read on opening
      setUnread(false);
    } else if (wasAnswering.current && !chat.answering && !chat.error) {
      setUnread(true);
    }
    wasAnswering.current = chat.answering;
  }, [projectId, chat.answering, viewingConversation, chat.error]);

  const activity: AiChatActivity = !available
    ? "idle"
    : waiting
      ? "waiting"
      : running
        ? "running"
        : unread
          ? "unread"
          : "idle";

  useEffect(() => {
    setActivity(activity);
    const busy = activity === "running" || activity === "waiting";
    const current = alepha.store.get(assistantAskAtom);
    if ((current.busy ?? false) !== busy) {
      alepha.store.set(assistantAskAtom, { ...current, busy });
    }
  }, [activity, alepha, setActivity]);

  useEffect(() => () => setActivity("idle"), [setActivity]);

  const keys = registry.suggestionsFor(
    (routerState.layers ?? []).flatMap((layer) =>
      layer.route?.name ? [layer.route.name] : [],
    ),
  ) ?? [
    "assistant.suggest.open",
    "assistant.suggest.epic",
    "assistant.suggest.file",
  ];
  const suggestions: AiChatSuggestion[] = agent
    ? []
    : keys.map((key) => ({
        label: tr(key as Parameters<typeof tr>[0]),
      }));

  const jobAgent = isJobAgent
    ? (jobAgents.find((it) => it.id === effectiveAgentId) ?? agent)
    : undefined;
  const title = isJobAgent
    ? (jobAgent?.name ?? tr("assistant.job.title"))
    : (agent?.name ?? tr("assistant.title"));
  // The bot's picture and name are the button that picks another (#Q6845);
  // history stays with the panel's other actions, on the right. With no other
  // bot there is none, and the panel draws them as plain text.
  const titleControl =
    project && agents.length > 0 ? (
      <AgentsBotSwitch
        bot={
          jobAgent ??
          agent ?? {
            id: (isJobAgent && effectiveAgentId) || "lore",
            name: title,
            builtin: (isJobAgent && effectiveAgentId) || "lore",
          }
        }
        agents={agents}
        jobAgents={[]}
        showLore
        onSelect={select}
        className="max-w-none min-w-0 shrink"
        nameClassName="text-base font-medium"
      />
    ) : undefined;
  const headerActions = project ? (
    <AssistantHistory
      projectId={project.id}
      current={chat.conversationId}
      agentId={isJobAgent ? undefined : agent?.id}
      disabled={chat.loading}
      onOpen={(id) => void chat.open(id)}
    />
  ) : undefined;

  const icon = isJobAgent ? (
    <BotAvatar
      name={title}
      builtin={jobAgent?.builtin ?? effectiveAgentId ?? RUNNER_AGENT_ID}
      className="size-6 rounded-[6px]"
    />
  ) : agent ? (
    <BotAvatar
      name={agent.name}
      sprite={agent.sprite}
      className="size-6 rounded-[6px]"
    />
  ) : (
    <span
      aria-hidden
      className="inline-flex size-6 shrink-0 items-center justify-center"
      data-testid="assistant-portrait"
    >
      <BotAvatar name={title} builtin="lore" className="size-full" />
    </span>
  );

  const emptyHero = agent ? (
    <AssistantWelcome
      testId="assistant-agent-welcome"
      portrait={
        <BotAvatar
          name={agent.name}
          sprite={agent.sprite}
          className="size-16 rounded-xl text-xl"
        />
      }
      name={agent.name}
      message={tr("assistant.welcome", { args: [agent.name] })}
    />
  ) : (
    <AssistantWelcome
      testId="assistant-lore-welcome"
      portrait={
        <span className="flex" data-testid="assistant-listening">
          <BotAvatar
            name={tr("assistant.title")}
            builtin="lore"
            className="size-16"
          />
        </span>
      }
      name={tr("assistant.title")}
      message={tr("assistant.welcome", { args: [tr("assistant.title")] })}
    />
  );

  // Direct `useClient()` call (no `useQuery`): `ChatInput` owns the debounce
  // timer and cancellation lifecycle for its `#` reference combobox.
  const searchReferences = async (
    query: string,
  ): Promise<ChatInputReference[]> => {
    if (!project) return [];
    const trimmed = query.trim();
    if (!trimmed) return [];
    const q = /^[QFE]\d+$/i.test(trimmed) ? `#${trimmed}` : trimmed;
    const result = await searchApi.search({
      params: { projectId: project.id },
      query: { q, limit: 8 },
    });
    const out: ChatInputReference[] = [];
    for (const hit of result.hits) {
      if (hit.kind === "quest") {
        out.push({ ref: `Q${hit.shortId}`, kind: "quest", title: hit.title });
      } else if (hit.kind === "folio") {
        out.push({ ref: `F${hit.shortId}`, kind: "folio", title: hit.title });
      } else if (hit.kind === "epic") {
        out.push({ ref: `E${hit.shortId}`, kind: "epic", title: hit.title });
      }
    }
    return out;
  };

  // Both are sent with the first message, and fixed from then on (#Q6597).
  const handleSelectModel = (
    modelOverride: string | null,
    agentOverride?: string,
  ) =>
    setDraftOverrides((current) => ({
      ...current,
      modelOverride,
      agentOverride,
    }));
  const handleSelectSource = (sourceOverride: "none" | "write" | null) =>
    setDraftOverrides((current) => ({ ...current, sourceOverride }));
  // The model goes: another machine may not have it.
  // An empty pick is Auto (#E274): no machine sent.
  const handleSelectMachine = (hostOverride: string) =>
    setDraftOverrides((current) => ({
      ...current,
      hostOverride: hostOverride || undefined,
      modelOverride: undefined,
      agentOverride: undefined,
    }));

  const openInAgents = () => {
    if (!project) return;
    setClosing(false);
    setOpen(false);
    if (chat.conversationId) {
      void router.push("projectAgentConversation", {
        params: {
          projectSlug: project.slug,
          conversationId: chat.conversationId,
        },
      });
    } else {
      void router.push("projectAgentNew", {
        params: { projectSlug: project.slug },
      });
    }
  };

  const toolSteps = useMemo(
    () =>
      AssistantToolSteps.read({ messages: chat.messages, items: chat.items }),
    [chat.messages, chat.items],
  );
  // The quests and folios the bot writes (#Q6592), as on the Agents page.
  const { renderToolCard: renderLoreCard } = useJobChildCards({
    projectId: project?.id ?? 0,
    projectSlug: project?.slug ?? "",
    hostJobId: "",
    hostJobIds: [],
    running: false,
    toolSteps,
  });

  const loreWriting = JobLoreItems.writing(toolSteps);

  const panelProps = project
    ? {
        chat,
        history: false as const,
        title,
        titleControl,
        headerActions,
        icon,
        emptyCentered: true,
        emptyHero,
        placeholder: agent
          ? tr("assistant.placeholderAgent", { args: [agent.name] })
          : tr("assistant.placeholder"),
        suggestions,
        toolLabel,
        toolSummary,
        spinner: <LoreLens />,
        busyIndicator: loreWriting ? (
          <LoreWritingStatus tool={loreWriting} />
        ) : undefined,
        confirmCard: assistantConfirmCard,
        renderContent: (content: string) => (
          <AssistantQuotable onQuote={setQuote}>
            <AssistantReply
              content={content}
              projectId={project.id}
              projectSlug={project.slug}
            />
          </AssistantQuotable>
        ),
        renderUserContent: (content: string) => (
          <InlineTypedReferences
            text={content}
            projectId={project.id}
            projectSlug={project.slug}
          />
        ),
        // A card the bot showed, under its `card_show` step (#E249), else what
        // it wrote in Lore.
        renderToolCard: (step: AiChatToolStep) => {
          const payload = AssistantCards.payloadOf(step.card);
          return payload ? (
            <AssistantCardStep
              payload={payload}
              projectId={project.id}
              projectSlug={project.slug}
              botName={title}
            />
          ) : (
            renderLoreCard?.(step)
          );
        },
        onClose: () => setOpen(false),
        onMaximize: openInAgents,
        maximizeLabel: tr("assistant.openInAgents"),
        renderFiles: (files: AiChatFile[]) => (
          <DiscussionAttachments items={files} />
        ),
        renderComposer: (composer: AiChatComposerProps) => (
          <AssistantComposer
            {...composer}
            conversationId={chat.conversationId}
            agentId={effectiveAgentId}
            jobAgent={isJobAgent}
            session={session}
            unavailable={unavailable}
            draftOverrides={draftOverrides}
            draftFill={draftFill}
            draftSeq={draftSeq}
            quote={quote}
            onClearQuote={() => setQuote(undefined)}
            onSelectModel={handleSelectModel}
            onSelectSource={handleSelectSource}
            onSelectMachine={handleSelectMachine}
            canWrite={
              canInProject(project, "machine:read") &&
              canInProject(project, "quest:update")
            }
            onSearchReferences={searchReferences}
            onClear={() => {
              setDraftOverrides({});
              setDraftSeq((seq) => seq + 1);
              void chat.open();
            }}
            {...((
              isJobAgent
                ? Boolean(session?.hostJob?.canSteer)
                : // A bot's conversation takes files with `ai:chat`, Chat on
                  // or off (#Q5697).
                  chatAllowed
            )
              ? {
                  onUpload: async (file: File) => {
                    const result = await uploadFile.run(file);
                    return result.ok ? result.value : undefined;
                  },
                }
              : {})}
            onSendWithFiles={(message, files) => {
              lastOpenedConversationRef.current = undefined;
              const initialOverrides =
                !chat.conversationId &&
                (draftOverrides.modelOverride !== undefined ||
                  draftOverrides.sourceOverride !== undefined ||
                  draftOverrides.hostOverride !== undefined)
                  ? draftOverrides
                  : undefined;
              void chat
                .sendWithFiles(
                  message,
                  files,
                  // An agent is picked on a machine: a project with a single
                  // one has no machine pill to have said which (#Q6842).
                  initialOverrides?.agentOverride
                    ? {
                        ...initialOverrides,
                        hostOverride:
                          initialOverrides.hostOverride ?? session?.machineId,
                      }
                    : initialOverrides,
                )
                .then((sent) => {
                  // Not sent, there is still no session: what was picked for
                  // it holds, Read-write above all, which cannot be picked
                  // later. Sent, it goes, unless another new session was
                  // started and picked for meanwhile.
                  if (sent.ok && initialOverrides) {
                    setDraftOverrides((current) =>
                      current === initialOverrides ? {} : current,
                    );
                  }
                  // The person would not have it sent: their words are back.
                  if (!sent.ok && sent.reason === "cancelled") {
                    setDraftFill((prev) => ({
                      id: (prev?.id ?? 0) + 1,
                      text: message,
                    }));
                  }
                });
            }}
          />
        ),
      }
    : undefined;

  // One action row per message, under its last piece of text: a Job
  // session's answer is cut into pieces between its steps (`-text-<n>`
  // items, no message of their own), and Copy takes the whole message.
  const renderMessageActions = (item: AiChatItem) => {
    if (!project) return null;
    const message = chat.messages.find((m) => m.id === item.id);
    if (!message && /-text-\d+$/.test(item.id)) return null;
    return (
      <AssistantMessageActions
        content={message?.body.trim() || item.content}
        createdAt={item.createdAt}
        reportId={message?.agent && !message.deletedAt ? message.id : undefined}
      />
    );
  };

  const firstUser = chat.messages.find(
    (m) => (m.authorId || (!m.agent && !m.agentRun)) && m.body.trim(),
  );
  const jobTitle = session?.hostJob?.title;
  const customSessionTitle = session?.title?.trim() || undefined;
  const conversationTitle =
    customSessionTitle ??
    jobTitle ??
    firstUser?.body
      .split("\n")
      .find((line) => line.trim())
      ?.trim()
      .slice(0, 80);

  const effectiveSource: "write" | "read" | "none" =
    session?.defaultSource === "write"
      ? "write"
      : session?.defaultSource === "none"
        ? "none"
        : !chat.conversationId && draftOverrides.sourceOverride !== undefined
          ? (draftOverrides.sourceOverride ?? "read")
          : session?.sourceOverride === "none"
            ? "none"
            : (session?.source ?? "none");

  const effectiveSession =
    session && !chat.conversationId
      ? {
          ...session,
          ...(draftOverrides.agentOverride
            ? { runner: draftOverrides.agentOverride, accountName: undefined }
            : {}),
          ...(draftOverrides.modelOverride !== undefined
            ? {
                modelOverride: draftOverrides.modelOverride,
                model:
                  draftOverrides.modelOverride ??
                  session.defaultModel ??
                  session.model,
              }
            : {}),
          ...(draftOverrides.sourceOverride !== undefined
            ? {
                sourceOverride: draftOverrides.sourceOverride,
                source: effectiveSource,
              }
            : {}),
        }
      : session;

  const expandedEmptyHero = (
    <AssistantHarnessEmpty
      name={title}
      {...(agent ? { sprite: agent.sprite } : { builtin: "lore" })}
    />
  );
  const expandedEmptyFooter = unavailable ? undefined : (
    <AssistantStarters
      routeStarters={suggestions.map((s) => s.label)}
      readsCode={effectiveSource !== "none"}
      onFillDraft={(text) =>
        setDraftFill((prev) => ({ id: (prev?.id ?? 0) + 1, text }))
      }
    />
  );

  const syncAgentForConversation = (agentKey: string | undefined) => {
    const nextAgentId = !agentKey || agentKey === "lore" ? undefined : agentKey;
    if (nextAgentId === effectiveAgentId) return;
    syncingAgentRef.current = true;
    chat.adoptAgent(nextAgentId);
    follow(nextAgentId);
  };

  // A conversation opened from a list shows as soon as its messages are read,
  // before the route's loader says whose it is: until then it was taken for
  // one of the bot just left, a plain chat for a job's session (#Q6625).
  useLayoutEffect(() => {
    const opened = openedAgentRef.current;
    if (!opened || opened.id !== chat.conversationId) return;
    openedAgentRef.current = undefined;
    syncAgentForConversation(opened.agentKey);
  }, [chat.conversationId]);

  // Publish live runtime snapshot for `AgentsPage` and `AgentsSidebar` (#Q5579).
  useLayoutEffect(() => {
    if (!project || !panelProps) {
      publishAssistantRuntime(undefined);
      return;
    }
    publishAssistantRuntime({
      project: { id: project.id, slug: project.slug, title: project.title },
      available,
      chatAllowed,
      floatAvailable,
      jobsAllowed,
      agents,
      jobAgents,
      selectedAgent: agent,
      newAgent,
      selectAgent: select,
      releaseAgent: unfollow,
      syncAgentForConversation,
      chat,
      session: effectiveSession,
      effectiveSource,
      restarting: restartAction.loading,
      inspectorOpen,
      setInspectorOpen,
      toggleInspector,
      focusedStepId,
      focusStep: (stepId) => {
        setFocusedStepId(undefined);
        window.requestAnimationFrame(() => setFocusedStepId(stepId));
      },
      panelKey,
      title,
      conversationTitle,
      panelProps,
      expandedEmptyHero,
      expandedEmptyFooter,
      renderMessageActions,
      onQuote: setQuote,
      onRestartWarmSession: () => void restartAction.run(),
      onNewSession: () => {
        lastOpenedConversationRef.current = undefined;
        openedAgentRef.current = undefined;
        setQuote(undefined);
        setFocusedStepId(undefined);
        setDraftOverrides({});
        setDraftSeq((seq) => seq + 1);
        void chat.open();
        // A new session is with the bot New shows, not the session's left.
        unfollow();
      },
      onOpenConversation: (id, agentKey) => {
        lastOpenedConversationRef.current = id;
        openedAgentRef.current =
          agentKey && id !== chat.conversationId ? { id, agentKey } : undefined;
        setQuote(undefined);
        setFocusedStepId(undefined);
        setDraftOverrides({});
        void chat.open(id);
      },
      lastOpenedConversationId: lastOpenedConversationRef.current,
    });
  });

  useEffect(() => () => publishAssistantRuntime(undefined), []);

  if (!floatAvailable || !project || !panelProps || onAgentsRoute) {
    return null;
  }

  if (!open && !closing) {
    return null;
  }

  return (
    <AiChatFloat
      title={title}
      style={drag.style}
      closing={closing}
      className="md:end-[23px] md:bottom-[37px] md:h-[min(44rem,calc(100dvh-3.5rem))]"
      closeTarget={() =>
        document.querySelector(
          `[data-testid="${AssistantHeaderButton.TEST_ID}"]`,
        )
      }
      onClosed={() => setClosing(false)}
    >
      <AiChatPanel
        key={panelKey}
        {...panelProps}
        renderMessageActions={renderMessageActions}
        headerProps={drag.headerProps}
      />
    </AiChatFloat>
  );
};

export default AssistantPanel;
