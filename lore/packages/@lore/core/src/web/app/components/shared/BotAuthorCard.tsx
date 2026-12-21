import { Badge, cn, Popover, PopoverContent, PopoverTrigger } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { SquareArrowOutUpRight } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { SignedBot } from "../../../../api/schemas/signedBotSchema.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import BotAvatar from "./BotAvatar.tsx";

export interface BotAuthorCardProps {
  /**
   * The bot that made the write, as the server answered it.
   */
  bot: SignedBot;
  /**
   * The name of the member whose rights it used.
   */
  member?: string;
  /**
   * Optional contextual line under "for <member>".
   */
  detail?: ReactNode;
  /**
   * Trigger content (its sprite, its name, or both).
   */
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  triggerClassName?: string;
  /**
   * True when `children` has no visible text: adds the bot's name for
   * assistive technology.
   */
  iconOnly?: boolean;
  triggerTestId?: string;
  /**
   * Keep clicks on the trigger and in the card from reaching a clickable row.
   */
  stopPropagation?: boolean;
}

/**
 * The card of a bot that made a write (#E251), in the shape of
 * `ProjectUserCard`: its sprite and name, the member it worked for, and a
 * link to the session it worked in. The link shows when the server answered
 * a `jobId`: this decides nothing about rights.
 */
export const BotAuthorCard = (props: BotAuthorCardProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState(false);

  const { bot, member } = props;
  const label = [
    bot.name,
    member ? tr("bot.author.for", { args: [member] }) : undefined,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-testid={props.triggerTestId ?? "bot-author-trigger"}
            onClick={(event) => {
              if (props.stopPropagation) event.stopPropagation();
            }}
            className={cn(
              "focus-visible:ring-ring/50 inline-flex cursor-pointer items-center rounded-sm text-left outline-none focus-visible:ring-[3px]",
              // Alone in a cell, a sprite has no text baseline to sit on.
              props.iconOnly && "align-middle",
              props.triggerClassName,
            )}
          />
        }
      >
        {props.children}
        {props.iconOnly && <span className="sr-only">{label}</span>}
      </PopoverTrigger>
      <PopoverContent
        side={props.side ?? "bottom"}
        align={props.align ?? "start"}
        className="w-72 gap-0 p-0"
        data-testid="bot-author-card"
        onClick={
          props.stopPropagation ? (event) => event.stopPropagation() : undefined
        }
      >
        <div className="flex items-start gap-3 p-3.5">
          <BotAvatar name={bot.name} sprite={bot.sprite} className="size-11" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                className="truncate text-sm font-semibold"
                data-testid="bot-author-card-name"
              >
                {bot.name}
              </span>
              <Badge
                variant="tint"
                tone="neutral"
                className="shrink-0 px-1.5 py-0 text-[10px] leading-4 font-normal"
              >
                {tr("bot.author.tag")}
              </Badge>
            </span>
            {member && (
              <span
                className="text-muted-foreground truncate text-xs"
                data-testid="bot-author-card-for"
              >
                {tr("bot.author.for", { args: [member] })}
              </span>
            )}
            {props.detail && (
              <span className="text-muted-foreground/80 mt-0.5 truncate text-[11px]">
                {props.detail}
              </span>
            )}
          </div>
        </div>
        {bot.jobId && project?.slug && (
          <div className="border-border border-t px-3.5 py-2.5">
            <Link
              href={`/${project.slug}/jobs/${bot.jobId}`}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-xs hover:underline"
              data-testid="bot-author-card-session"
              onClick={() => setOpen(false)}
            >
              <SquareArrowOutUpRight className="size-3.5" aria-hidden />
              {tr("bot.author.session")}
            </Link>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};
