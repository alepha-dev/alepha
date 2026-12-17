import {
  type AiChatActivity,
  type AiChatComposerProps,
  type AiChatFile,
  AiChatFloat,
  type AiChatItem,
  AiChatPanel,
  type AiChatSuggestion,
  useAiChatFloatDrag,
} from "@alepha/ui/ai";
import type {
  ChatAssistantController,
  ChatMessageController,
} from "@lore/chat/api";
import { ChatAgentAvatar, useChatToolSummary } from "@lore/chat/web";
import type { SearchController } from "@lore/core/api";
import {
  assistantAskAtom,
  AssistantSuggestionRegistry,
  canInProject,
  type ChatInputReference,
  currentProjectAtom,
  DiscussionAttachments,
  type I18n,
  LoreLogoAnimated,
  sidePanelAtom,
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
import { useRouterState } from "alepha/react/router";
import { useEffect, useRef, useState } from "react";

import AssistantAgentPicker from "./AssistantAgentPicker.tsx";
import AssistantComposer from "./AssistantComposer.tsx";
import { assistantConfirmCard } from "./assistantConfirmCard.ts";
import AssistantHarnessEmpty from "./AssistantHarnessEmpty.tsx";
import AssistantHarnessInspector from "./AssistantHarnessInspector.tsx";
import AssistantHarnessRail from "./AssistantHarnessRail.tsx";
import AssistantHarnessShell from "./AssistantHarnessShell.tsx";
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
} from "./assistantOpenAtom.ts";
import AssistantReply from "./AssistantReply.tsx";
import AssistantWelcome from "./AssistantWelcome.tsx";
import { useAssistantAgents } from "./useAssistantAgents.ts";
import { useAssistantChat } from "./useAssistantChat.ts";
import { useAssistantInvalidates } from "./useAssistantInvalidates.ts";
import { useAssistantStatus } from "./useAssistantStatus.ts";
import { useAssistantToolLabel } from "./useAssistantToolLabel.ts";

/**
 * Lore's assistant (#Q3211, #Q4898), mounted once at the layout's root through
 * core's `ShellExtensionRegistry`, so the conversation outlives every page.
 *
 * Uses `@alepha/ui/ai`'s `AiChatFloat` and `AiChatPanel` presentation driven by
 * `useAssistantChat` over `@lore/chat`'s hidden personal rooms and Agent host
 * sessions (zero calls to `alepha/api/ai`).
 *
 * Closing fades the card out (#Q4568), gives focus to the header's chat button,
 * and never stops a turn: the host job runs on, `ChatLive` streams updates, and
 * `assistantActivityAtom` shows running/waiting/unread on the header button.
 */
