import {
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { ChatAssistantController } from "@lore/chat/api";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { History } from "lucide-react";
import { useState } from "react";

export interface AssistantHistoryProps {
  projectId: number;
  /**
   * The conversation (personal room id) on screen, highlighted.
   */
  current?: string;
  /**
   * List only this agent's conversations (or Lore's when absent).
   */
  agentId?: string;
  disabled?: boolean;
  onOpen: (id?: string) => void;
}

/**
 * The caller's past float conversations in this project with the picked agent
 * (or Lore), newest first, backed by personal chat rooms (#Q4884, #Q4898).
 */
const AssistantHistory = (props: AssistantHistoryProps) => {
  const api = useClient<ChatAssistantController>();
  const { tr, l } = useI18n();
  const [open, setOpen] = useState(false);
  const conversations = useQuery(
    {
      key: ["assistant-conversations", props.projectId, props.agentId],
      handler: () =>
        api.listAssistantConversations({
          params: { projectId: props.projectId },
          query: props.agentId ? { agentId: props.agentId } : {},
        }),
      enabled: props.projectId > 0,
    },
    [api, props.projectId, props.agentId, props.current],
  );
  const list = conversations.data?.items ?? [];
  const label = tr("ai.chat.history", { default: "History" });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="minimal"
                  disabled={props.disabled}
                  aria-label={label}
                />
              }
            >
              <History className="size-4" />
            </PopoverTrigger>
          }
        />
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        className="w-80 gap-1 p-1.5"
        data-testid="ai-chat-history"
      >
        {list.length === 0 && (
          <p className="text-muted-foreground px-2 py-3 text-sm">
            {tr("ai.chat.noHistory", { default: "No conversation yet" })}
          </p>
        )}
        <div className="flex max-h-80 flex-col overflow-y-auto">
          {list.map((conversation) => (
            <button
              key={conversation.id}
              type="button"
              aria-current={
                conversation.id === props.current ? "true" : undefined
              }
              className={cn(
                "hover:bg-hover-weak flex flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-start",
                conversation.id === props.current && "bg-hover font-medium",
              )}
              onClick={() => {
                setOpen(false);
                props.onOpen(conversation.id);
              }}
            >
              <span className="w-full truncate text-sm">
                {conversation.title ||
                  tr("ai.chat.untitled", {
                    default: "Untitled conversation",
                  })}
              </span>
              <span className="text-muted-foreground text-xs">
                {l(new Date(conversation.updatedAt), {
                  date: { dateStyle: "medium", timeStyle: "short" },
                })}
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default AssistantHistory;
