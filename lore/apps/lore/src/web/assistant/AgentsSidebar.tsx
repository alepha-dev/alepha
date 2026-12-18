import {
  Button,
  cn,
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
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Plus } from "lucide-react";

import AssistantAgentPicker from "./AssistantAgentPicker.tsx";
import { useAssistantRuntime } from "./assistantRuntime.ts";

/**
 * The sidebar body registered by Agents mode (#Q5579): agent picker,
 * `+ New session`, and the agent's sessions newest first with status dots.
 * Selected sessions use `SidebarMenuButton isActive` inside `SidebarMenu` so
 * they inherit the Project nav's active surface and 1 px inset border by
 * construction. Hides when the desktop sidebar collapses to icons and closes
 * the mobile sheet on selection.
 */
const AgentsSidebar = () => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const runtime = useAssistantRuntime();
  const api = useClient<ChatAssistantController>();
  const { setOpenMobile } = useSidebar();
  // Cross-module route names (`projectAgentNew`, `projectAgentConversation`)
  // live on `AssistantRouter`.
  const router = useRouter<any>();

  const projectId = runtime?.project.id ?? project?.id ?? 0;
  const projectSlug = runtime?.project.slug ?? project?.slug ?? "";
  const selectedAgent = runtime?.selectedAgent;
  const agents = runtime?.agents ?? [];
  const currentConversationId = runtime?.chat.conversationId;

  const conversations = useQuery(
    {
      key: ["assistant-conversations", projectId, selectedAgent?.id],
      handler: () =>
        api.listAssistantConversations({
          params: { projectId },
          query: selectedAgent?.id ? { agentId: selectedAgent.id } : {},
        }),
      enabled: projectId > 0,
    },
    [api, projectId, selectedAgent?.id, currentConversationId],
  );
  const list = conversations.data?.items ?? [];

  const agentName =
    selectedAgent?.name ?? tr("assistant.title", { default: "Lore" });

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
      <div className="flex items-center justify-between gap-2 px-3 pt-2 pb-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <ChatAgentAvatar
            name={agentName}
            avatarId={selectedAgent?.avatarId}
            builtin={!selectedAgent}
            className="size-5 rounded-[5px]"
          />
          <span className="truncate text-sm font-medium">{agentName}</span>
        </div>
        {agents.length > 0 && (
          <AssistantAgentPicker
            agents={agents}
            selected={selectedAgent}
            onSelect={handleSelectAgent}
          />
        )}
      </div>

      <div className="px-2 pb-1">
        <Button
          type="button"
          variant="outlined"
          size="sm"
          disabled={runtime?.chat.loading}
          data-testid="assistant-harness-new-session"
          onClick={handleNewSession}
          className="w-full justify-start gap-1.5"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>{tr("assistant.newSession")}</span>
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <SidebarGroup>
          <SidebarGroupContent>
            {list.length === 0 ? (
              <p className="text-muted-foreground px-2 py-2.5 text-xs">
                {tr("ai.chat.noHistory", { default: "No conversation yet" })}
              </p>
            ) : (
              <SidebarMenu>
                {list.map((conversation) => {
                  const selected = conversation.id === currentConversationId;
                  return (
                    <SidebarMenuItem key={conversation.id}>
                      <SidebarMenuButton
                        type="button"
                        isActive={selected}
                        aria-current={selected ? "page" : undefined}
                        data-testid="assistant-rail-conversation"
                        data-status={conversation.status}
                        data-warm={conversation.warm ? "true" : "false"}
                        onClick={() => handleOpenConversation(conversation.id)}
                        className={cn(
                          "h-8 w-full gap-2 px-2 text-left [&_svg]:size-auto",
                          !selected && "hover:bg-hover-weak",
                        )}
                      >
                        {(conversation.status === "running" ||
                          conversation.status === "paused" ||
                          conversation.warm) && (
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
                        <span className="min-w-0 flex-1 truncate text-sm">
                          {conversation.title ||
                            tr("ai.chat.untitled", {
                              default: "Untitled conversation",
                            })}
                        </span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            )}
          </SidebarGroupContent>
        </SidebarGroup>
      </div>
    </div>
  );
};

export default AgentsSidebar;
