import { cn } from "@alepha/ui";

import { BotSprites } from "../../../../schemas/BotSprites.ts";
import BotSprite from "./BotSprite.tsx";

export interface BotAvatarProps {
  /**
   * The bot's name: its sprite is hashed from it when none is known.
   */
  name?: string;
  /**
   * Its sprite, as the bot list and messages answer it (#Q5811).
   */
  sprite?: string;
  /**
   * A built-in bot, by handle (#E240): `true` is `@lore`. Draws the
   * built-in's own sprite when no `sprite` is given.
   */
  builtin?: boolean | string;
  /**
   * Size: `size-[30px]` by default.
   */
  className?: string;
}

/**
 * A bot's picture (#E170, #Q5811): its pixel sprite, for every bot, the
 * built-in `@lore` and `@runner` included. A project bot draws the gallery
 * sprite it picked; a built-in its own. There is no uploaded picture.
 */
const BotAvatar = (props: BotAvatarProps) => {
  const handle =
    props.builtin === true
      ? "lore"
      : typeof props.builtin === "string"
        ? props.builtin
        : undefined;
  const sprite =
    props.sprite ??
    (handle && Object.hasOwn(BotSprites.BUILTIN, handle)
      ? handle
      : BotSprites.fromSeed(handle ?? props.name ?? ""));
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0", props.className ?? "size-[30px]")}
      data-testid="bot-avatar"
      data-builtin={handle}
    >
      <BotSprite sprite={sprite} className="size-full" />
    </span>
  );
};

export default BotAvatar;
