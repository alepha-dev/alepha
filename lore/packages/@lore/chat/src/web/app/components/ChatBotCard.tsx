import {
  Badge,
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@alepha/ui";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { BookOpen, Settings2 } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { ChatAgentResource } from "../../../schemas/index.ts";
import ChatAgentAvatar from "./ChatAgentAvatar.tsx";
import ChatAgentMark from "./ChatAgentMark.tsx";

export interface ChatBotCardProps {
  /**
   * Display name shown in the card header.
   */
  name: string;
  /**
   * Bot handle without `@`, e.g. `lore` or `reviewer`.
   */
  handle?: string;
  /**
   * Uploaded avatar file id, when set.
   */
  avatarId?: string;
  /**
   * True for the built-in `@lore` bot.
   */
  builtin?: boolean;
  /**
   * Full bot record from `["chat-agents", projectId]`, when loaded.
   */
  agent?: ChatAgentResource;
  /**
   * Trigger content (avatar, name, or both).
   */
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  triggerClassName?: string;
  triggerAriaLabel?: string;
  /**
   * True when `children` has no visible text label (e.g. an avatar-only
   * trigger): adds a visually hidden label inside the button.
   */
  iconOnly?: boolean;
  triggerTestId?: string;
}

/**
 * Standard click-triggered bot profile card popover (#Q5616), sharing the card
 * layout of `ProjectUserCard` for built-in `@lore` and custom project bots.
 */
const ChatBotCard = (props: ChatBotCardProps) => {
  const { tr } = useI18n();
  // Navigates to `@lore/remember`'s folio page (`/folios/:shortId`) as well as
  // this package's `projectSettingsBots`, so the router is untyped here.
  const router = useRouter<any>();
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState(false);

  const agent = props.agent;
  const builtin = props.builtin ?? agent?.builtin ?? false;
  const name = agent?.name ?? props.name;
  const handle =
    agent?.handle ?? props.handle ?? (builtin ? "lore" : undefined);
  const avatarId = agent?.avatarId ?? props.avatarId;
  const accountLabel = agent?.agentAccountName ?? agent?.agent;
  const sourceLabel =
    agent?.source === "read"
      ? tr("chat.bots.source.read")
      : agent?.source === "none"
        ? tr("chat.bots.source.none")
        : undefined;
  const toolsLabel = agent
    ? agent.tools && agent.tools.length > 0
      ? agent.tools.length === 1
        ? tr("chat.botCard.toolsCountOne")
        : tr("chat.botCard.toolsCount", { args: [String(agent.tools.length)] })
      : tr("chat.botCard.toolsAll")
    : undefined;
  const canManageBots = !!project && canInProject(project, "chat:agent");
  const memoryShortId = agent?.memoryFolioShortId;
  const defaultLabel = [name, handle ? `@${handle}` : undefined]
    .filter(Boolean)
    .join(", ");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-testid={props.triggerTestId ?? "chat-bot-trigger"}
            className={cn(
              "focus-visible:ring-ring/50 inline-flex cursor-pointer items-center rounded-sm text-left outline-none focus-visible:ring-[3px]",
              props.triggerClassName,
            )}
          />
        }
      >
        {props.children}
        {props.iconOnly && (
          <span className="sr-only">
            {props.triggerAriaLabel ?? defaultLabel}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        side={props.side ?? "bottom"}
        align={props.align ?? "start"}
        className="w-72 gap-0 p-0"
        data-testid="chat-bot-card"
      >
        <div className="flex items-start gap-3 p-3.5">
          <ChatAgentAvatar
            name={name}
            avatarId={avatarId}
            builtin={builtin}
            className="size-11"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                className="truncate text-sm font-semibold"
                data-testid="chat-bot-card-name"
              >
                {name}
              </span>
              <ChatAgentMark />
              {builtin && (
                <Badge
                  variant="tint"
                  tone="neutral"
                  className="shrink-0 px-1.5 py-0 text-[10px] leading-4 font-normal"
                  data-testid="chat-bot-card-builtin"
                >
                  {tr("chat.bots.filter.kind.builtin")}
                </Badge>
              )}
            </span>
            {handle && (
              <span
                className="text-muted-foreground truncate text-xs"
                data-testid="chat-bot-card-handle"
              >
                @{handle}
              </span>
            )}
            {(agent?.model || accountLabel || sourceLabel || toolsLabel) && (
              <dl
                className="text-muted-foreground mt-1.5 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 text-[11px]"
                data-testid="chat-bot-card-meta"
              >
                {agent?.model && (
                  <>
                    <dt className="text-muted-foreground/70">
                      {tr("chat.bots.table.model")}
                    </dt>
                    <dd className="text-foreground/90 truncate font-mono">
                      {agent.model}
                    </dd>
                  </>
                )}
                {accountLabel && (
                  <>
                    <dt className="text-muted-foreground/70">
                      {tr("chat.bots.table.account")}
                    </dt>
                    <dd className="text-foreground/90 truncate">
                      {accountLabel}
                    </dd>
                  </>
                )}
                {sourceLabel && (
                  <>
                    <dt className="text-muted-foreground/70">
                      {tr("chat.bots.table.source")}
                    </dt>
                    <dd className="text-foreground/90 truncate">
                      {sourceLabel}
                    </dd>
                  </>
                )}
                {toolsLabel && (
                  <>
                    <dt className="text-muted-foreground/70">
                      {tr("chat.bots.table.tools")}
                    </dt>
                    <dd className="text-foreground/90 truncate">
                      {toolsLabel}
                    </dd>
                  </>
                )}
              </dl>
            )}
          </div>
        </div>
        {(memoryShortId || canManageBots) && project && (
          <div
            className="border-border flex flex-col gap-1.5 border-t px-3.5 py-2.5 empty:hidden"
            data-testid="chat-bot-card-actions"
          >
            {memoryShortId && (
              <Button
                type="button"
                variant="minimal"
                size="sm"
                className="w-full justify-start"
                data-testid="chat-bot-card-memory"
                onClick={() => {
                  setOpen(false);
                  void router.push(
                    `/${project.slug}/folios/${memoryShortId}` as `/${string}`,
                  );
                }}
              >
                <BookOpen className="size-3.5" aria-hidden />
                {tr("chat.botCard.memory", {
                  args: [`#F${memoryShortId}`],
                })}
              </Button>
            )}
            {canManageBots && (
              <Button
                type="button"
                variant="outlined"
                size="sm"
                className="w-full"
                data-testid="chat-bot-card-manage"
                onClick={() => {
                  setOpen(false);
                  void router.push("projectSettingsBots", {
                    params: { projectSlug: project.slug },
                  });
                }}
              >
                <Settings2 className="size-3.5" aria-hidden />
                {tr("chat.botCard.manage")}
              </Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};

export default ChatBotCard;
