import { Button, cn } from "@alepha/ui";
import type { ChatAssistantController } from "@lore/chat/api";
import { ChatAgentAvatar } from "@lore/chat/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { MessageSquare, Plus } from "lucide-react";

import AssistantAgentPicker from "./AssistantAgentPicker.tsx";
import type { AssistantAgent } from "./useAssistantAgents.ts";

export interface AssistantHarnessRailProps {
  projectId: number;
  projectSlug: string;
  agents: AssistantAgent[];
  selectedAgent?: AssistantAgent;
  currentConversationId?: string;
  disabled?: boolean;
  onSelectAgent: (agentId: string | undefined) => void;
  onNewSession: () => void;
  onOpenConversation: (id: string) => void;
  onNavigateChatRooms?: () => void;
}

/**
 * Left rail of the expanded Lore Bot Harness (#Q5420): agent picker,
 * `+ New session`, the agent's personal conversations newest first with
 * running / paused / warm status dots, and a link to the project's Chat rooms.
 */
const AssistantHarnessRail = (props: AssistantHarnessRailProps) => {
  const api = useClient<ChatAssistantController>();
  const { tr, l } = useI18n();

  const conversations = useQuery(
    {
      key: [
        "assistant-conversations",
        props.projectId,
        props.selectedAgent?.id,
      ],
      handler: () =>
        api.listAssistantConversations({
          params: { projectId: props.projectId },
          query: props.selectedAgent?.id
            ? { agentId: props.selectedAgent.id }
            : {},
        }),
      enabled: props.projectId > 0,
    },
    [
      api,
      props.projectId,
      props.selectedAgent?.id,
      props.currentConversationId,
    ],
  );
  const list = conversations.data?.items ?? [];

  return (
    <div
      data-testid="assistant-harness-rail"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="border-border flex items-center justify-between gap-2 border-b px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <ChatAgentAvatar
            name={
              props.selectedAgent?.name ??
              tr("assistant.title", { default: "Lore" })
            }
            avatarId={props.selectedAgent?.avatarId}
            builtin={!props.selectedAgent}
            className="size-5 rounded-[5px]"
          />
          <span className="truncate text-sm font-medium">
            {props.selectedAgent?.name ??
              tr("assistant.title", { default: "Lore" })}
          </span>
        </div>
        {props.agents.length > 0 && (
          <AssistantAgentPicker
            agents={props.agents}
            selected={props.selectedAgent}
            onSelect={props.onSelectAgent}
          />
        )}
      </div>

      <div className="p-2">
        <Button
          type="button"
          variant="outlined"
          size="sm"
          disabled={props.disabled}
          data-testid="assistant-harness-new-session"
          onClick={props.onNewSession}
          className="w-full justify-start gap-1.5"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>New session</span>
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {list.length === 0 ? (
          <p className="text-muted-foreground px-2 py-3 text-xs">
            {tr("ai.chat.noHistory", { default: "No conversation yet" })}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {list.map((conversation) => {
              const selected = conversation.id === props.currentConversationId;
              return (
                <li key={conversation.id}>
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    data-testid="assistant-rail-conversation"
                    data-status={conversation.status}
                    data-warm={conversation.warm ? "true" : "false"}
                    onClick={() => props.onOpenConversation(conversation.id)}
                    className={cn(
                      "hover:bg-hover-weak flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-start transition-colors",
                      selected && "bg-hover font-medium",
                    )}
                  >
                    <div className="flex w-full items-center gap-1.5">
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
                      <span className="min-w-0 flex-1 truncate text-xs">
                        {conversation.title ||
                          tr("ai.chat.untitled", {
                            default: "Untitled conversation",
                          })}
                      </span>
                    </div>
                    <span className="text-muted-foreground text-[11px]">
                      {l(new Date(conversation.updatedAt), {
                        date: { dateStyle: "medium", timeStyle: "short" },
                      })}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="border-border border-t p-2">
        <a
          href={`/${props.projectSlug}/chat`}
          data-testid="assistant-harness-chat-rooms-link"
          onClick={props.onNavigateChatRooms}
          className="text-muted-foreground hover:text-foreground hover:bg-hover-weak flex items-center gap-2 rounded-md px-2 py-1.5 text-xs"
        >
          <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Chat rooms</span>
        </a>
      </div>
    </div>
  );
};

export default AssistantHarnessRail;
