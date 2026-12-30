import {
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
  useDialog,
  UserAvatar,
} from "@alepha/ui";
import { AiChatStreamedText, useStreamReveal } from "@alepha/ui/ai";
import {
  BotAvatar,
  DiscussionAttachments,
  LoreViewer,
  type ProjectUser,
  ProjectUserCard,
  ReportButton,
} from "@lore/core/web";
import { ClientOnly } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Pencil, Reply, SmilePlus, Trash2 } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import type {
  BotResource,
  ChatMessageResource,
  ChatReactionEmoji,
} from "../../../schemas/index.ts";
import { chatMarkdown } from "../helpers/chatMarkdown.ts";
import BotAnswer from "./BotAnswer.tsx";
import BotCard from "./BotCard.tsx";
import BotMark from "./BotMark.tsx";
import ChatReplyLine from "./ChatReplyLine.tsx";

export interface ChatMessageRowProps {
  message: ChatMessageResource;
  /**
   * Sent by this tab, not answered yet (#Q4112): dimmed, with no actions.
   */
  pending?: boolean;
  author: string;
  user?: ProjectUser;
  /**
   * Full bot record for agent messages, when loaded (#Q5616).
   */
  botAgent?: BotResource;
  /**
   * The previous message has the same author and is recent: no header.
   */
  continued: boolean;
  /**
   * The message mentions the reader: highlighted.
   */
  mentionsMe: boolean;
  projectId: number;
  projectSlug: string;
  handles: Array<{ name: string }>;
  canEdit: boolean;
  canDelete: boolean;
  /**
   * Changes when the room is read again after a lost connection.
   */
  revision?: number;
  /**
   * Somebody else wrote it, or a bot: the reader may report it to the admins.
   */
  canReport?: boolean;
  /**
   * Resolves `true` when the edit was saved, and the editor closes.
   */
  onEdit: (body: string) => Promise<boolean>;
  onDelete: () => Promise<void>;
  /**
   * The reader, whose own reactions are pressed.
   */
  me?: string;
  /**
   * The name of a member who reacted, for the reaction's tooltip.
   */
  nameOf: (userId: string) => string;
  /**
   * Toggles the reader's emoji, absent when they may not react.
   */
  onReact?: (emoji: ChatReactionEmoji) => void;
  /**
   * Starts a reply to it, absent when the reader may not write (#Q5991).
   */
  onReply?: () => void;
  /**
   * Who wrote the message this one replies to, and the way to it.
   */
  repliedTo?: { author: string; user?: ProjectUser; onJump: () => void };
  /**
   * The bar shows without a hover: the message was tapped.
   */
  tapped?: boolean;
  /**
   * An agent's answer: who asked it, and the decision on a paused write.
   */
  agent?: {
    mentioner: string;
    deciding: boolean;
    onDecide: (decision: "approve" | "deny") => void;
  };
  /**
   * Temporarily highlighted when jumped to from the Files inspector tab (#Q5602).
   */
  highlighted?: boolean;
  /**
   * Optional plain-click interceptor for `#Q`, `#F` and `#E` links (#Q5583).
   */
  onReferenceClick?: (href: string) => boolean;
}

/**
 * The fixed set a member reacts with: no custom emoji.
 */
const EMOJI: ChatReactionEmoji[] = ["👍", "❤️", "😄", "🎉", "👀", "🙏"];

/**
 * One message of the conversation (#E161, #Q3929, #Q3937): its author and
 * time unless it continues the previous one, its Markdown body, and, on a
 * message the reader may change, a menu with Edit and Delete.
 *
 * The menu's button is in the tab order and shows on hover or focus, so it
 * is reached by keyboard as well as by mouse.
 */
