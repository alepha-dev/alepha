import { UserAvatar } from "@alepha/ui";
import { BotAvatar, type ProjectUser } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Image, Paperclip } from "lucide-react";

import type { ChatReplyTarget } from "../../../schemas/index.ts";

export interface ChatReplyLineProps {
  target: ChatReplyTarget;
  /**
   * The name of who wrote it, as the room shows it.
   */
  author: string;
  user?: ProjectUser;
  /**
   * Shows the original in the conversation.
   */
  onJump?: () => void;
}

/**
 * The quoted line above a reply (#Q5991), joined to the reply's avatar by a
 * curve: who wrote the original and one line of it, a click away. A deleted
 * original says so and leads nowhere.
 */
const ChatReplyLine = (props: ChatReplyLineProps) => {
  const { tr } = useI18n();
  const { target } = props;
  const FileIcon = target.file === "image" ? Image : Paperclip;
  return (
    <div
      data-testid="chat-reply-line"
      className="text-muted-foreground mb-1 flex h-6 w-full min-w-0 items-center gap-1 pr-4 text-xs"
    >
      <span
        aria-hidden="true"
        className="border-muted-foreground/40 mt-[11px] ml-4 h-[17px] w-6 shrink-0 self-start rounded-tl-md border-t-2 border-l-2"
      />
      {target.deleted ? (
        <span className="truncate pr-0.5 italic">
          {tr("chat.reply.deleted")}
        </span>
      ) : (
        <button
          type="button"
          onClick={props.onJump}
          data-testid="chat-reply-jump"
          className="hover:text-foreground flex h-6 min-w-0 items-center gap-1 rounded-sm text-left"
        >
          {target.agent ? (
            <BotAvatar
              name={target.agentName ?? props.author}
              sprite={target.agentSprite}
              builtin={target.agentId ? undefined : target.agent}
              className="size-4 rounded-[4px]"
            />
          ) : (
            <UserAvatar
              public
              user={props.user}
              alt=""
              className="size-4 shrink-0"
            />
          )}
          <span className="text-foreground/80 max-w-40 shrink-0 truncate font-medium">
            @{props.author}
          </span>
          {target.file && (
            <FileIcon
              className="size-3.5 shrink-0"
              aria-hidden="true"
              data-testid={`chat-reply-${target.file}`}
            />
          )}
          <span className="truncate">
            {target.excerpt ||
              (target.file === "image"
                ? tr("chat.reply.image")
                : target.file && tr("chat.reply.file"))}
          </span>
        </button>
      )}
    </div>
  );
};

export default ChatReplyLine;