const AssistantPanel = () => {
  const { tr } = useI18n<I18n, "en">();
  // Only for a reader who may chat (#Q4783) in a project with Chat on and a host engine (#Q4898).
  const { allowed: enabled } = useAssistantStatus();
  const [open, setOpen] = useStore(assistantOpenAtom);
  const [, setActivity] = useStore(assistantActivityAtom);
  const [project] = useStore(currentProjectAtom);
  const toolLabel = useAssistantToolLabel();
  const toolSummary = useChatToolSummary();
  const refresh = useAssistantInvalidates();
  const registry = useInject(AssistantSuggestionRegistry);
  const routerState = useRouterState();
  const [side] = useStore(sidePanelAtom);
  const { agents, selected: agent, select } = useAssistantAgents();

  const alepha = useAlepha();
  const [ask] = useStore(assistantAskAtom);
  const projectId = project?.id;
  const available = enabled && projectId !== undefined;

  const canReadMachine = !!project && canInProject(project, "machine:read");
  const chat = useAssistantChat({
    projectId: projectId ?? 0,
    projectSlug: project?.slug,
    canReadMachine,
    agentId: agent?.id,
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
  const [maximized, setMaximized] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(() => readInspectorOpen());
  const [focusedStepId, setFocusedStepId] = useState<string | undefined>();
  const [draftOverrides, setDraftOverrides] = useState<{
    modelOverride?: string | null;
    sourceOverride?: "none" | null;
  }>({});
  const [draftFill, setDraftFill] = useState<
    { id: number; text: string } | undefined
  >();
  const [closing, setClosing] = useState(false);
  const [panelKey, setPanelKey] = useState(0);

  const toggleInspector = () => {
    setInspectorOpen((current) => {
      const next = !current;
      writeInspectorOpen(next);
      return next;
    });
  };

  const assistantApi = useClient<ChatAssistantController>();
  const searchApi = useClient<SearchController>();
  const updateSessionAction = useAction<
    [
      body: {
        modelOverride?: string | null;
        sourceOverride?: "none" | null;
      },
    ],
    void
  >(
    {
      handler: async (_ctx, body) => {
        if (!projectId || !chat.conversationId) return;
        await assistantApi.updateAssistantSession({
          params: { projectId, roomId: chat.conversationId },
          body,
        });
      },
      invalidates: [
        ["assistant-session", projectId, chat.conversationId, agent?.id],
        ["assistant-conversations", projectId, agent?.id],
      ],
    },
    [assistantApi, projectId, chat.conversationId, agent?.id],
  );
  const restartAction = useAction(
    {
      handler: async () => {
        if (!projectId || !chat.conversationId) return;
        await assistantApi.restartAssistantSession({
          params: { projectId, roomId: chat.conversationId },
        });
      },
      invalidates: [
        ["assistant-session", projectId, chat.conversationId, agent?.id],
        ["assistant-conversations", projectId, agent?.id],
      ],
    },
    [assistantApi, projectId, chat.conversationId, agent?.id],
  );
  const sessionQuery = useQuery(
    {
      key: ["assistant-session", projectId, chat.conversationId, agent?.id],
      enabled: available && open && (projectId ?? 0) > 0,
      handler: () =>
        assistantApi.getAssistantSession({
          params: { projectId: projectId! },
          query: {
            ...(chat.conversationId ? { roomId: chat.conversationId } : {}),
            ...(!chat.conversationId && agent?.id ? { agentId: agent.id } : {}),
          },
        }),
    },
    [
      assistantApi,
      available,
      open,
      projectId,
      chat.conversationId,
      agent?.id,
      chat.answering,
    ],
  );

  // Track open -> close transitions so the floating card fades out in place.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      if (closing) setPanelKey((key) => key + 1);
      setClosing(false);
    } else {
      setClosing(!maximized);
      setMaximized(false);
    }
  }

  // Another agent or project starts a fresh panel inside the same card, keeping
  // drag position and fullscreen (#Q4844).
  const [shownAgentId, setShownAgentId] = useState(agent?.id);
  const [shownScopeId, setShownScopeId] = useState(projectId);
  if (shownAgentId !== agent?.id || shownScopeId !== projectId) {
    setShownAgentId(agent?.id);
    setShownScopeId(projectId);
    setDraftOverrides({});
    setPanelKey((key) => key + 1);
  }

  // Publish availability to `assistantAskAtom` (#Q4845).
  useEffect(() => {
    const current = alepha.store.get(assistantAskAtom);
    if (current.available !== available) {
      alepha.store.set(assistantAskAtom, { ...current, available });
    }
  }, [available, alepha]);

  // A page asks Lore something through `assistantAskAtom` (#Q4845): pin Lore
  // and open the panel first, then send once `agent` is unset so switching off
  // a remembered agent never races the scope reset.
  const request = ask.request;
  useEffect(() => {
    if (!request || !available) return;
    select(undefined);
    setOpen(true);
  }, [request?.id, available]);

  const sentRequest = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!request || !available || agent) return;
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
  }, [request?.id, available, agent?.id]);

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

  // One panel on the right at a time (#Q4515).
  useEffect(() => {
    if (open && side?.panel && side.panel !== "assistant") {
      setOpen(false);
    }
  }, [side?.panel]);

  // Track conversation activity for the header button while closed (#Q4563).
  const running = chat.answering && !chat.pending;
  const waiting = chat.pending?.kind === "confirm";
  const [unread, setUnread] = useState(false);
  const wasAnswering = useRef(chat.answering);
  useEffect(() => {
    if (open) {
      // oxlint-disable-next-line react/set-state-in-effect -- read on opening
      setUnread(false);
    } else if (wasAnswering.current && !chat.answering && !chat.error) {
      setUnread(true);
    }
    wasAnswering.current = chat.answering;
  }, [chat.answering, open, chat.error]);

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

  if (!available || !project) {
    return null;
  }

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

  const title = agent?.name ?? tr("assistant.title");
  const headerActions = (
    <>
      {agents.length > 0 && (
        <AssistantAgentPicker
          agents={agents}
          selected={agent}
          onSelect={select}
        />
      )}
      <AssistantHistory
        projectId={project.id}
        current={chat.conversationId}
        agentId={agent?.id}
        disabled={chat.loading}
        onOpen={(id) => void chat.open(id)}
      />
    </>
  );

  const icon = agent ? (
    <ChatAgentAvatar
      name={agent.name}
      avatarId={agent.avatarId}
      className="size-6 rounded-[6px]"
    />
  ) : (
    <span
      aria-hidden
      className="relative inline-block size-6 shrink-0"
      data-testid="assistant-portrait"
    >
      <LoreLogoAnimated
        portrait
        className="pointer-events-none absolute -inset-[40%] size-[180%]"
      />
    </span>
  );

  const emptyHero = agent ? (
    <AssistantWelcome
      testId="assistant-agent-welcome"
      portrait={
        <ChatAgentAvatar
          name={agent.name}
          avatarId={agent.avatarId}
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
          <LoreLogoAnimated mood="listening" className="size-36" />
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

  const handleSelectModel = (modelOverride: string | null) => {
    if (!chat.conversationId) {
      setDraftOverrides((current) => ({ ...current, modelOverride }));
      return;
    }
    void updateSessionAction.run({ modelOverride });
  };

  const handleSelectSource = (sourceOverride: "none" | null) => {
    if (!chat.conversationId) {
      setDraftOverrides((current) => ({ ...current, sourceOverride }));
      return;
    }
    void updateSessionAction.run({ sourceOverride });
  };

  const panelProps = {
    chat,
    history: false as const,
    title,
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
    confirmCard: assistantConfirmCard,
    renderContent: (content: string) => (
      <AssistantReply
        content={content}
        projectId={project.id}
        projectSlug={project.slug}
      />
    ),
    onClose: () => setOpen(false),
    onMaximize: () => setMaximized((current) => !current),
    // Lore's one chat input (#Q5088), with `/clear`, project skills, `#`
    // references, narrow-only session pills and queued follow-up (#Q5422).
    // Sent files as Lore Chat draws them: tiles, an image zooms (#Q5160).
    renderFiles: (files: AiChatFile[]) => (
      <DiscussionAttachments items={files} />
    ),
    renderComposer: (composer: AiChatComposerProps) => (
      <AssistantComposer
        {...composer}
        conversationId={chat.conversationId}
        agentId={agent?.id}
        session={sessionQuery.data}
        draftOverrides={draftOverrides}
        draftFill={draftFill}
        sessionUpdating={updateSessionAction.loading}
        onSelectModel={handleSelectModel}
        onSelectSource={handleSelectSource}
        onSearchReferences={searchReferences}
        onClear={() => {
          setDraftOverrides({});
          void chat.open();
        }}
        // Uploading needs `chat:write`, the panel `chat:read`: a rank that
        // only reads gets no `+` it would be refused.
        {...(canInProject(project, "chat:write")
          ? {
              onUpload: async (file: File) => {
                const result = await uploadFile.run(file);
                return result.ok ? result.value : undefined;
              },
            }
          : {})}
        onSendWithFiles={(message, files) => {
          const initialOverrides =
            !chat.conversationId &&
            (draftOverrides.modelOverride !== undefined ||
              draftOverrides.sourceOverride !== undefined)
              ? { ...draftOverrides }
              : undefined;
          if (initialOverrides) setDraftOverrides({});
          void chat.sendWithFiles(message, files, initialOverrides);
        }}
      />
    ),
  };

  const renderMessageActions = (item: AiChatItem) => {
    const jobId = chat.jobIdByMessageId[item.id];
    const jobUrl =
      canReadMachine && jobId ? `/${project.slug}/jobs/${jobId}` : undefined;
    return <AssistantMessageActions content={item.content} jobUrl={jobUrl} />;
  };

  if (open && maximized) {
    const firstUser = chat.messages.find((m) => m.authorId && m.body.trim());
    const conversationTitle = firstUser?.body
      .split("\n")
      .find((line) => line.trim())
      ?.trim()
      .slice(0, 80);

    const effectiveSource: "read" | "none" =
      sessionQuery.data?.defaultSource === "none"
        ? "none"
        : !chat.conversationId && draftOverrides.sourceOverride !== undefined
          ? draftOverrides.sourceOverride === "none"
            ? "none"
            : "read"
          : sessionQuery.data?.sourceOverride === "none"
            ? "none"
            : (sessionQuery.data?.source ?? "none");

    const effectiveSession =
      sessionQuery.data && !chat.conversationId
        ? {
            ...sessionQuery.data,
            ...(draftOverrides.modelOverride !== undefined
              ? {
                  modelOverride: draftOverrides.modelOverride,
                  model:
                    draftOverrides.modelOverride ??
                    sessionQuery.data.defaultModel ??
                    sessionQuery.data.model,
                }
              : {}),
            ...(draftOverrides.sourceOverride !== undefined
              ? {
                  sourceOverride: draftOverrides.sourceOverride,
                  source: effectiveSource,
                }
              : {}),
          }
        : sessionQuery.data;

    const expandedPortrait = agent ? (
      <ChatAgentAvatar
        name={agent.name}
        avatarId={agent.avatarId}
        className="size-14 rounded-xl text-lg"
      />
    ) : (
      <span className="flex" data-testid="assistant-listening">
        <LoreLogoAnimated mood="listening" className="size-24" />
      </span>
    );

    const expandedEmptyHero = (
      <AssistantHarnessEmpty
        portrait={expandedPortrait}
        name={title}
        session={effectiveSession}
        effectiveSource={effectiveSource}
        routeStarters={suggestions.map((s) => s.label)}
        onFillDraft={(text) =>
          setDraftFill((prev) => ({ id: (prev?.id ?? 0) + 1, text }))
        }
      />
    );
    return (
      <AssistantHarnessShell
        icon={icon}
        agentName={title}
        conversationTitle={conversationTitle}
        projectTitle={project.title}
        session={effectiveSession}
        railOpen={railOpen}
        inspectorOpen={inspectorOpen}
        onToggleRail={() => setRailOpen((v) => !v)}
        onToggleInspector={toggleInspector}
        onCollapse={() => setMaximized(false)}
        onClose={() => setOpen(false)}
        rail={
          <AssistantHarnessRail
            projectId={project.id}
            projectSlug={project.slug}
            agents={agents}
            selectedAgent={agent}
            currentConversationId={chat.conversationId}
            disabled={chat.loading}
            onSelectAgent={select}
            onNewSession={() => {
              setFocusedStepId(undefined);
              setDraftOverrides({});
              void chat.open();
            }}
            onOpenConversation={(id) => {
              setFocusedStepId(undefined);
              setDraftOverrides({});
              void chat.open(id);
            }}
            onNavigateChatRooms={() => setOpen(false)}
          />
        }
        center={
          <AiChatPanel
            key={panelKey}
            {...panelProps}
            emptyHero={expandedEmptyHero}
            suggestions={[]}
            maximized
            hideHeader
            focusedStepId={focusedStepId}
            renderMessageActions={renderMessageActions}
          />
        }
        inspector={
          <AssistantHarnessInspector
            projectSlug={project.slug}
            messages={chat.messages}
            session={effectiveSession}
            restarting={restartAction.loading}
            onFocusStep={(stepId) => {
              setFocusedStepId(undefined);
              window.requestAnimationFrame(() => setFocusedStepId(stepId));
            }}
            onRestartWarmSession={() => void restartAction.run()}
          />
        }
      />
    );
  }

  if (!open && !closing) {
    return null;
  }

  return (
    <AiChatFloat
      title={title}
      style={drag.style}
      closing={closing}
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
        headerProps={drag.headerProps}
      />
    </AiChatFloat>
  );
};

export default AssistantPanel;
