import { Button, cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Reply, X } from "lucide-react";
import type { KeyboardEvent } from "react";

export interface ChatReplyBarProps {
  /**
   * Who wrote the message the next one replies to.
   */
  author: string;
  /**
   * Whether the reply pings them; absent when there is nobody to ping.
   */
  ping?: boolean;
  onPing: (ping: boolean) => void;
  onCancel: () => void;
}

/**
 * The top of the composer while the next message is a reply (#Q5991): who
 * it answers, the ping's switch, and the way out.
 */
const ChatReplyBar = (props: ChatReplyBarProps) => {
  const { tr } = useI18n();
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    props.onCancel();
  };
  return (
    <div
      data-testid="chat-reply-bar"
      className="bg-muted text-muted-foreground flex items-center gap-2 rounded-t-[15px] border-b py-1 pr-1.5 pl-3.5 text-xs"
    >
      <Reply className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">
        {tr("chat.reply.to")}{" "}
        <span className="text-foreground font-medium">{props.author}</span>
      </span>
      {props.ping !== undefined && (
        <button
          type="button"
          role="switch"
          aria-checked={props.ping}
          aria-label={tr("chat.reply.ping", { args: [props.author] })}
          title={tr("chat.reply.ping", { args: [props.author] })}
          data-testid="chat-reply-ping"
          onClick={() => props.onPing(!props.ping)}
          onKeyDown={onKeyDown}
          className={cn(
            "hover:bg-hover-weak shrink-0 rounded-md px-1.5 py-1 font-medium",
            props.ping && "text-blue-700 dark:text-blue-300",
          )}
        >
          @ {tr(props.ping ? "chat.reply.ping.on" : "chat.reply.ping.off")}
        </button>
      )}
      <Button
        type="button"
        variant="minimal"
        size="icon-sm"
        aria-label={tr("chat.reply.cancel")}
        data-testid="chat-reply-cancel"
        onClick={props.onCancel}
        onKeyDown={onKeyDown}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
};

export default ChatReplyBar;
