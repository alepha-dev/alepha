import type { AiController } from "alepha/api/ai";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { History } from "lucide-react";
import { useState } from "react";

import { Button } from "../core/Button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../core/Popover.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../core/Tooltip.tsx";
import { cn } from "../core/utils.ts";

export interface AiChatHistoryProps {
  /**
   * The conversation on screen, highlighted.
   */
  current?: string;
  /**
   * List only this scope's conversations, with `persona`, or with no
   * persona when it is absent. Without a scope, every conversation.
   */
  scope?: string;
  persona?: string;
  disabled?: boolean;
  onOpen: (id?: string) => void;
}

/**
 * The caller's past conversations, newest first, behind a header button:
 * the drawer belongs to the conversation, the list opens on demand and
 * closes once one is picked.
 */
export const AiChatHistory = (props: AiChatHistoryProps) => {
  const api = useClient<AiController>();
  const { tr, l } = useI18n();
  const [open, setOpen] = useState(false);
  const conversations = useQuery(
    {
      key: ["ai-conversations", props.scope, props.persona],
      handler: () =>
        api.listConversations(
          props.scope === undefined
            ? {}
            : {
                query: {
                  scope: props.scope,
                  ...(props.persona
                    ? { persona: props.persona }
                    : { noPersona: true }),
                },
              },
        ),
    },
    [api, props.current, props.scope, props.persona],
  );
  const list = conversations.data ?? [];
  const label = tr("ai.chat.history", { default: "History" });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* A tooltip names it, as the header's other icon buttons. */}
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