const ChatMessageRow = (props: ChatMessageRowProps) => {
  const { tr, l } = useI18n();
  const dialog = useDialog();
  const { message } = props;
  const utcClock = l(message.createdAt, { date: "HH:mm", timezone: "UTC" });
  const clock = l(message.createdAt, { date: "HH:mm" });
  const utcExact = `${l(message.createdAt, { date: "lll", timezone: "UTC" })} UTC`;
  const exact = l(message.createdAt, { date: "lll" });
  const utcEditedExact = message.editedAt
    ? `${l(message.editedAt, { date: "lll", timezone: "UTC" })} UTC`
    : undefined;
  const editedExact = message.editedAt
    ? l(message.editedAt, { date: "lll" })
    : undefined;
  const editedMarker = message.editedAt ? (
    <ClientOnly
      fallback={
        <span
          data-testid="chat-message-edited"
          title={utcEditedExact}
          className="text-muted-foreground text-[10px] leading-none select-none"
        >
          {tr("chat.message.edited")}
        </span>
      }
    >
      <span
        data-testid="chat-message-edited"
        title={editedExact}
        className="text-muted-foreground text-[10px] leading-none select-none"
      >
        {tr("chat.message.edited")}
      </span>
    </ClientOnly>
  ) : undefined;
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [reacting, setReacting] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const editing = draft !== undefined;
  // An agent's answer flows in as it is written (#Q4190), its end included;
  // what was there when the room opened is shown as it is.
  const reveal = useStreamReveal({
    text: message.body,
    streaming: !!message.agent && message.agentRun?.status === "running",
    revision: props.revision,
  });

  // The editor takes focus when it opens, as the menu item asked.
  useEffect(() => {
    if (editing) editor.current?.focus();
  }, [editing]);

  const save = async () => {
    const body = draft?.trim();
    if (!body || saving) return;
    setSaving(true);
    const saved = await props.onEdit(body);
    setSaving(false);
    if (saved) setDraft(undefined);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setDraft(undefined);
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void save();
    }
  };

  const remove = async () => {
    const confirmed = await dialog.confirm({
      title: tr("chat.message.delete.title"),
      description: tr("chat.message.delete.description"),
      confirmLabel: tr("chat.message.delete.confirm"),
      destructive: true,
    });
    if (confirmed) await props.onDelete();
  };

  // A bot's answer still being written changes under the report's copy.
  const canReport =
    props.canReport &&
    message.agentRun?.status !== "running" &&
    message.agentRun?.status !== "paused";
  const actions =
    !props.pending &&
    !message.deletedAt &&
    draft === undefined &&
    (props.canEdit ||
      props.canDelete ||
      canReport ||
      !!props.onReact ||
      !!props.onReply);

  return (
    <li
      data-testid="chat-message"
      data-message-id={message.id}
      data-continued={props.continued ? "true" : undefined}
      data-mentions-me={props.mentionsMe ? "true" : undefined}
      data-highlighted={props.highlighted ? "true" : undefined}
      data-pending={props.pending ? "true" : undefined}
      aria-busy={props.pending || undefined}
      className={cn(
        props.pending && "opacity-60",
        "group hover:bg-foreground/7 focus-within:bg-foreground/7 has-[[data-popup-open]]:bg-foreground/7 relative flex flex-wrap gap-x-2.5 px-3.5 py-0.5 transition-colors",
        !props.continued && "mt-2",
        props.mentionsMe &&
          "bg-amber-500/10 shadow-[inset_2px_0_0_var(--color-amber-500)]",
        // Last, so a jump shows on a message that mentions the reader too.
        props.highlighted && "bg-hover",
      )}
    >
      {message.replyTo && !message.deletedAt && (
        // A row of its own above the avatar and the words.
        <ChatReplyLine
          target={message.replyTo}
          author={props.repliedTo?.author ?? ""}
          user={props.repliedTo?.user}
          onJump={props.repliedTo?.onJump}
        />
      )}
      <div
        data-testid="chat-message-gutter"
        className={cn(
          "flex w-[34px] shrink-0 items-start justify-center",
          !props.continued && "pt-0.5",
        )}
      >
        {!props.continued ? (
          message.agent ? (
            <BotCard
              name={message.agentName ?? props.author}
              handle={props.botAgent?.handle ?? message.agent}
              sprite={message.agentSprite}
              builtin={!message.agentId}
              agent={props.botAgent}
              iconOnly
              triggerClassName="rounded-[9px]"
              triggerTestId="chat-message-bot-avatar-trigger"
            >
              <BotAvatar
                name={message.agentName ?? props.author}
                sprite={message.agentSprite}
                builtin={message.agentId ? undefined : message.agent}
              />
            </BotCard>
          ) : (
            <ProjectUserCard
              user={props.user}
              iconOnly
              triggerClassName="rounded-full"
              triggerTestId="chat-message-user-avatar-trigger"
            >
              <UserAvatar
                public
                user={props.user}
                alt=""
                className="size-[30px]"
              />
            </ProjectUserCard>
          )
        ) : (
          !props.pending && (
            <ClientOnly
              fallback={
                <time
                  dateTime={message.createdAt}
                  data-testid="chat-message-hover-time"
                  title={utcExact}
                  className="text-muted-foreground block w-full text-right text-[10px] leading-5 whitespace-nowrap tabular-nums opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
                >
                  {utcClock}
                </time>
              }
            >
              <time
                dateTime={message.createdAt}
                data-testid="chat-message-hover-time"
                title={exact}
                className="text-muted-foreground block w-full text-right text-[10px] leading-5 whitespace-nowrap tabular-nums opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
              >
                {clock}
              </time>
            </ClientOnly>
          )
        )}
      </div>
      <div className="min-w-0 flex-1">
        {!props.continued && (
          <div className="flex items-baseline gap-1.5">
            {message.agent ? (
              <BotCard
                name={message.agentName ?? props.author}
                handle={props.botAgent?.handle ?? message.agent}
                sprite={message.agentSprite}
                builtin={!message.agentId}
                agent={props.botAgent}
                triggerClassName="text-sm font-semibold hover:underline"
                triggerTestId="chat-message-bot-name-trigger"
              >
                {props.author}
              </BotCard>
            ) : (
              <ProjectUserCard
                user={props.user}
                triggerClassName="text-sm font-semibold hover:underline"
                triggerTestId="chat-message-user-name-trigger"
                fallback={
                  <span className="text-sm font-semibold">{props.author}</span>
                }
              >
                {props.author}
              </ProjectUserCard>
            )}
            {message.agent && <BotMark />}
            {props.pending ? (
              <span className="text-muted-foreground text-[11px]">
                {tr("chat.message.sending")}
              </span>
            ) : (
              <ClientOnly
                fallback={
                  <time
                    dateTime={message.createdAt}
                    data-testid="chat-message-time"
                    title={utcExact}
                    className="text-muted-foreground text-[11px] tabular-nums"
                  >
                    {utcClock}
                  </time>
                }
              >
                <time
                  dateTime={message.createdAt}
                  data-testid="chat-message-time"
                  title={exact}
                  className="text-muted-foreground text-[11px] tabular-nums"
                >
                  {clock}
                </time>
              </ClientOnly>
            )}
          </div>
        )}
        {message.agent && props.agent && !message.deletedAt && (
          <BotAnswer
            message={message}
            me={props.me}
            mentioner={props.agent.mentioner}
            deciding={props.agent.deciding}
            onDecide={props.agent.onDecide}
            part="trace"
            renderContent={(summary) => (
              <LoreViewer
                className="[&_p]:m-0"
                element={{
                  kind: "chat",
                  projectId: props.projectId,
                  projectSlug: props.projectSlug,
                  id: message.id,
                }}
                content={chatMarkdown(summary, {
                  projectSlug: props.projectSlug,
                  members: [],
                })}
                onReferenceClick={props.onReferenceClick}
              />
            )}
          />
        )}
        {message.deletedAt ? (
          <p className="text-muted-foreground text-sm italic">
            {tr("chat.message.deleted")}
          </p>
        ) : draft !== undefined ? (
          <div className="flex flex-col gap-1.5 py-1">
            <Textarea
              ref={editor}
              aria-label={tr("chat.message.edit.label")}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              enterKeyHint="done"
              className="min-h-9 resize-none"
            />
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void save()} loading={saving}>
                {tr("chat.message.edit.save")}
              </Button>
              <Button
                size="sm"
                variant="minimal"
                onClick={() => setDraft(undefined)}
              >
                {tr("chat.message.edit.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="text-sm">
            <AiChatStreamedText reveal={reveal}>
              {(body) =>
                body.trim() ? (
                  <LoreViewer
                    // A chat line, not a document: no space above the first
                    // paragraph, tighter paragraphs, the room's line height.
                    className={cn(
                      "leading-[1.45]! [&_p]:my-1.5 [&>*:has(+[data-slot='markdown-trailing-block'])]:mb-1 [&>:first-child]:mt-0 [&>:last-child]:mb-0",
                      // A mention is a pill, blue on blue, as in Slack.
                      "[&_a[href*='?mention=']]:rounded [&_a[href*='?mention=']]:bg-blue-500/15 [&_a[href*='?mention=']]:px-0.5 [&_a[href*='?mention=']]:font-medium [&_a[href*='?mention=']]:text-blue-700 [&_a[href*='?mention=']]:no-underline [&_a[href*='?mention=']]:hover:bg-blue-500/25 dark:[&_a[href*='?mention=']]:text-blue-300",
                    )}
                    element={{
                      kind: "chat",
                      projectId: props.projectId,
                      projectSlug: props.projectSlug,
                      id: message.id,
                    }}
                    content={chatMarkdown(body, {
                      projectSlug: props.projectSlug,
                      members: props.handles,
                    })}
                    trailing={editedMarker}
                    onReferenceClick={props.onReferenceClick}
                  />
                ) : null
              }
            </AiChatStreamedText>
            {/* The files, as tiles: an image zooms in the lightbox, as on a
                quest or a feedback item. */}
            {message.attachments.length > 0 && (
              <div
                className="mt-1"
                role="group"
                aria-label={tr("chat.message.files")}
              >
                <DiscussionAttachments items={message.attachments} />
              </div>
            )}
            {!message.body.trim() && editedMarker && (
              <div className="mt-0.5 leading-none">{editedMarker}</div>
            )}
          </div>
        )}
        {message.agent && props.agent && !message.deletedAt && (
          <BotAnswer
            message={message}
            me={props.me}
            mentioner={props.agent.mentioner}
            deciding={props.agent.deciding}
            onDecide={props.agent.onDecide}
            part="after"
            projectSlug={props.projectSlug}
            projectId={props.projectId}
            onReferenceClick={props.onReferenceClick}
            renderMarkdown={(markdown) => (
              <LoreViewer
                className="text-sm leading-[1.45]! [&_p]:my-1.5 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
                element={{
                  kind: "chat",
                  projectId: props.projectId,
                  projectSlug: props.projectSlug,
                  id: message.id,
                }}
                content={chatMarkdown(markdown, {
                  projectSlug: props.projectSlug,
                  members: props.handles,
                })}
                onReferenceClick={props.onReferenceClick}
              />
            )}
          />
        )}
        {!message.deletedAt && message.reactions.length > 0 && (
          <div
            className="mt-1 flex flex-wrap gap-1"
            data-testid="chat-reactions"
          >
            {message.reactions.map((reaction) => {
              const mine = !!props.me && reaction.userIds.includes(props.me);
              return (
                <button
                  key={reaction.emoji}
                  type="button"
                  aria-pressed={mine}
                  disabled={!props.onReact}
                  title={reaction.userIds.map(props.nameOf).join(", ")}
                  onClick={() =>
                    props.onReact?.(reaction.emoji as ChatReactionEmoji)
                  }
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-xs",
                    mine
                      ? "border-primary bg-primary/10"
                      : "hover:bg-hover-weak",
                  )}
                >
                  {reaction.emoji} {reaction.userIds.length}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {actions && (
        // Discord's hover bar: one floating block over the row's top edge,
        // every action one click away. Hidden, it takes no click either: on
        // a touch screen a tap would land on a button nobody sees.
        <div
          data-testid="chat-message-actions"
          className={cn(
            "bg-background absolute -top-4 right-4 z-10 flex items-center rounded-lg border p-0.5 shadow-sm",
            !props.tapped &&
              "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100",
          )}
        >
          {props.onReact && (
            <Popover open={reacting} onOpenChange={setReacting}>
              <PopoverTrigger
                render={
                  <Button
                    variant="minimal"
                    size="icon-sm"
                    aria-label={tr("chat.message.react")}
                  />
                }
              >
                <SmilePlus className="size-4" />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-auto p-1">
                {/* A row on a phone too, where the content is a sheet. */}
                <div className="flex justify-center gap-1">
                  {EMOJI.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      aria-label={emoji}
                      className="hover:bg-hover-weak rounded-md px-1.5 py-1 text-base max-md:px-3 max-md:py-2 max-md:text-2xl"
                      onClick={() => {
                        setReacting(false);
                        props.onReact?.(emoji);
                      }}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          )}
          {props.onReply && (
            <Button
              variant="minimal"
              size="icon-sm"
              aria-label={tr("chat.message.reply")}
              onClick={props.onReply}
            >
              <Reply className="size-4" />
            </Button>
          )}
          {props.canEdit && (
            <Button
              variant="minimal"
              size="icon-sm"
              aria-label={tr("chat.message.edit")}
              onClick={() => setDraft(message.body)}
            >
              <Pencil className="size-4" />
            </Button>
          )}
          {canReport && <ReportButton kind="chat-message" id={message.id} />}
          {props.canDelete && (
            <Button
              variant="minimal"
              size="icon-sm"
              intent="danger"
              aria-label={tr("chat.message.delete")}
              onClick={() => void remove()}
            >
              <Trash2 className="size-4" />
            </Button>
          )}
        </div>
      )}
    </li>
  );
};

export default ChatMessageRow;
