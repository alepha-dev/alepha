import { FileImage, cn } from "@alepha/ui";
import {
  AgentAvatar,
  LoreLogo,
  projectInitials,
  projectMonogramColor,
} from "@lore/core/web";
import { SquareTerminal } from "lucide-react";

export interface ChatAgentAvatarProps {
  /**
   * The agent's name, whose initials are drawn when it has no picture.
   */
  name: string;
  /**
   * Its picture, a file of the `chat-agent-avatars` bucket.
   */
  avatarId?: string;
  /**
   * Built-in project bot: `true` / `"lore"` draws the Lore companion;
   * `"job"` draws the `SquareTerminal` worker icon (#E236, #Q5597).
   */
  builtin?: boolean | "lore" | "job";
  /**
   * Size and shape: `size-[30px]` by default.
   */
  className?: string;
}

/**
 * A chat agent's picture (#E170, #Q4198): its uploaded avatar, or its
 * initials on a colour of its own when it has none or it fails to load.
 * Served from the authenticated file route: an agent's picture is read with
 * `chat:read`.
 *
 * The built-in `@lore` uses the default `LoreLogo` (light/dark PNG, #Q5621)
 * as decoration beside the name the row prints, so it is hidden from
 * assistive technology.
 */
const ChatAgentAvatar = (props: ChatAgentAvatarProps) => {
  const box = cn(
    "@container flex shrink-0 items-center justify-center overflow-hidden rounded-[9px]",
    props.className ?? "size-[30px]",
  );
  if (props.builtin === "job") {
    return (
      <span
        aria-hidden
        className={cn(box, "bg-muted text-foreground border-border border")}
        data-testid="chat-agent-avatar"
        data-builtin="job"
      >
        <SquareTerminal className="size-[62%]" aria-hidden="true" />
      </span>
    );
  }
  if (props.builtin) {
    return (
      <span
        aria-hidden
        className={cn(
          "relative inline-flex shrink-0 items-center justify-center",
          props.className ?? "size-[30px]",
        )}
        data-testid="chat-agent-avatar"
        data-builtin
      >
        <LoreLogo className="size-full object-contain" />
      </span>
    );
  }
  if (!props.name) {
    // Core's agent avatar, the robot every agent with no icon of its own is
    // drawn as, a quest's agent assignee included (#Q4353).
    return (
      <span className="contents" data-testid="chat-agent-avatar">
        <AgentAvatar className={props.className ?? "size-[30px]"} />
      </span>
    );
  }
  return (
    <span className={box} data-testid="chat-agent-avatar">
      <FileImage
        id={props.avatarId}
        alt=""
        className="size-full object-cover"
        fallback={
          <span
            aria-hidden
            data-testid="chat-agent-initials"
            className={cn(
              "flex size-full items-center justify-center text-[42cqw] leading-none font-semibold select-none",
              projectMonogramColor(props.name),
            )}
          >
            {projectInitials(props.name)}
          </span>
        }
      />
    </span>
  );
};

export default ChatAgentAvatar;
