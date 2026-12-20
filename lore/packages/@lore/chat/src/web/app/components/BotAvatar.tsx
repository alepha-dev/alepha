import { FileImage, cn } from "@alepha/ui";
import type { BuiltinBotTone } from "@lore/core/schemas";
import {
  AgentAvatar,
  LoreLogo,
  projectInitials,
  projectMonogramColor,
} from "@lore/core/web";

import { BotIcons } from "../helpers/botIcons.ts";

export interface BotAvatarProps {
  /**
   * The agent's name, whose initials are drawn when it has no picture.
   */
  name: string;
  /**
   * Its picture, a file of the `chat-agent-avatars` bucket.
   */
  avatarId?: string;
  /**
   * A built-in bot, by handle (#E240): `true` / `"lore"` draws the Lore
   * companion; `"job"` the grey `SquareTerminal` tile (#E236, #Q5597); any
   * other handle the tile of its `icon` and `tone`.
   */
  builtin?: boolean | string;
  /**
   * A built-in's lucide icon name (`square-terminal`), from the bot list.
   */
  icon?: string;
  /**
   * The colour of a built-in's tile: `muted` (`@job`'s grey) by default.
   */
  tone?: BuiltinBotTone;
  /**
   * Size and shape: `size-[30px]` by default.
   */
  className?: string;
}

/**
 * A bot's picture (#E170, #Q4198): its uploaded avatar, or its
 * initials on a colour of its own when it has none or it fails to load.
 * Served from the authenticated file route: an agent's picture is read with
 * `chat:read`.
 *
 * The built-in `@lore` uses the default `LoreLogo` (light/dark PNG, #Q5621)
 * as decoration beside the name the row prints, so it is hidden from
 * assistive technology. Every other built-in (#E240) is its lucide icon on a
 * tile, `@job`'s a `SquareTerminal` on a muted one.
 */
const BotAvatar = (props: BotAvatarProps) => {
  const box = cn(
    "@container flex shrink-0 items-center justify-center overflow-hidden rounded-[9px]",
    props.className ?? "size-[30px]",
  );
  if (typeof props.builtin === "string" && props.builtin !== "lore") {
    const Icon = BotIcons.icon(
      props.icon ?? (props.builtin === "job" ? "square-terminal" : undefined),
    );
    return (
      <span
        aria-hidden
        className={cn(box, BotIcons.tile(props.tone))}
        data-testid="bot-avatar"
        data-builtin={props.builtin}
      >
        <Icon className="size-[62%]" aria-hidden="true" />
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
        data-testid="bot-avatar"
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
      <span className="contents" data-testid="bot-avatar">
        <AgentAvatar className={props.className ?? "size-[30px]"} />
      </span>
    );
  }
  return (
    <span className={box} data-testid="bot-avatar">
      <FileImage
        id={props.avatarId}
        alt=""
        className="size-full object-cover"
        fallback={
          <span
            aria-hidden
            data-testid="bot-initials"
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

export default BotAvatar;
