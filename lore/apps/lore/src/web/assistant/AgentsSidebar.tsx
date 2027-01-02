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
  TimeAgo,
  useOptimisticWrite,
  useSidebar,
} from "@alepha/ui";
import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  useSortableList,
} from "@alepha/ui/sortable";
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
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import AgentsDropZone from "./AgentsDropZone.tsx";
import AgentsGroupHeader from "./AgentsGroupHeader.tsx";
import AgentsNewButton from "./AgentsNewButton.tsx";
import AgentsSessionBot from "./AgentsSessionBot.tsx";
import AgentsSessionFilters from "./AgentsSessionFilters.tsx";
import AgentsSessionItem from "./AgentsSessionItem.tsx";
import AgentsSidebarSkeleton from "./AgentsSidebarSkeleton.tsx";
import { useAssistantRuntime } from "./assistantRuntime.ts";
import {
  type AgentSessionGroup,
  type AgentSessionListItem,
  defaultSessionGroupOpen,
  groupAgentSessions,
  onlySessionGroupOpen,
  readSessionGroupOpenState,
  writeSessionGroupOpenState,
} from "./groupAgentSessions.ts";
import { jobSessionState } from "./jobSessionState.ts";
import { openSessionItem } from "./openSessionItem.ts";
import { sessionDropTarget } from "./sessionDropTarget.ts";
import { DEFAULT_RUNNER_AGENT, isJobAgentId } from "./useAssistantAgents.ts";
import { markSessionClicked, useLoadedSession } from "./useLoadedSession.ts";

interface AssistantConversationsPage {
  items: AgentSessionListItem[];
  hasMore?: boolean;
  nextCursor?: string;
}

/**
 * `@dnd-kit` reads out ids as a pointer drags: the keyboard move, which has
 * its own words, is the one for a screen reader.
 */
const SILENT = {
  onDragStart: () => undefined,
  onDragOver: () => undefined,
  onDragEnd: () => undefined,
  onDragCancel: () => undefined,
};

/**
 * The sidebar body registered by Agents mode (#Q5579, #Q5590, #Q5958): New
 * and the bot it is with, the list's filters, and every bot's sessions grouped
 * into collapsible Pinned, Today, Yesterday, five local calendar days, and
 * Older (paging past the first 50 on expand). Selected sessions inherit the Project nav's active surface and
 * 1 px inset border by construction (`SidebarMenuButton isActive`).
 *
 * A session is dragged into Pinned, out of it, or to another place inside it
 * (#Q6599), where the member's order is their own; from the keyboard, Space
 * picks a pinned one up. One drag system does all of it, `@dnd-kit`, and
 * `sessionDropTarget` says where a drop lands.
 *
 * A session loaded by its URL, a reload or a link (#Q6855) unfolds the group
 * that holds it and folds the others, once. The open session is always listed,
 * one the list leaves out included: past the first page, or an automated run.
 */
