import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  TimeAgo,
  useOptimisticWrite,
  useSidebar,
} from "@alepha/ui";
import type { ChatAssistantController } from "@lore/chat/api";
import { BotCreateDialog, botPageId, ChatFeedHub } from "@lore/chat/web";
import {
  canInProject,
  currentProjectAtom,
  MemberFeedHub,
  useJobLive,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { Ellipsis, Pencil, Pin, PinOff } from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import AgentsGroupHeader from "./AgentsGroupHeader.tsx";
import AgentsNewButton from "./AgentsNewButton.tsx";
import AgentsSessionBot from "./AgentsSessionBot.tsx";
import AgentsSessionFilters from "./AgentsSessionFilters.tsx";
import AgentsSidebarSkeleton from "./AgentsSidebarSkeleton.tsx";
import { useAssistantRuntime } from "./assistantRuntime.ts";
import {
  type AgentSessionGroup,
  type AgentSessionListItem,
  defaultSessionGroupOpen,
  groupAgentSessions,
  readSessionGroupOpenState,
  writeSessionGroupOpenState,
} from "./groupAgentSessions.ts";
import { jobSessionState } from "./jobSessionState.ts";
import { DEFAULT_RUNNER_AGENT, isJobAgentId } from "./useAssistantAgents.ts";

interface AssistantConversationsPage {
  items: AgentSessionListItem[];
  hasMore?: boolean;
  nextCursor?: string;
}

/**
 * The sidebar body registered by Agents mode (#Q5579, #Q5590, #Q5958): New
 * and the bot it is with, the list's filters, and every bot's sessions grouped
 * into collapsible Pinned, Today, Yesterday, five local calendar days, and
 * Older (paging past the first 50 on expand). Selected sessions inherit the Project nav's active surface and
 * 1 px inset border by construction (`SidebarMenuButton isActive`).
 */
const AgentsSidebar = () => {
  const { tr, lang } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const runtime = useAssistantRuntime();
  const api = useClient<ChatAssistantController>();
  const queries = useQueryClient();
  const dateTime = useInject(DateTimeProvider);
  const optimistic = useOptimisticWrite();
  const { setOpenMobile } = useSidebar();
  // Cross-module route names (`projectAgentNew`, `projectAgentConversation`)
  // live on `AssistantRouter`.
  const router = useRouter<any>();

  const projectId = runtime?.project.id ?? project?.id ?? 0;
  const projectSlug = runtime?.project.slug ?? project?.slug ?? "";
  const newAgent = runtime?.newAgent;
  const agents = runtime?.agents ?? [];
  const chatAllowed = runtime?.chatAllowed ?? true;
  const jobsAllowed = runtime?.jobsAllowed ?? false;
  const jobAgents = !jobsAllowed
    ? []
    : runtime?.jobAgents?.length
      ? runtime.jobAgents
      : [DEFAULT_RUNNER_AGENT];
  const canCreateBot = canInProject(project, "bot:manage");
  // One bot, and none to create: nothing to pick, and nothing to filter by.
  const hasMenu =
    canCreateBot ||
    (chatAllowed ? 1 + agents.length : 0) + jobAgents.length > 1;
  const isJobSession = (session: AgentSessionListItem): boolean =>
    !!session.hostJobId || isJobAgentId(jobAgents, session.agent);
  // A job's session is the project's: naming or pinning it takes the right.
  const canEdit = (session: AgentSessionListItem): boolean =>
    !isJobSession(session) || canInProject(project, "machine:update");
  const [creatingBot, setCreatingBot] = useState(false);
  const [filters, setFilters] = useState<{
    projectId: number;
    bot?: string;
    automated: boolean;
  }>({ projectId, automated: false });
  const scoped = filters.projectId === projectId ? filters : undefined;
  // A bot no longer listed leaves every bot's sessions.
  const filterBot =
    (scoped?.bot === "lore" && chatAllowed) ||
    [...agents, ...jobAgents].some((agent) => agent.id === scoped?.bot)
      ? scoped?.bot
      : undefined;
  // A lone job bot, with no filter drawn, has nothing to turn them on with.
  const automated =
    (!hasMenu && jobAgents.length > 0) || (scoped?.automated ?? false);
  const listQuery = useMemo(
    () => ({
      ...(!filterBot
        ? { all: true }
        : filterBot === "lore"
          ? {}
          : { agentId: filterBot }),
      automated,
    }),
    [filterBot, automated],
  );
  const currentConversationId = runtime?.chat.conversationId;
  const chatError = runtime?.chat.error;
  const [pendingOpen, setPendingOpen] = useState<{
    id: string;
    fromConversationId?: string;
    projectId: number;
    prevError?: string;
  }>();
  const pendingOpenId =
    pendingOpen &&
    pendingOpen.fromConversationId === currentConversationId &&
    pendingOpen.projectId === projectId &&
    (!chatError || chatError === pendingOpen.prevError)
      ? pendingOpen.id
      : undefined;
  const activeConversationId = pendingOpenId ?? currentConversationId;
  // On /agents/new with no session open, + New session is where the user is
  // (#Q5855): it is drawn active, and no session row is.
  const routerState = useRouterState();
  const newSessionActive =
    routerState.name === "projectAgentNew" && !activeConversationId;

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [editingOriginal, setEditingOriginal] = useState("");
  const [pendingTitles, setPendingTitles] = useState<{
    data: unknown;
    scopeKey: string;
    map: Record<string, string | null>;
  }>({
    data: undefined,
    scopeKey: "",
    map: {},
  });
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameSettledRef = useRef(false);

  useEffect(() => {
    if (!editingId) return;
    const focusAndSelect = () => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    };
    focusAndSelect();
    const frame = requestAnimationFrame(focusAndSelect);
    return () => cancelAnimationFrame(frame);
  }, [editingId]);

  const [openMap, setOpenMap] = useState<Record<string, boolean>>(() =>
    readSessionGroupOpenState(),
  );
  const [dragging, setDragging] = useState<{
    id: string;
    pinned: boolean;
    scopeKey: string;
  } | null>(null);
  const [dropZone, setDropZone] = useState<"pinned" | "unpinned" | null>(null);
  const dragRef = useRef<{
    id: string;
    pinned: boolean;
    scopeKey: string;
  } | null>(null);
  const dragFrameRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (dragFrameRef.current !== null) {
        cancelAnimationFrame(dragFrameRef.current);
      }
    },
    [],
  );
  const scopeKey = `${projectId}:${filterBot ?? "all"}:${automated}`;
  const [olderState, setOlderState] = useState<{
    scope: string;
    items: AgentSessionListItem[];
    cursor?: string;
    hasMore?: boolean;
    fetchedFirstOlder: boolean;
  }>({
    scope: scopeKey,
    items: [],
    fetchedFirstOlder: false,
  });

  const conversationsKey = useMemo(
    () => ["assistant-conversations", projectId, "sidebar", listQuery],
    [projectId, listQuery],
  );
  const activeOlder =
    olderState.scope === scopeKey
      ? olderState
      : {
          scope: scopeKey,
          items: [],
          cursor: undefined,
          hasMore: undefined,
          fetchedFirstOlder: false,
        };

  const conversations = useQuery(
    {
      key: conversationsKey,
      staleTime: [5, "seconds"],
      handler: () =>
        api.listAssistantConversations({
          params: { projectId },
          query: listQuery,
        }),
      enabled: projectId > 0,
    },
    [api, projectId, listQuery, currentConversationId],
  );

  // Retain the last settled page for the SAME `scopeKey` so background
  // invalidations (sending a message, updating session settings) never flash
  // "No conversation yet" over an existing list, while another filter or
  // project never leaks the previous scope's sessions (#Q5641).
  const lastPageRef = useRef<{
    scope: string;
    data: AssistantConversationsPage;
  } | null>(null);
  if (conversations.data !== undefined) {
    lastPageRef.current = { scope: scopeKey, data: conversations.data };
  }
  const activePage =
    conversations.data ??
    (lastPageRef.current?.scope === scopeKey
      ? lastPageRef.current.data
      : undefined);

  const jobsRun = Boolean(
    activePage?.items.some((it) => it.jobStatus === "running"),
  );
  // A running job's last output is not pushed (#Q6544).
  useAction(
    {
      runEvery: jobsRun ? [1, "minute"] : undefined,
      handler: async () => queries.invalidate(conversationsKey),
    },
    [queries, conversationsKey, jobsRun],
  );
  const jobLive = useJobLive(jobsRun);

  // A session a job started, continued or ended moves in or out of Pinned
  // (#Q6595), whoever started that job.
  const chatFeed = useInject(ChatFeedHub);
  const memberFeed = useInject(MemberFeedHub);
  useEffect(
    () =>
      chatFeed.onFrame((frame) => {
        if (frame.type !== "room.changed" || frame.projectId !== projectId) {
          return;
        }
        memberFeed.refresh(["assistant-conversations", projectId]);
      }),
    [chatFeed, memberFeed, projectId],
  );

  const [pinning, setPinning] = useState(false);
  const pinningRef = useRef(false);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  const loadOlderAction = useAction<[before: string], void>(
    {
      handler: async (_ctx, before) => {
        if (projectId <= 0) return;
        const page = await api.listAssistantConversations({
          params: { projectId },
          query: { ...listQuery, before },
        });
        setOlderState((prev) => {
          const base = prev.scope === scopeKey ? prev.items : [];
          const seen = new Set(base.map((it) => it.id));
          const merged = [
            ...base,
            ...page.items.filter((it) => !seen.has(it.id)),
          ];
          return {
            scope: scopeKey,
            items: merged,
            cursor: page.nextCursor,
            hasMore: Boolean(page.hasMore),
            fetchedFirstOlder: true,
          };
        });
      },
    },
    [api, projectId, listQuery, scopeKey],
  );

  const renameAction = useAction<[roomId: string, title: string | null], void>(
    {
      handler: async (_ctx, roomId, title) => {
        if (projectId <= 0) return;
        setPendingTitles((prev) => ({
          data: activePage,
          scopeKey,
          map: {
            ...(prev.data === activePage && prev.scopeKey === scopeKey
              ? prev.map
              : {}),
            [roomId]: title,
          },
        }));
        try {
          const result = await api.renameAssistantConversation({
            params: { projectId, roomId },
            body: { title },
          });
          setOlderState((prev) => {
            if (prev.scope !== scopeKey) return prev;
            if (
              !result.title &&
              prev.fetchedFirstOlder &&
              prev.items.some((it) => it.id === roomId)
            ) {
              return {
                scope: scopeKey,
                items: [],
                cursor: undefined,
                hasMore: undefined,
                fetchedFirstOlder: false,
              };
            }
            return {
              ...prev,
              items: prev.items.map((it) =>
                it.id === roomId
                  ? {
                      ...it,
                      title: result.title,
                    }
                  : it,
              ),
            };
          });
          queries.invalidate(["assistant-conversations", projectId]);
          queries.invalidate(["assistant-session", projectId, roomId]);
        } catch (error) {
          setPendingTitles((prev) => {
            if (!(roomId in prev.map)) return prev;
            const next = { ...prev.map };
            delete next[roomId];
            return { ...prev, map: next };
          });
          throw error;
        }
      },
    },
    [api, projectId, queries, scopeKey, activePage],
  );

  const startRename = (conversation: AgentSessionListItem) => {
    if (!canEdit(conversation) || renameAction.loading) return;
    const initial = conversation.title ?? "";
    renameSettledRef.current = false;
    setEditingId(conversation.id);
    setEditingValue(initial);
    setEditingOriginal(initial);
  };

  const cancelRename = () => {
    renameSettledRef.current = true;
    setEditingId(null);
  };

  const commitRename = (roomId: string) => {
    if (renameSettledRef.current) return;
    renameSettledRef.current = true;
    const trimmed = editingValue.trim();
    const original = editingOriginal.trim();
    setEditingId(null);
    if (trimmed === original) return;
    void renameAction.run(roomId, trimmed || null);
  };

  const handleRenameKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
    roomId: string,
  ) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitRename(roomId);
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelRename();
    }
  };

  const firstItems = activePage?.items ?? [];
  const activePendingTitles =
    pendingTitles.data === activePage && pendingTitles.scopeKey === scopeKey
      ? pendingTitles.map
      : undefined;
  const allItems = useMemo(() => {
    const merged =
      activeOlder.items.length === 0
        ? firstItems
        : [
            ...firstItems,
            ...activeOlder.items.filter(
              (it) => !firstItems.some((first) => first.id === it.id),
            ),
          ];
    if (!activePendingTitles || Object.keys(activePendingTitles).length === 0) {
      return merged;
    }
    return merged.map((it) => {
      const pending = activePendingTitles[it.id];
      return typeof pending === "string" && pending
        ? { ...it, title: pending }
        : it;
    });
  }, [firstItems, activeOlder.items, activePendingTitles]);

  const effectiveHasMore =
    activeOlder.hasMore !== undefined
      ? activeOlder.hasMore
      : Boolean(activePage?.hasMore);
  const nextCursor = activeOlder.fetchedFirstOlder
    ? activeOlder.cursor
    : activePage?.nextCursor;

  // Called straight from drop/click handlers (not inside `useAction`) so the
  // cache patches in the same frame and never flickers (#Q5641).
  const togglePin = (session: AgentSessionListItem, targetPinned: boolean) => {
    if (projectId <= 0 || pinningRef.current || !canEdit(session)) return;
    if (Boolean(session.pinned) === targetPinned) return;
    if (targetPinned && !isGroupOpen("pinned")) {
      const next = { ...openMap, pinned: true };
      setOpenMap(next);
      writeSessionGroupOpenState(next);
    }

    const targetKey = conversationsKey;
    const targetScope = scopeKey;
    const targetProjectId = projectId;
    const needsReconcileRefetch = !targetPinned && effectiveHasMore;
    // A list read already in flight answers with what the server held before
    // this pin, and would put the session back in its old group for good
    // (#Q5892). Invalidating drops that answer and has the read ask again;
    // writing the page in the same tick means nothing blanks and, with no
    // read in flight, nothing is fetched.
    const writePage = (page: AssistantConversationsPage | undefined) => {
      queries.invalidate(targetKey);
      if (!page) return;
      queries.setData(targetKey, page);
      if (lastPageRef.current?.scope === targetScope) {
        lastPageRef.current = { scope: targetScope, data: page };
      }
    };

    pinningRef.current = true;
    setPinning(true);

    void optimistic
      .run({
        apply: () => {
          const prevPage =
            queries.get<AssistantConversationsPage>(targetKey) ?? activePage;
          const prevOlder = olderState;
          const provisionalPinnedAt = targetPinned
            ? dateTime.nowISOString()
            : undefined;
          const patched: AgentSessionListItem = {
            ...session,
            pinned: targetPinned,
            pinnedAt: provisionalPinnedAt,
          };

          if (prevPage) {
            const existsInFirst = prevPage.items.some(
              (it) => it.id === session.id,
            );
            const nextItems = existsInFirst
              ? prevPage.items.map((it) =>
                  it.id === session.id ? patched : it,
                )
              : targetPinned
                ? [patched, ...prevPage.items]
                : prevPage.items;
            const nextPage: AssistantConversationsPage = {
              ...prevPage,
              items: nextItems,
            };
            writePage(nextPage);
          }

          setOlderState((prev) => {
            if (prev.scope !== targetScope) return prev;
            const inOlder = prev.items.some((it) => it.id === session.id);
            if (!inOlder) return prev;
            if (targetPinned) {
              // Moved from Older into Pinned (first page).
              return {
                ...prev,
                items: prev.items.filter((it) => it.id !== session.id),
              };
            }
            return {
              ...prev,
              items: prev.items.map((it) =>
                it.id === session.id ? patched : it,
              ),
            };
          });

          return () => {
            if (prevPage !== undefined) {
              writePage(prevPage);
            }
            setOlderState((curr) =>
              curr.scope === targetScope ? prevOlder : curr,
            );
          };
        },
        commit: async () => {
          const updated = await api.setAssistantConversationPinned({
            params: { projectId: targetProjectId, roomId: session.id },
            body: { pinned: targetPinned },
          });
          // Reconcile the server-assigned `pinnedAt` directly into the cache:
          // the list is not fetched again for it.
          const current = queries.get<AssistantConversationsPage>(targetKey);
          if (!current) return;
          const reconcile = (it: AgentSessionListItem) => ({
            ...it,
            pinned: updated.pinned,
            pinnedAt: updated.pinned ? updated.pinnedAt : undefined,
          });
          // A session pinned from the Older pages left them already: a list
          // read before the pin was written does not hold it.
          const listed = current.items.some((it) => it.id === session.id);
          writePage({
            ...current,
            items:
              updated.pinned && !listed
                ? [reconcile(session), ...current.items]
                : current.items.map((it) =>
                    it.id === session.id ? reconcile(it) : it,
                  ),
          });
        },
        onCommitted: () => {
          if (!needsReconcileRefetch || scopeKeyRef.current !== targetScope) {
            return;
          }
          void Promise.resolve(conversations.refetch()).then(() => {
            if (scopeKeyRef.current !== targetScope) return;
            const fresh = queries.get<AssistantConversationsPage>(targetKey);
            const inFirstPage =
              fresh?.items.some((it) => it.id === session.id) ?? false;
            if (inFirstPage) return;
            setOlderState((prev) => {
              if (prev.scope !== targetScope || !prev.fetchedFirstOlder) {
                return prev;
              }
              if (prev.items.some((it) => it.id === session.id)) return prev;
              return {
                ...prev,
                items: [
                  { ...session, pinned: false, pinnedAt: undefined },
                  ...prev.items,
                ],
              };
            });
          });
        },
      })
      .finally(() => {
        pinningRef.current = false;
        setPinning(false);
      });
  };

  const isGroupOpen = (key: string): boolean =>
    key in openMap ? Boolean(openMap[key]) : defaultSessionGroupOpen(key);

  const toggleGroup = (key: string) => {
    const nextOpen = !isGroupOpen(key);
    const next = { ...openMap, [key]: nextOpen };
    setOpenMap(next);
    writeSessionGroupOpenState(next);
    if (
      key === "older" &&
      nextOpen &&
      !activeOlder.fetchedFirstOlder &&
      nextCursor &&
      !loadOlderAction.loading
    ) {
      void loadOlderAction.run(nextCursor);
    }
  };

  // If Older is already open from sessionStorage and there are more items past
  // the initial 50, fetch the first older page once.
  const olderOpen = isGroupOpen("older");
  useEffect(() => {
    if (
      olderOpen &&
      !activeOlder.fetchedFirstOlder &&
      effectiveHasMore &&
      nextCursor &&
      !loadOlderAction.loading
    ) {
      void loadOlderAction.run(nextCursor);
    }
  }, [
    olderOpen,
    activeOlder.fetchedFirstOlder,
    effectiveHasMore,
    nextCursor,
    loadOlderAction,
  ]);

  const activeDragging = useMemo(() => {
    if (!dragging || dragging.scopeKey !== scopeKey) return null;
    return allItems.some((item) => item.id === dragging.id) ? dragging : null;
  }, [dragging, scopeKey, allItems]);
  const activeDropZone = activeDragging ? dropZone : null;

  const groups = useMemo(
    () =>
      groupAgentSessions(allItems, {
        locale: lang,
        now: dateTime.now().toDate(),
        hasMore: effectiveHasMore,
        includeEmptyPinned: Boolean(activeDragging && !activeDragging.pinned),
      }),
    [allItems, lang, effectiveHasMore, activeDragging, dateTime],
  );

  const pinnedGroup = groups.find((group) => group.kind === "pinned");
  // An empty Pinned group (shown while a row is dragged) is its drop target,
  // always open.
  const pinnedOpen = pinnedGroup
    ? pinnedGroup.items.length === 0 || isGroupOpen(pinnedGroup.key)
    : false;
  const unpinnedGroups = groups.filter((group) => group.kind !== "pinned");

  const clearDragState = () => {
    if (dragFrameRef.current !== null) {
      cancelAnimationFrame(dragFrameRef.current);
      dragFrameRef.current = null;
    }
    dragRef.current = null;
    setDragging(null);
    setDropZone(null);
  };

  const handleDragStart = (
    event: DragEvent<HTMLElement>,
    conversation: AgentSessionListItem,
  ) => {
    if (pinning) {
      event.preventDefault();
      return;
    }
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", conversation.id);
    }
    const next = {
      id: conversation.id,
      pinned: Boolean(conversation.pinned),
      scopeKey,
    };
    dragRef.current = next;
    if (dragFrameRef.current !== null) {
      cancelAnimationFrame(dragFrameRef.current);
    }
    // Defer the state update past `dragstart` so inserting an empty Pinned
    // drop target above the dragged row never shifts geometry while the
    // browser is capturing the drag image.
    dragFrameRef.current = requestAnimationFrame(() => {
      dragFrameRef.current = null;
      if (dragRef.current?.id === next.id) {
        setDragging(next);
      }
    });
  };

  const handleDragEnd = () => {
    clearDragState();
  };

  const liveDrag = () =>
    activeDragging ??
    (dragRef.current?.scopeKey === scopeKey ? dragRef.current : null);

  const resolveDraggedSession = (
    event: DragEvent<HTMLElement>,
  ): AgentSessionListItem | undefined => {
    const id =
      liveDrag()?.id || event.dataTransfer?.getData("text/plain") || "";
    if (!id) return undefined;
    return allItems.find((item) => item.id === id);
  };

  const handleZoneDragOver = (
    event: DragEvent<HTMLElement>,
    zone: "pinned" | "unpinned",
  ) => {
    if (pinning) return;
    const drag = liveDrag();
    const canDrop =
      zone === "pinned" ? Boolean(drag && !drag.pinned) : Boolean(drag?.pinned);
    if (!canDrop) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    if (activeDropZone !== zone) {
      setDropZone(zone);
    }
  };

  const handleZoneDragLeave = (
    event: DragEvent<HTMLElement>,
    zone: "pinned" | "unpinned",
  ) => {
    if (
      event.relatedTarget instanceof Node &&
      event.currentTarget.contains(event.relatedTarget)
    ) {
      return;
    }
    if (activeDropZone === zone) {
      setDropZone(null);
    }
  };

  const handleZoneDrop = (
    event: DragEvent<HTMLElement>,
    zone: "pinned" | "unpinned",
  ) => {
    event.preventDefault();
    const session = resolveDraggedSession(event);
    clearDragState();
    if (!session || pinning) return;
    const targetPinned = zone === "pinned";
    togglePin(session, targetPinned);
  };

  const labelForGroup = (group: AgentSessionGroup): string => {
    if (group.kind === "pinned") return tr("assistant.group.pinned");
    if (group.kind === "today") return tr("assistant.group.today");
    if (group.kind === "yesterday") return tr("assistant.group.yesterday");
    if (group.kind === "older") return tr("assistant.group.older");
    return group.label ?? group.key;
  };

  // The bot of a row: one the lists above hold, else what the row says.
  const botOf = (session: AgentSessionListItem) => {
    const bot = [...jobAgents, ...agents].find((it) => it.id === session.agent);
    if (bot) return bot;
    return session.agent === "lore"
      ? { name: tr("assistant.title"), builtin: "lore" }
      : { name: session.agent, builtin: session.agent };
  };

  const handleSelectAgent = (agentId: string | undefined) => {
    setOpenMobile(false);
    setPendingOpen(undefined);
    runtime?.selectAgent(agentId);
    runtime?.onNewSession();
    if (projectSlug) {
      void router.push("projectAgentNew", { params: { projectSlug } });
    }
  };

  // Never disabled, not even while the open session answers or runs (#Q5895):
  // it only leaves that session, whose turn or job goes on server-side, and a
  // message still being sent is not reopened by its late answer
  // (`useAssistantChat`'s `openSeqRef`).
  const handleNewSession = () => {
    setOpenMobile(false);
    setPendingOpen(undefined);
    runtime?.onNewSession();
    if (projectSlug) {
      void router.push("projectAgentNew", { params: { projectSlug } });
    }
  };

  const handleOpenConversation = (id: string, agentKey: string) => {
    setOpenMobile(false);
    if (id === activeConversationId) return;
    setPendingOpen({
      id,
      fromConversationId: currentConversationId,
      projectId,
      prevError: chatError,
    });
    runtime?.onOpenConversation(id, agentKey);
    if (projectSlug) {
      void router.push("projectAgentConversation", {
        params: { projectSlug, conversationId: id },
      });
    }
  };

  const renderSessionRow = (conversation: AgentSessionListItem) => {
    const selected = conversation.id === activeConversationId;
    const editable = canEdit(conversation);
    const isEditing = editingId === conversation.id;
    // A job says its state on its bot (#Q6118), a chat with the dot.
    const jobState = isJobSession(conversation)
      ? jobSessionState(conversation)
      : undefined;
    const live =
      jobState === "running"
        ? jobLive.of({
            status: "running",
            roomId: conversation.id,
            jobId: conversation.hostJobId ?? undefined,
            lastEventAt: conversation.lastEventAt,
            idleSeconds: conversation.idleSeconds,
          })
        : undefined;
    const liveText = live && jobLive.text(live);
    const job = live?.silent ? "silent" : jobState;
    const hasDot =
      !job &&
      (conversation.status === "running" ||
        conversation.status === "paused" ||
        conversation.warm);
    return (
      <SidebarMenuItem
        key={conversation.id}
        draggable={editable && !pinning && !isEditing}
        onDragStart={(event) => {
          if (isEditing) {
            event.preventDefault();
            return;
          }
          handleDragStart(event, conversation);
        }}
        onDragEnd={handleDragEnd}
        className={cn(
          "group/session relative rounded-md",
          activeDragging?.id === conversation.id && "opacity-50",
        )}
      >
        {isEditing ? (
          <div className="flex h-8 w-full items-center px-1">
            <input
              ref={renameInputRef}
              type="text"
              maxLength={120}
              aria-label={tr("assistant.session.renameLabel")}
              data-testid="assistant-rail-rename-input"
              value={editingValue}
              onChange={(event) => setEditingValue(event.target.value)}
              onKeyDown={(event) => handleRenameKeyDown(event, conversation.id)}
              onBlur={() => commitRename(conversation.id)}
              className="bg-background border-input focus-visible:ring-ring/50 h-7 w-full min-w-0 rounded-md border px-2 text-sm outline-none focus-visible:ring-2"
            />
          </div>
        ) : (
          <>
            <SidebarMenuButton
              type="button"
              isActive={selected}
              aria-current={selected ? "page" : undefined}
              data-testid="assistant-rail-conversation"
              data-conversation-id={conversation.id}
              data-status={conversation.status}
              data-warm={conversation.warm ? "true" : "false"}
              data-pinned={conversation.pinned ? "true" : "false"}
              onClick={() =>
                handleOpenConversation(conversation.id, conversation.agent)
              }
              // Middle click pins or unpins the row (#Q5760), never opens it.
              // Its mouse down is cancelled so the browser starts no
              // autoscroll; a pin already in flight ignores it.
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                if (pinning || isEditing) return;
                togglePin(conversation, !conversation.pinned);
              }}
              onDoubleClick={
                editable
                  ? (event) => {
                      event.preventDefault();
                      startRename(conversation);
                    }
                  : undefined
              }
              className={cn(
                "h-8 w-full gap-2 px-2 text-left",
                // Room for the trailing slot (the age or the `...` menu,
                // #Q5759) and, when shown, the status dot.
                hasDot ? "pe-16" : "pe-12",
                !selected && "hover:bg-hover-weak",
              )}
              // What runs is as long as its name (#Q6574), in 11px mono: the
              // title ends where it begins, up to its own cap.
              style={
                liveText
                  ? {
                      paddingInlineEnd: `${Math.min(liveText.length, 20) * 6.7 + 16}px`,
                    }
                  : undefined
              }
            >
              <AgentsSessionBot {...botOf(conversation)} job={job} />
              <span className="min-w-0 flex-1 truncate text-sm">
                {conversation.title ||
                  tr("ai.chat.untitled", {
                    default: "Untitled conversation",
                  })}
              </span>
            </SidebarMenuButton>

            {/* Row `...` menu before the status dot (#Q5590). At rest an
                unselected row shows its age there instead (#Q5759): the two
                share one grid cell, so hovering, focusing the row or opening
                the menu swaps them without moving anything. Below `md`, with
                no hover to reveal it, the menu stays and the age is not shown. */}
            <div className="pointer-events-none absolute inset-y-0 end-2 flex items-center gap-1.5">
              <span className="grid items-center justify-items-end">
                {live && (
                  <span
                    data-testid="assistant-rail-live"
                    data-tone={live.tone}
                    className={cn(
                      "col-start-1 row-start-1 max-w-[20ch] truncate font-mono text-[11px] tabular-nums",
                      live.tone === "warn"
                        ? "text-warning-text"
                        : live.tone === "bad"
                          ? "text-danger-text"
                          : "text-primary-text",
                      editable &&
                        "group-focus-within/session:opacity-0 group-hover/session:opacity-0 group-has-[[data-popup-open]]/session:opacity-0 max-md:hidden",
                    )}
                  >
                    {liveText}
                  </span>
                )}
                {!selected && !live && (
                  <span
                    data-testid="assistant-rail-age"
                    className={cn(
                      "text-muted-foreground col-start-1 row-start-1 text-xs whitespace-nowrap tabular-nums",
                      editable &&
                        "group-focus-within/session:opacity-0 group-hover/session:opacity-0 group-has-[[data-popup-open]]/session:opacity-0 max-md:hidden",
                    )}
                  >
                    <TimeAgo value={conversation.updatedAt} compact live />
                  </span>
                )}
                {editable && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="minimal"
                          size="icon-xs"
                          aria-label={tr("assistant.session.actions")}
                          data-testid="assistant-rail-actions"
                          className={cn(
                            "pointer-events-auto col-start-1 row-start-1",
                            (!selected || live) &&
                              "group-focus-within/session:opacity-100 group-hover/session:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 md:opacity-0",
                          )}
                        />
                      }
                    >
                      <Ellipsis className="size-3.5" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      finalFocus={() => renameInputRef.current ?? true}
                    >
                      <DropdownMenuItem
                        disabled={renameAction.loading}
                        data-testid="assistant-rail-rename-action"
                        onClick={() => startRename(conversation)}
                      >
                        <Pencil className="size-3.5" />
                        <span>{tr("assistant.session.rename")}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={pinning}
                        data-testid="assistant-rail-pin-action"
                        onClick={() =>
                          togglePin(conversation, !conversation.pinned)
                        }
                      >
                        {conversation.pinned ? (
                          <>
                            <PinOff className="size-3.5" />
                            <span>{tr("assistant.session.unpin")}</span>
                          </>
                        ) : (
                          <>
                            <Pin className="size-3.5" />
                            <span>{tr("assistant.session.pin")}</span>
                          </>
                        )}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </span>

              {hasDot && (
                <span
                  aria-label={
                    conversation.status === "running"
                      ? "Running"
                      : conversation.status === "paused"
                        ? "Waiting for confirmation"
                        : "Warm session"
                  }
                  data-testid="assistant-rail-dot"
                  className={cn(
                    "inline-block size-2 shrink-0 rounded-full",
                    conversation.status === "running"
                      ? "bg-primary animate-pulse"
                      : conversation.status === "paused"
                        ? "bg-warning-text"
                        : "bg-success-text",
                  )}
                />
              )}
            </div>
          </>
        )}
      </SidebarMenuItem>
    );
  };

  return (
    <div
      data-testid="assistant-harness-rail"
      className="flex min-h-0 flex-1 flex-col group-data-[collapsible=icon]:hidden"
    >
      <div className="flex flex-col gap-1.5 px-2 pt-2 pb-1.5">
        <AgentsNewButton
          agents={chatAllowed ? agents : []}
          jobAgents={jobAgents}
          showLore={chatAllowed}
          selected={newAgent}
          active={newSessionActive}
          hasMenu={hasMenu}
          canCreateBot={canCreateBot}
          onNew={handleNewSession}
          onSelect={handleSelectAgent}
          onNewBot={() => setCreatingBot(true)}
        />
        {hasMenu && (
          <AgentsSessionFilters
            agents={chatAllowed ? agents : []}
            jobAgents={jobAgents}
            showLore={chatAllowed}
            bot={filterBot}
            // One bot's list is every run of it, or the Lander's would be
            // nearly empty.
            onBot={(bot) =>
              setFilters({ projectId, bot, automated: bot !== undefined })
            }
            automated={automated}
            onAutomated={(next) =>
              setFilters({ projectId, bot: filterBot, automated: next })
            }
          />
        )}
      </div>

      {/* Blank space, not a line, above the groups (#Q5794). */}
      <div
        aria-hidden="true"
        data-testid="agents-sidebar-spacer"
        className="h-2 shrink-0"
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1">
        {groups.length === 0 ? (
          activePage !== undefined || !conversations.loading ? (
            <p className="text-muted-foreground px-4 py-2.5 text-xs">
              {tr("ai.chat.noHistory", { default: "No conversation yet" })}
            </p>
          ) : (
            <AgentsSidebarSkeleton />
          )
        ) : (
          <>
            {pinnedGroup && (
              <div
                key={pinnedGroup.key}
                data-testid="agents-group-pinned"
                data-drop-active={
                  activeDropZone === "pinned" ? "true" : "false"
                }
                onDragOver={(event) => handleZoneDragOver(event, "pinned")}
                onDragLeave={(event) => handleZoneDragLeave(event, "pinned")}
                onDrop={(event) => handleZoneDrop(event, "pinned")}
                data-open={pinnedOpen ? "true" : "false"}
                className={cn(
                  "relative flex w-full min-w-0 flex-col px-2 py-0.5 transition-colors",
                  // An open group leaves room before the next header.
                  pinnedOpen && "pb-3",
                  activeDropZone === "pinned" &&
                    pinnedGroup.items.length > 0 &&
                    "bg-hover-weak ring-primary/40 rounded-md ring-1 ring-inset",
                )}
              >
                <AgentsGroupHeader
                  groupKey="pinned"
                  label={labelForGroup(pinnedGroup)}
                  open={pinnedOpen}
                  onToggle={() => toggleGroup(pinnedGroup.key)}
                  {...(pinnedGroup.items.length > 0 && pinnedGroup.dot
                    ? { dot: pinnedGroup.dot }
                    : {})}
                />

                {pinnedOpen && (
                  <SidebarGroupContent>
                    {pinnedGroup.items.length === 0 ? (
                      <div
                        data-testid="agents-pinned-drop-target"
                        data-drop-active={
                          activeDropZone === "pinned" ? "true" : "false"
                        }
                        className={cn(
                          "flex h-8 items-center gap-2 rounded-md border border-dashed px-2 text-xs transition-colors",
                          activeDropZone === "pinned"
                            ? "border-primary/60 bg-hover text-foreground"
                            : "border-border/70 text-muted-foreground",
                        )}
                      >
                        <Pin className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">
                          {tr("assistant.group.dropToPin")}
                        </span>
                      </div>
                    ) : (
                      <SidebarMenu>
                        {pinnedGroup.items.map(renderSessionRow)}
                      </SidebarMenu>
                    )}
                  </SidebarGroupContent>
                )}
              </div>
            )}

            <div
              data-testid="agents-unpinned-zone"
              data-drop-active={
                activeDropZone === "unpinned" ? "true" : "false"
              }
              onDragOver={(event) => handleZoneDragOver(event, "unpinned")}
              onDragLeave={(event) => handleZoneDragLeave(event, "unpinned")}
              onDrop={(event) => handleZoneDrop(event, "unpinned")}
              className={cn(
                "flex min-h-12 flex-1 flex-col transition-colors",
                activeDropZone === "unpinned" &&
                  "bg-hover-weak ring-primary/40 mx-1 rounded-md ring-1 ring-inset",
              )}
            >
              {unpinnedGroups.map((group) => {
                const open = isGroupOpen(group.key);
                const label = labelForGroup(group);
                return (
                  <div
                    key={group.key}
                    data-testid={`agents-group-${group.key}`}
                    data-open={open ? "true" : "false"}
                    className={cn(
                      "relative flex w-full min-w-0 flex-col px-2 py-0.5",
                      open && "pb-3",
                    )}
                  >
                    <AgentsGroupHeader
                      groupKey={group.key}
                      label={label}
                      open={open}
                      onToggle={() => toggleGroup(group.key)}
                      {...(group.dot ? { dot: group.dot } : {})}
                    />

                    {open && (
                      <SidebarGroupContent>
                        <SidebarMenu>
                          {group.items.map(renderSessionRow)}
                        </SidebarMenu>

                        {group.kind === "older" &&
                          effectiveHasMore &&
                          nextCursor && (
                            <div className="px-2 pt-1">
                              <Button
                                type="button"
                                variant="minimal"
                                size="xs"
                                loading={loadOlderAction.loading}
                                data-testid="agents-older-load-more"
                                onClick={() =>
                                  void loadOlderAction.run(nextCursor)
                                }
                                className="text-muted-foreground w-full justify-start text-xs"
                              >
                                {tr("assistant.session.loadMore")}
                              </Button>
                            </div>
                          )}
                      </SidebarGroupContent>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
      {creatingBot && (
        <BotCreateDialog
          projectId={projectId}
          onClose={() => setCreatingBot(false)}
          onCreated={(bot) => {
            setCreatingBot(false);
            setOpenMobile(false);
            queries.invalidate(["bots", projectId]);
            void router.push("projectSettingsBot", {
              params: { projectSlug, botId: botPageId(bot) },
            });
          }}
        />
      )}
    </div>
  );
};

export default AgentsSidebar;
