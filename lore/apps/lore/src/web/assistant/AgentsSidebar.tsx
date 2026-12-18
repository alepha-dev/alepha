import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Separator,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@alepha/ui";
import type { ChatAssistantController } from "@lore/chat/api";
import { ChatAgentAvatar } from "@lore/chat/web";
import { currentProjectAtom } from "@lore/core/web";
import {
  useAction,
  useClient,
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
  Pin,
  PinOff,
  Plus,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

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

/**
 * The sidebar body registered by Agents mode (#Q5579, #Q5590): agent picker,
 * `+ New session`, and sessions grouped into collapsible Pinned, Today,
 * Yesterday, five local calendar days, and Older (paging past the first 50 on
 * expand). Selected sessions inherit the Project nav's active surface and
 * 1 px inset border by construction (`SidebarMenuButton isActive`).
 */
const AgentsSidebar = () => {
  const { tr, lang } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const runtime = useAssistantRuntime();
  const api = useClient<ChatAssistantController>();
  const queries = useQueryClient();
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
  const selectableBotCount =
    (chatAllowed ? 1 + agents.length : 0) + (jobsAllowed ? 1 : 0);
  const currentConversationId = runtime?.chat.conversationId;

  const [openMap, setOpenMap] = useState<Record<string, boolean>>(() =>
    readSessionGroupOpenState(),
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
      key: ["assistant-conversations", projectId, selectedAgent?.id],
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

  const pinAction = useAction<[roomId: string, pinned: boolean], void>(
    {
      handler: async (_ctx, roomId, pinned) => {
        if (projectId <= 0) return;
        await api.setAssistantConversationPinned({
          params: { projectId, roomId },
          body: { pinned },
        });
        // Update any already-paged older items locally so pinned rows leave
        // Older without waiting for a full reset; on unpin, clear paged older
        // state so an older unpinned session is refetched into Older cleanly.
        setOlderState((prev) => {
          if (prev.scope !== scopeKey) return prev;
          if (!pinned && prev.fetchedFirstOlder) {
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
            items: prev.items.filter((it) => it.id !== roomId),
          };
        });
        queries.invalidate([
          "assistant-conversations",
          projectId,
          selectedAgent?.id,
        ]);
      },
    },
    [api, projectId, selectedAgent?.id, queries, scopeKey],
  );

  const firstItems = conversations.data?.items ?? [];
  const allItems = useMemo(() => {
    if (activeOlder.items.length === 0) return firstItems;
    const seen = new Set(firstItems.map((it) => it.id));
    return [
      ...firstItems,
      ...activeOlder.items.filter((it) => !seen.has(it.id)),
    ];
  }, [firstItems, activeOlder.items]);

  const effectiveHasMore =
    activeOlder.hasMore !== undefined
      ? activeOlder.hasMore
      : Boolean(conversations.data?.hasMore);
  const nextCursor = activeOlder.fetchedFirstOlder
    ? activeOlder.cursor
    : conversations.data?.nextCursor;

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

  const groups = useMemo(
    () =>
      groupAgentSessions(allItems, {
        locale: lang,
        hasMore: effectiveHasMore,
      }),
    [allItems, lang, effectiveHasMore],
  );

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
    runtime?.selectAgent(agentId);
    if (projectSlug) {
      void router.push("projectAgentNew", { params: { projectSlug } });
    }
  };

  const handleNewSession = () => {
    setOpenMobile(false);
    runtime?.onNewSession();
    if (projectSlug) {
      void router.push("projectAgentNew", { params: { projectSlug } });
    }
  };

  const handleOpenConversation = (id: string) => {
    setOpenMobile(false);
    runtime?.onOpenConversation(id);
    if (projectSlug) {
      void router.push("projectAgentConversation", {
        params: { projectSlug, conversationId: id },
      });
    }
  };

  return (
    <div
      data-testid="assistant-harness-rail"
      className="flex min-h-0 flex-1 flex-col group-data-[collapsible=icon]:hidden"
    >
      <div className="flex flex-col gap-1 px-2 pt-2 pb-1.5">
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
                selectedAgent?.builtin ?? (!selectedAgent ? "lore" : undefined)
              }
              className="size-5 rounded-[5px]"
            />
            <span className="truncate text-sm font-medium">{agentName}</span>
          </div>
        )}

        <Button
          type="button"
          variant="minimal"
          size="sm"
          disabled={runtime?.chat.loading}
          data-testid="assistant-harness-new-session"
          onClick={handleNewSession}
          className="w-full justify-start gap-1.5"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>
            {isJobSelected
              ? tr("assistant.job.newSession")
              : tr("assistant.newSession")}
          </span>
        </Button>
      </div>

      <Separator data-testid="agents-sidebar-separator" />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.length === 0 ? (
          <p className="text-muted-foreground px-4 py-2.5 text-xs">
            {tr("ai.chat.noHistory", { default: "No conversation yet" })}
          </p>
        ) : (
          groups.map((group) => {
            const open = isGroupOpen(group.key);
            const label = labelForGroup(group);
            return (
              <SidebarGroup
                key={group.key}
                data-testid={`agents-group-${group.key}`}
                className="py-1"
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
                      {group.items.map((conversation) => {
                        const selected =
                          conversation.id === currentConversationId;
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
                            className="group/session relative rounded-md"
                          >
                            <SidebarMenuButton
                              type="button"
                              isActive={selected}
                              aria-current={selected ? "page" : undefined}
                              data-testid="assistant-rail-conversation"
                              data-conversation-id={conversation.id}
                              data-status={conversation.status}
                              data-warm={conversation.warm ? "true" : "false"}
                              data-pinned={
                                conversation.pinned ? "true" : "false"
                              }
                              onClick={() =>
                                handleOpenConversation(conversation.id)
                              }
                              className={cn(
                                "h-8 w-full gap-2 px-2 text-left",
                                hasDot ? "pe-12" : "pe-8",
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

                            {/* Row `...` menu before the status dot (#Q5590). */}
                            <div
                              className={cn(
                                "pointer-events-none absolute inset-y-0 end-2 flex items-center gap-1.5",
                              )}
                            >
                              <DropdownMenu>
                                <DropdownMenuTrigger
                                  render={
                                    <Button
                                      type="button"
                                      variant="minimal"
                                      size="icon-xs"
                                      aria-label={tr(
                                        "assistant.session.actions",
                                      )}
                                      data-testid="assistant-rail-actions"
                                      className={cn(
                                        "pointer-events-auto",
                                        !selected &&
                                          "group-hover/session:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 md:opacity-0",
                                      )}
                                    />
                                  }
                                >
                                  <Ellipsis className="size-3.5" />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  <DropdownMenuItem
                                    disabled={pinAction.loading}
                                    data-testid="assistant-rail-pin-action"
                                    onClick={() =>
                                      void pinAction.run(
                                        conversation.id,
                                        !conversation.pinned,
                                      )
                                    }
                                  >
                                    {conversation.pinned ? (
                                      <>
                                        <PinOff className="size-3.5" />
                                        <span>
                                          {tr("assistant.session.unpin")}
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <Pin className="size-3.5" />
                                        <span>
                                          {tr("assistant.session.pin")}
                                        </span>
                                      </>
                                    )}
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>

                              {hasDot && (
                                <span
                                  aria-label={
                                    conversation.status === "running"
                                      ? "Running"
                                      : conversation.status === "paused"
                                        ? "Waiting for confirmation"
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
                          </SidebarMenuItem>
                        );
                      })}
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
                            onClick={() => void loadOlderAction.run(nextCursor)}
                            className="text-muted-foreground w-full justify-start text-xs"
                          >
                            {tr("assistant.session.loadMore")}
                          </Button>
                        </div>
                      )}
                  </SidebarGroupContent>
                )}
              </SidebarGroup>
            );
          })
        )}
      </div>
    </div>
  );
};

export default AgentsSidebar;
