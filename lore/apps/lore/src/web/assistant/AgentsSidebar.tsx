import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Separator,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  TimeAgo,
  useOptimisticWrite,
  useSidebar,
} from "@alepha/ui";
import type { ChatAssistantController } from "@lore/chat/api";
import { ChatAgentAvatar } from "@lore/chat/web";
import { canInProject, currentProjectAtom } from "@lore/core/web";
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
import { useRouter } from "alepha/react/router";
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Pencil,
  Pin,
  PinOff,
  Plus,
} from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import AssistantAgentPicker from "./AssistantAgentPicker.tsx";
import { useAssistantRuntime } from "./assistantRuntime.ts";
import {
  type AgentSessionGroup,
  type AgentSessionListItem,
  defaultSessionGroupOpen,
  groupAgentSessions,
  readSessionGroupOpenState,
  writeSessionGroupOpenState,
} from "./groupAgentSessions.ts";
import { JOB_AGENT_ID } from "./useAssistantAgents.ts";

interface AssistantConversationsPage {
  items: AgentSessionListItem[];
  hasMore?: boolean;
  nextCursor?: string;
}

/**
 * The sidebar body registered by Agents mode (#Q5579, #Q5590): agent picker,
 * `+ New session`, and sessions grouped into collapsible Pinned, Today,
 * Yesterday, five local calendar days, and Older (paging past the first 50 on
 * expand). Selected sessions inherit the Project nav's active surface and
 * 1 px inset border by construction (`SidebarMenuButton isActive`).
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
  const selectedAgent = runtime?.selectedAgent;
  const agents = runtime?.agents ?? [];
  const chatAllowed = runtime?.chatAllowed ?? true;
  const jobsAllowed = runtime?.jobsAllowed ?? false;
  const isJobSelected = selectedAgent?.id === JOB_AGENT_ID;
  const canRename = !isJobSelected || canInProject(project, "machine:update");
  const selectableBotCount =
    (chatAllowed ? 1 + agents.length : 0) + (jobsAllowed ? 1 : 0);
  const currentConversationId = runtime?.chat.conversationId;
  const chatError = runtime?.chat.error;
  const [pendingOpen, setPendingOpen] = useState<{
    id: string;
    fromConversationId?: string;
    projectId: number;
    agentId?: string;
    prevError?: string;
  }>();
  const pendingOpenId =
    pendingOpen &&
    pendingOpen.fromConversationId === currentConversationId &&
    pendingOpen.projectId === projectId &&
    pendingOpen.agentId === selectedAgent?.id &&
    (!chatError || chatError === pendingOpen.prevError)
      ? pendingOpen.id
      : undefined;
  const activeConversationId = pendingOpenId ?? currentConversationId;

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
  const [olderState, setOlderState] = useState<{
    scope: string;
    items: AgentSessionListItem[];
    cursor?: string;
    hasMore?: boolean;
    fetchedFirstOlder: boolean;
  }>({
    scope: `${projectId}:${selectedAgent?.id ?? "lore"}`,
    items: [],
    fetchedFirstOlder: false,
  });

  const scopeKey = `${projectId}:${selectedAgent?.id ?? "lore"}`;
  const conversationsKey = useMemo(
    () => ["assistant-conversations", projectId, selectedAgent?.id],
    [projectId, selectedAgent?.id],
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
          query: selectedAgent?.id ? { agentId: selectedAgent.id } : {},
        }),
      enabled: projectId > 0,
    },
    [api, projectId, selectedAgent?.id, currentConversationId],
  );

  // Retain the last settled page for the SAME `scopeKey` so background
  // invalidations (sending a message, updating session settings) never flash
  // "No conversation yet" over an existing list, while switching agents or
  // projects never leaks the previous scope's sessions (#Q5641).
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
          query: {
            ...(selectedAgent?.id ? { agentId: selectedAgent.id } : {}),
            before,
          },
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
    [api, projectId, selectedAgent?.id, scopeKey],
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
          queries.invalidate(conversationsKey);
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
    [api, projectId, conversationsKey, queries, scopeKey, activePage],
  );

  const startRename = (conversation: AgentSessionListItem) => {
    if (!canRename || renameAction.loading) return;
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
    if (projectId <= 0 || pinningRef.current) return;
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
            queries.setData(targetKey, nextPage);
            if (lastPageRef.current?.scope === targetScope) {
              lastPageRef.current = { scope: targetScope, data: nextPage };
            }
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
              queries.setData(targetKey, prevPage);
              if (lastPageRef.current?.scope === targetScope) {
                lastPageRef.current = { scope: targetScope, data: prevPage };
              }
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
          // Reconcile the server-assigned `pinnedAt` directly into the cache
          // without calling `queries.invalidate(...)`.
          const current = queries.get<AssistantConversationsPage>(targetKey);
          if (current) {
            const reconciled: AssistantConversationsPage = {
              ...current,
              items: current.items.map((it) =>
                it.id === session.id
                  ? {
                      ...it,
                      pinned: updated.pinned,
                      pinnedAt: updated.pinned ? updated.pinnedAt : undefined,
                    }
                  : it,
              ),
            };
            queries.setData(targetKey, reconciled);
            if (lastPageRef.current?.scope === targetScope) {
              lastPageRef.current = { scope: targetScope, data: reconciled };
            }
          }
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
        hasMore: effectiveHasMore,
        includeEmptyPinned: Boolean(activeDragging && !activeDragging.pinned),
      }),
    [allItems, lang, effectiveHasMore, activeDragging],
  );

  const pinnedGroup = groups.find((group) => group.kind === "pinned");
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

  const agentName = isJobSelected
    ? tr("assistant.job.title")
    : (selectedAgent?.name ?? tr("assistant.title", { default: "Lore" }));

  const handleSelectAgent = (agentId: string | undefined) => {
    setPendingOpen(undefined);
    runtime?.selectAgent(agentId);
    if (projectSlug) {
      void router.push("projectAgentNew", { params: { projectSlug } });
    }
  };

  const handleNewSession = () => {
    setOpenMobile(false);
    setPendingOpen(undefined);
    runtime?.onNewSession();
    if (projectSlug) {
      void router.push("projectAgentNew", { params: { projectSlug } });
    }
  };

  const handleOpenConversation = (id: string) => {
    setOpenMobile(false);
    if (id === activeConversationId) return;
    setPendingOpen({
      id,
      fromConversationId: currentConversationId,
      projectId,
      agentId: selectedAgent?.id,
      prevError: chatError,
    });
    runtime?.onOpenConversation(id);
    if (projectSlug) {
      void router.push("projectAgentConversation", {
        params: { projectSlug, conversationId: id },
      });
    }
  };

  const renderSessionRow = (conversation: AgentSessionListItem) => {
    const selected = conversation.id === activeConversationId;
    const isEditing = editingId === conversation.id;
    const isJobFailed =
      conversation.jobStatus === "failed" ||
      conversation.jobStatus === "timed_out";
    const hasDot =
      conversation.status === "running" ||
      conversation.status === "paused" ||
      conversation.warm ||
      isJobFailed;
    return (
      <SidebarMenuItem
        key={conversation.id}
        draggable={!pinning && !isEditing}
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
              // The exact date of the row's age (#Q5759): the age itself
              // gives way to the menu under the pointer, so the row carries it.
              title={
                isClient
                  ? l(conversation.updatedAt, { date: "lll" })
                  : undefined
              }
              onClick={() => handleOpenConversation(conversation.id)}
              onDoubleClick={
                canRename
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
            >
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
                {!selected && (
                  <span
                    data-testid="assistant-rail-age"
                    className={cn(
                      "text-muted-foreground col-start-1 row-start-1 text-xs whitespace-nowrap tabular-nums max-md:hidden",
                      "group-focus-within/session:opacity-0 group-hover/session:opacity-0 group-has-[[data-popup-open]]/session:opacity-0",
                    )}
                  >
                    <TimeAgo value={conversation.updatedAt} compact live />
                  </span>
                )}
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
                          !selected &&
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
                    {canRename && (
                      <DropdownMenuItem
                        disabled={renameAction.loading}
                        data-testid="assistant-rail-rename-action"
                        onClick={() => startRename(conversation)}
                      >
                        <Pencil className="size-3.5" />
                        <span>{tr("assistant.session.rename")}</span>
                      </DropdownMenuItem>
                    )}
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
              </span>

              {hasDot && (
                <span
                  aria-label={
                    conversation.status === "running"
                      ? "Running"
                      : conversation.status === "paused"
                        ? conversation.agent === "job"
                          ? "Waiting on a person"
                          : "Waiting for confirmation"
                        : isJobFailed
                          ? "Failed"
                          : "Warm session"
                  }
                  data-testid="assistant-rail-dot"
                  className={cn(
                    "inline-block size-2 shrink-0 rounded-full",
                    conversation.status === "running"
                      ? "bg-primary animate-pulse"
                      : conversation.status === "paused"
                        ? "bg-warning-text"
                        : isJobFailed
                          ? "bg-danger-text"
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
        <div
          data-slot="agents-sidebar-card"
          data-testid="agents-sidebar-card"
          className="border-sidebar-border/80 bg-card/65 flex flex-col rounded-lg border p-1 dark:bg-white/[0.03]"
        >
          {selectableBotCount > 1 ? (
            <AssistantAgentPicker
              variant="button"
              agents={agents}
              selected={selectedAgent}
              showLore={chatAllowed}
              showJob={jobsAllowed}
              onSelect={handleSelectAgent}
            />
          ) : (
            <div
              data-testid="assistant-agent-static"
              className="flex h-8 items-center gap-2 px-2"
            >
              <ChatAgentAvatar
                name={agentName}
                avatarId={selectedAgent?.avatarId}
                builtin={
                  selectedAgent?.builtin ??
                  (!selectedAgent ? "lore" : undefined)
                }
                className="size-5 rounded-[5px]"
              />
              <span className="truncate text-sm font-medium">{agentName}</span>
            </div>
          )}
        </div>

        <Button
          type="button"
          variant="minimal"
          size="sm"
          disabled={runtime?.chat.loading}
          data-testid="assistant-harness-new-session"
          onClick={handleNewSession}
          className="w-full justify-start gap-2 px-3"
        >
          <span className="flex size-5 shrink-0 items-center justify-center">
            <Plus className="size-3.5" aria-hidden="true" />
          </span>
          <span>
            {isJobSelected
              ? tr("assistant.job.newSession")
              : tr("assistant.newSession")}
          </span>
        </Button>
      </div>

      <Separator data-testid="agents-sidebar-separator" />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1">
        {groups.length === 0 ? (
          activePage !== undefined || !conversations.loading ? (
            <p className="text-muted-foreground px-4 py-2.5 text-xs">
              {tr("ai.chat.noHistory", { default: "No conversation yet" })}
            </p>
          ) : null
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
                className={cn(
                  "relative flex w-full min-w-0 flex-col px-2 py-1 transition-colors",
                  activeDropZone === "pinned" &&
                    pinnedGroup.items.length > 0 &&
                    "bg-hover-weak ring-primary/40 rounded-md ring-1 ring-inset",
                )}
              >
                <button
                  type="button"
                  aria-expanded={
                    pinnedGroup.items.length === 0
                      ? true
                      : isGroupOpen(pinnedGroup.key)
                  }
                  data-testid="agents-group-toggle-pinned"
                  onClick={() => toggleGroup(pinnedGroup.key)}
                  className="text-muted-foreground hover:text-foreground flex h-7 w-full items-center gap-1 px-2 text-xs font-medium transition-colors"
                >
                  <span className="truncate">{labelForGroup(pinnedGroup)}</span>
                  {pinnedGroup.items.length === 0 ||
                  isGroupOpen(pinnedGroup.key) ? (
                    <ChevronDown
                      className="size-3 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <ChevronRight
                      className="size-3 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span className="flex-1" />
                  {pinnedGroup.items.length > 0 &&
                    !isGroupOpen(pinnedGroup.key) &&
                    pinnedGroup.dot && (
                      <span
                        aria-label={
                          pinnedGroup.dot === "waiting"
                            ? "Waiting for confirmation"
                            : "Running"
                        }
                        data-testid="agents-group-dot-pinned"
                        data-dot={pinnedGroup.dot}
                        className={cn(
                          "inline-block size-2 shrink-0 rounded-full",
                          pinnedGroup.dot === "waiting"
                            ? "bg-warning-text"
                            : "bg-primary animate-pulse",
                        )}
                      />
                    )}
                </button>

                {(pinnedGroup.items.length === 0 ||
                  isGroupOpen(pinnedGroup.key)) && (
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
                    className="relative flex w-full min-w-0 flex-col px-2 py-1"
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      data-testid={`agents-group-toggle-${group.key}`}
                      onClick={() => toggleGroup(group.key)}
                      className="text-muted-foreground hover:text-foreground flex h-7 w-full items-center gap-1 px-2 text-xs font-medium transition-colors"
                    >
                      <span className="truncate">{label}</span>
                      {open ? (
                        <ChevronDown
                          className="size-3 shrink-0"
                          aria-hidden="true"
                        />
                      ) : (
                        <ChevronRight
                          className="size-3 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span className="flex-1" />
                      {!open && group.dot && (
                        <span
                          aria-label={
                            group.dot === "waiting"
                              ? "Waiting for confirmation"
                              : "Running"
                          }
                          data-testid={`agents-group-dot-${group.key}`}
                          data-dot={group.dot}
                          className={cn(
                            "inline-block size-2 shrink-0 rounded-full",
                            group.dot === "waiting"
                              ? "bg-warning-text"
                              : "bg-primary animate-pulse",
                          )}
                        />
                      )}
                    </button>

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
    </div>
  );
};

export default AgentsSidebar;

/**
 * `useSyncExternalStore`'s subscription for a value that never changes once
 * read: nothing to listen to.
 */
const noSubscription = () => () => {};