const AgentsSidebar = () => {
  const { tr, l, lang } = useI18n();
  // False on the server and through hydration, true after: a row's exact
  // date is formatted in the reader's zone, which the server cannot know.
  const isClient = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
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
  const loaded = useLoadedSession(currentConversationId);
  // On /sessions/new with no session open, + New session is where the user is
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
  const reorderHintId = useId();
  const [draggingId, setDraggingId] = useState<string>();
  const [dropTarget, setDropTarget] = useState<string>();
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
  const pinningRef = useRef<Promise<void> | undefined>(undefined);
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

  const openSession = runtime?.session;
  const openJobTitle = openSession?.hostJob?.title;
  const openLastAt = runtime?.chat.messages?.at(-1)?.createdAt;
  const openTitle =
    openSession?.title ?? openJobTitle ?? runtime?.conversationTitle;
  const openAgent = openSession?.agent ?? "lore";
  const openListed =
    filterBot !== undefined
      ? openAgent === filterBot
      : openAgent === "lore"
        ? chatAllowed
        : [...agents, ...jobAgents].some((agent) => agent.id === openAgent);
  const openItem = useMemo(
    () =>
      openListed && currentConversationId && openSession
        ? openSessionItem({
            id: currentConversationId,
            session: openSession,
            title: openTitle,
            lastAt: openLastAt,
          })
        : undefined,
    [openListed, currentConversationId, openSession, openTitle, openLastAt],
  );
  const firstItems = activePage?.items ?? [];
  const activePendingTitles =
    pendingTitles.data === activePage && pendingTitles.scopeKey === scopeKey
      ? pendingTitles.map
      : undefined;
  const allItems = useMemo(() => {
    const listed =
      activeOlder.items.length === 0
        ? firstItems
        : [
            ...firstItems,
            ...activeOlder.items.filter(
              (it) => !firstItems.some((first) => first.id === it.id),
            ),
          ];
    const merged =
      openItem && activePage && !listed.some((it) => it.id === openItem.id)
        ? [...listed, openItem]
        : listed;
    if (!activePendingTitles || Object.keys(activePendingTitles).length === 0) {
      return merged;
    }
    return merged.map((it) => {
      const pending = activePendingTitles[it.id];
      return typeof pending === "string" && pending
        ? { ...it, title: pending }
        : it;
    });
  }, [
    firstItems,
    activePage,
    activeOlder.items,
    openItem,
    activePendingTitles,
  ]);

  const effectiveHasMore =
    activeOlder.hasMore !== undefined
      ? activeOlder.hasMore
      : Boolean(activePage?.hasMore);
  const nextCursor = activeOlder.fetchedFirstOlder
    ? activeOlder.cursor
    : activePage?.nextCursor;

  // A list read already in flight answers with what the server held before
  // this write, and would put the session back where it was for good
  // (#Q5892). Invalidating drops that answer and has the read ask again;
  // writing the page in the same tick means nothing blanks and, with no
  // read in flight, nothing is fetched.
  const writePage = (page: AssistantConversationsPage | undefined) => {
    queries.invalidate(conversationsKey);
    if (!page) return;
    queries.setData(conversationsKey, page);
    if (lastPageRef.current?.scope === scopeKey) {
      lastPageRef.current = { scope: scopeKey, data: page };
    }
  };

  const placed = (
    items: AgentSessionListItem[],
    order: string[] | undefined,
  ): AgentSessionListItem[] =>
    order
      ? items.map((it) => {
          const at = order.indexOf(it.id);
          return at < 0 ? it : { ...it, pinPosition: at };
        })
      : items;

  // The member's own order (#Q6599), so it asks for no right over a job's
  // session. Shown in the frame of the drop, like a pin.
  const savePinOrder = (order: string[]) => {
    if (projectId <= 0) return;
    if (pinningRef.current) {
      void pinningRef.current.then(() => savePinOrder(order));
      return;
    }
    const writeOrder = () => {
      const page =
        queries.get<AssistantConversationsPage>(conversationsKey) ?? activePage;
      writePage(page && { ...page, items: placed(page.items, order) });
      return page;
    };
    hold(
      optimistic.run({
        apply: () => {
          const before = writeOrder();
          return () => writePage(before);
        },
        commit: async () => {
          await api.orderAssistantConversations({
            params: { projectId },
            body: { order },
          });
          // Over a list read before the order was written.
          writeOrder();
        },
      }),
    );
  };

  // One write of the list at a time.
  const hold = (write: Promise<unknown>) => {
    const release = () => {
      pinningRef.current = undefined;
      setPinning(false);
    };
    setPinning(true);
    pinningRef.current = write.then(release, release);
  };

  // Called straight from drop/click handlers (not inside `useAction`) so the
  // cache patches in the same frame and never flickers (#Q5641). `order` is
  // Pinned as it is once this session was dropped among the others; without
  // it, a pin goes on top.
  const togglePin = (
    session: AgentSessionListItem,
    targetPinned: boolean,
    order?: string[],
  ) => {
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

    hold(
      optimistic.run({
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
            pinPosition: undefined,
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
              items: placed(nextItems, order),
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
            body: { pinned: targetPinned, ...(order ? { order } : {}) },
          });
          // Reconcile the server-assigned `pinnedAt` directly into the cache:
          // the list is not fetched again for it.
          const current = queries.get<AssistantConversationsPage>(targetKey);
          if (!current) return;
          const reconcile = (it: AgentSessionListItem) => ({
            ...it,
            pinned: updated.pinned,
            pinnedAt: updated.pinned ? updated.pinnedAt : undefined,
            pinPosition: undefined,
          });
          // A session pinned from the Older pages left them already: a list
          // read before the pin was written does not hold it.
          const listed = current.items.some((it) => it.id === session.id);
          writePage({
            ...current,
            items: placed(
              updated.pinned && !listed
                ? [reconcile(session), ...current.items]
                : current.items.map((it) =>
                    it.id === session.id ? reconcile(it) : it,
                  ),
              order,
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
                  {
                    ...session,
                    pinned: false,
                    pinnedAt: undefined,
                    pinPosition: undefined,
                  },
                  ...prev.items,
                ],
              };
            });
          });
        },
      }),
    );
  };

  const isGroupOpen = (key: string): boolean =>
    key in openMap ? Boolean(openMap[key]) : defaultSessionGroupOpen(key);

  const toggleGroup = (key: string) => {
    loaded.settle();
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

  const dragged = draggingId
    ? allItems.find((item) => item.id === draggingId)
    : undefined;
  const includeEmptyPinned = Boolean(dragged && !dragged.pinned);

  const groups = useMemo(
    () =>
      groupAgentSessions(allItems, {
        locale: lang,
        now: dateTime.now().toDate(),
        hasMore: effectiveHasMore,
        includeEmptyPinned,
      }),
    [allItems, lang, effectiveHasMore, includeEmptyPinned, dateTime],
  );

  const loadedGroup = loaded.id
    ? groups.find((group) => group.items.some((it) => it.id === loaded.id))?.key
    : undefined;
  const [shown, setShown] = useState<{ id: string; group: string }>();
  if (loaded.id && loadedGroup) {
    setOpenMap(onlySessionGroupOpen(loadedGroup));
    setShown({ id: loaded.id, group: loadedGroup });
    loaded.settle();
  }
  const listRef = useRef<HTMLDivElement | null>(null);
  const settledRef = useRef<typeof shown>(undefined);
  const olderRead = !effectiveHasMore || activeOlder.fetchedFirstOlder;
  useLayoutEffect(() => {
    if (!shown || settledRef.current === shown) return;
    writeSessionGroupOpenState(onlySessionGroupOpen(shown.group));
    listRef.current
      ?.querySelector(`[data-conversation-id="${CSS.escape(shown.id)}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
    // Older reads its first page as it opens, and its rows come above this
    // one: brought into view again then.
    if (shown.group !== "older" || olderRead) settledRef.current = shown;
  }, [shown, olderRead]);

  const pinnedGroup = groups.find((group) => group.kind === "pinned");
  // An empty Pinned group (shown while a row is dragged) is its drop target,
  // always open.
  const pinnedOpen = pinnedGroup
    ? pinnedGroup.items.length === 0 || isGroupOpen(pinnedGroup.key)
    : false;
  const unpinnedGroups = groups.filter((group) => group.kind !== "pinned");

  const sessionTitle = (session: AgentSessionListItem | undefined): string =>
    session?.title ||
    tr("ai.chat.untitled", { default: "Untitled conversation" });

  const pinnedItems = pinnedGroup?.items ?? [];
  const pinnedById = new Map(pinnedItems.map((item) => [item.id, item]));
  const list = useSortableList<string>({
    ids: pinnedItems.map((item) => item.id),
    labelOf: (id) => sessionTitle(pinnedById.get(id)),
    onReorder: savePinOrder,
    announcements: {
      picked: (name) => tr("dock.reorder.picked", { args: [name] }),
      moved: (name, at, total) =>
        tr("dock.reorder.moved", { args: [name, String(at), String(total)] }),
      dropped: (name) => tr("dock.reorder.dropped", { args: [name] }),
      cancelled: (name) => tr("dock.reorder.cancelled", { args: [name] }),
    },
  });
  // One pinned while another is held from the keyboard arrives on top.
  const pinnedShown = [
    ...pinnedItems.filter((item) => !list.order.includes(item.id)),
    ...list.order.flatMap((id) => pinnedById.get(id) ?? []),
  ];
  const pinnedIds = pinnedOpen ? pinnedShown.map((item) => item.id) : [];

  const droppingInPinned = Boolean(
    dropTarget && dropTarget !== "unpinned" && dropTarget !== draggingId,
  );

  const endDrag = () => {
    setDraggingId(undefined);
    setDropTarget(undefined);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    endDrag();
    const target = event.over?.id;
    const session = allItems.find((item) => item.id === event.active.id);
    if (!session || !target || target === session.id) return;
    if (target === "unpinned") {
      togglePin(session, false);
      return;
    }
    const order = pinnedIds.filter((id) => id !== session.id);
    order.splice(
      target === "pinned" ? order.length : order.indexOf(String(target)),
      0,
      session.id,
    );
    if (session.pinned) savePinOrder(order);
    // Pinned folded shows no place to choose: on top.
    else togglePin(session, true, pinnedOpen ? order : undefined);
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
    markSessionClicked(undefined);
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
    markSessionClicked(undefined);
    setPendingOpen(undefined);
    runtime?.onNewSession();
    if (projectSlug) {
      void router.push("projectAgentNew", { params: { projectSlug } });
    }
  };

  const handleOpenConversation = (id: string, agentKey: string) => {
    setOpenMobile(false);
    if (id === activeConversationId) return;
    markSessionClicked(id);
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
    // A pinned one always moves inside Pinned: that order is the member's own.
    const movable = editable || Boolean(conversation.pinned);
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
      <AgentsSessionItem
        key={conversation.id}
        id={conversation.id}
        draggable={movable && !pinning && !isEditing}
        picked={list.picked === conversation.id}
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
              // The exact date of the row's age (#Q5759, #Q6941): the age
              // itself gives way to the menu under the pointer, so the row
              // carries it.
              title={
                isClient
                  ? l(conversation.updatedAt, { date: "lll" })
                  : undefined
              }
              data-testid="assistant-rail-conversation"
              data-conversation-id={conversation.id}
              data-status={conversation.status}
              data-warm={conversation.warm ? "true" : "false"}
              data-pinned={conversation.pinned ? "true" : "false"}
              onClick={() =>
                handleOpenConversation(conversation.id, conversation.agent)
              }
              aria-describedby={conversation.pinned ? reorderHintId : undefined}
              onKeyDown={
                conversation.pinned && (!pinning || list.picked)
                  ? list.onKeyDown(conversation.id)
                  : undefined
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
                {sessionTitle(conversation)}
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
      </AgentsSessionItem>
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

      <div
        ref={listRef}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1"
      >
        {groups.length === 0 ? (
          activePage !== undefined || !conversations.loading ? (
            <p className="text-muted-foreground px-4 py-2.5 text-xs">
              {tr("ai.chat.noHistory", { default: "No conversation yet" })}
            </p>
          ) : (
            <AgentsSidebarSkeleton />
          )
        ) : (
          <DndContext
            {...list.contextProps}
            // Up and down the whole sidebar, out of Pinned too; a little aside,
            // so it does not cover the line where it lands.
            modifiers={[({ transform }) => ({ ...transform, x: 16 })]}
            accessibility={{ announcements: SILENT }}
            collisionDetection={sessionDropTarget({
              pinnedIds,
              canUnpin: Boolean(dragged && canEdit(dragged)),
            })}
            onDragStart={(event) => setDraggingId(String(event.active.id))}
            onDragOver={(event) =>
              setDropTarget(event.over ? String(event.over.id) : undefined)
            }
            onDragEnd={handleDragEnd}
            onDragCancel={endDrag}
          >
            {pinnedGroup && (
              <AgentsDropZone
                key={pinnedGroup.key}
                id="pinned"
                testId="agents-group-pinned"
                active={droppingInPinned}
                open={pinnedOpen}
                className={cn(
                  "relative flex w-full min-w-0 flex-col px-2 py-0.5 transition-colors",
                  // An open group leaves room before the next header.
                  pinnedOpen && "pb-3",
                  droppingInPinned &&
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
                        data-drop-active={droppingInPinned ? "true" : "false"}
                        className={cn(
                          "flex h-8 items-center gap-2 rounded-md border border-dashed px-2 text-xs transition-colors",
                          droppingInPinned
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
                        {pinnedShown.map(renderSessionRow)}
                        {dropTarget === "pinned" && (
                          <li
                            aria-hidden="true"
                            data-testid="agents-drop-line"
                            className="bg-primary pointer-events-none absolute inset-x-1 -bottom-px z-10 h-0.5 rounded-full"
                          />
                        )}
                      </SidebarMenu>
                    )}
                  </SidebarGroupContent>
                )}
              </AgentsDropZone>
            )}

            <AgentsDropZone
              id="unpinned"
              testId="agents-unpinned-zone"
              active={dropTarget === "unpinned"}
              className={cn(
                "flex min-h-12 flex-1 flex-col transition-colors",
                dropTarget === "unpinned" &&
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
            </AgentsDropZone>
            {createPortal(
              <DragOverlay dropAnimation={null}>
                {dragged && (
                  <div
                    data-testid="agents-session-dragged"
                    className="bg-popover text-popover-foreground flex h-8 items-center gap-2 rounded-md border px-2 text-sm opacity-80 shadow-md"
                  >
                    <AgentsSessionBot {...botOf(dragged)} />
                    <span className="min-w-0 flex-1 truncate">
                      {sessionTitle(dragged)}
                    </span>
                  </div>
                )}
              </DragOverlay>,
              document.body,
            )}
            <span id={reorderHintId} className="sr-only">
              {tr("assistant.group.reorderHint")}
            </span>
            <span className="sr-only" aria-live="assertive">
              {list.announcement}
            </span>
          </DndContext>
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

/**
 * `useSyncExternalStore`'s subscription for a value that never changes once
 * read: nothing to listen to.
 */
const noSubscription = () => () => {};
