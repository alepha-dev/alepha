import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  UserAvatar,
  useToast,
} from "@alepha/ui";
import {
  ComposerTray,
  displayName,
  mentionHandle,
  ProjectUserCard,
  type ProjectUser,
} from "@lore/core/web";
import { ClientOnly } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  ArrowLeft,
  Bell,
  BellOff,
  Ellipsis,
  Hash,
  Lock,
  MessagesSquare,
  PanelRightOpen,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type {
  BotResource,
  ChatMessageResource,
  ChatReactionEmoji,
  ChatReplyTarget,
  ChatRoomResource,
} from "../../../schemas/index.ts";
import { epicsUnderDiscussion } from "../helpers/epicsUnderDiscussion.ts";
import { openInputCards } from "../helpers/openInputCards.ts";
import { useTappedMessage } from "../hooks/useTappedMessage.ts";
import ChatComposer, {
  type ChatMentionCandidate,
  type ChatPendingFile,
  type ChatReplyDraft,
} from "./ChatComposer.tsx";
import ChatMessageRow from "./ChatMessageRow.tsx";
import ChatTypingLine from "./ChatTypingLine.tsx";
import type { RoomListRowAction } from "./RoomListRow.tsx";

export interface ConversationProps {
  room: ChatRoomResource;
  projectId: number;
  projectSlug: string;
  me?: string;
  users: ProjectUser[];
  members: string[];
  messages: ChatMessageResource[];
  /**
   * Changes when they are read again after a lost connection.
   */
  revision?: number;
  hasMore: boolean;
  loading: boolean;
  canWrite: boolean;
  /**
   * `chat:manage`: deletes anyone's message.
   */
  canManage: boolean;
  /**
   * What the composer's `@` popup offers: who can see the room, agents
   * first.
   */
  candidates: ChatMentionCandidate[];
  /**
   * Resolves `true` when the edit was saved.
   */
  onEdit: (message: ChatMessageResource, body: string) => Promise<boolean>;
  onDelete: (message: ChatMessageResource) => Promise<void>;
  onReact: (message: ChatMessageResource, emoji: ChatReactionEmoji) => void;
  /**
   * The mentioner approves or denies the write an agent's answer waits on.
   */
  onDecide: (
    message: ChatMessageResource,
    decision: "approve" | "deny",
  ) => void;
  /**
   * The answer whose decision is being sent, if any.
   */
  deciding?: string;
  /**
   * The agents' names as the room shows them, `lore` as Lore.
   */
  agentLabels: Record<string, string>;
  /**
   * Project bots (`["bots", projectId]`), used to populate
   * metadata on clickable bot profile cards (#Q5616).
   */
  bots?: BotResource[];
  onUpload: (file: File) => Promise<ChatPendingFile | undefined>;
  /**
   * Who is typing in the room now, other than the reader.
   */
  typing: string[];
  onTyping: () => void;
  onLoadOlder: () => void;
  /**
   * Resolves `true` when the message was sent, and the composer empties.
   */
  onSend: (
    body: string,
    files: ChatPendingFile[],
    key: string,
    reply?: ChatReplyDraft,
  ) => Promise<boolean>;
  /**
   * The messages this tab sent that the server has not answered yet: drawn
   * as pending, with no actions.
   */
  sending?: ReadonlySet<string>;
  /**
   * Room actions for the toolbar's `...` menu (join, rename, archive, leave).
   */
  roomActions?: RoomListRowAction[];
  /**
   * Set when the reader blocked the other person of this direct message
   * (#Q6166): a line with Unblock stands in for the composer.
   */
  onUnblock?: () => void;
  unblocking?: boolean;
  /**
   * Opens the inspector drawer on narrow/phone viewports where `PaneRail` is
   * not mounted.
   */
  onOpenInspectorDrawer?: () => void;
  /**
   * The bell in the header: the reader's notify level for this room. Only
   * for a member; a room one has not joined notifies nothing.
   */
  onNotify?: (level: "mentions" | "muted") => void;
  /**
   * The phone layout's way back to the room list.
   */
  onBack?: () => void;
  /**
   * Message id to scroll into view when chosen from the Files inspector tab
   * (#Q5602); `roomId` scopes the jump to the active room and `nonce` allows
   * re-jumping to the same message.
   */
  scrollToMessage?: { roomId: string; id: string; nonce: number };
  /**
   * Optional plain-click interceptor for `#Q`, `#F` and `#E` links (#Q5583).
   */
  onReferenceClick?: (href: string) => boolean;
}

/**
 * The right column of the Chat page (#E161, #Q3929): the room's header,
 * its messages grouped by author, and the composer.
 */
const Conversation = (props: ConversationProps) => {
  const { tr, l } = useI18n();
  const toast = useToast();
  const isClient = useSyncExternalStore(
    subscribeHydration,
    getClientSnapshot,
    getServerSnapshot,
  );
  const { room } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const previousHeight = useRef(0);
  const previousFirst = useRef<string | undefined>(undefined);
  const pendingJump = useRef<{ id: string; loads: number } | undefined>(
    undefined,
  );
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const [highlight, setHighlight] = useState<
    { roomId: string; id: string } | undefined
  >(undefined);
  const highlightedId =
    highlight?.roomId === room.id ? highlight.id : undefined;
  // The original of a reply the reader clicked (#Q5991).
  const [quoteJump, setQuoteJump] = useState<
    { id: string; nonce: number } | undefined
  >(undefined);
  const [tapped, clearTapped] = useTappedMessage();

  // The reply being written (#Q5991). It ends with its room, and with the
  // message it answers.
  const [draft, setDraft] = useState<ChatReplyDraft | undefined>(undefined);
  const presses = useRef(0);
  const openRoom = useRef(room.id);
  openRoom.current = room.id;
  if (draft && draft.message.roomId !== room.id) setDraft(undefined);
  const reply =
    draft &&
    !props.messages.some((it) => it.id === draft.message.id && it.deletedAt)
      ? draft
      : undefined;

  const userById = useMemo(
    () => new Map(props.users.map((user) => [user.id, user])),
    [props.users],
  );
  // Agents too: `@lore` reads as a mention like a member's handle.
  const handles = useMemo(
    () => [
      ...props.users.map((user) => ({ name: mentionHandle(user) })),
      ...props.candidates
        .filter((candidate) => candidate.agent)
        .map((candidate) => ({ name: candidate.handle })),
    ],
    [props.users, props.candidates],
  );
  const mentionHandles = useMemo(() => handles.map((it) => it.name), [handles]);
  const epicNumbers = useMemo(
    () => epicsUnderDiscussion(props.messages),
    [props.messages],
  );

  // Stay at the bottom while the reader is there; keep the reader's place
  // when an older page is put above.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const first = props.messages[0]?.id;
    if (previousFirst.current && first !== previousFirst.current) {
      element.scrollTop += element.scrollHeight - previousHeight.current;
    } else if (pinned.current) {
      element.scrollTop = element.scrollHeight;
    }
    previousFirst.current = first;
    previousHeight.current = element.scrollHeight;
  }, [props.messages]);

  useEffect(() => {
    pinned.current = true;
    previousFirst.current = undefined;
    pendingJump.current = undefined;
  }, [room.id]);

  useEffect(() => {
    return () => {
      if (highlightTimer.current !== undefined) {
        clearTimeout(highlightTimer.current);
      }
    };
  }, []);

  // Jump to a specific message requested by the Files inspector tab (#Q5602),
  // paging backwards if the message is older than the currently loaded page.
  useEffect(() => {
    if (!props.scrollToMessage || props.scrollToMessage.roomId !== room.id) {
      return;
    }
    pendingJump.current = { id: props.scrollToMessage.id, loads: 0 };
  }, [
    room.id,
    props.scrollToMessage?.roomId,
    props.scrollToMessage?.id,
    props.scrollToMessage?.nonce,
  ]);

  useEffect(() => {
    if (quoteJump) pendingJump.current = { id: quoteJump.id, loads: 0 };
  }, [quoteJump]);

  useEffect(() => {
    const target = pendingJump.current;
    if (!target) return;
    const found = props.messages.some((it) => it.id === target.id);
    if (found) {
      pendingJump.current = undefined;
      pinned.current = false;
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(target.id)
          : target.id;
      const node = scroller.current?.querySelector<HTMLElement>(
        `[data-message-id="${escaped}"]`,
      );
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      const roomId = room.id;
      const targetId = target.id;
      if (highlightTimer.current !== undefined) {
        clearTimeout(highlightTimer.current);
      }
      highlightTimer.current = setTimeout(() => {
        highlightTimer.current = undefined;
        setHighlight({ roomId, id: targetId });
      }, 0);
      return;
    }
    if (props.loading) return;
    if (props.hasMore && target.loads < 10) {
      target.loads += 1;
      props.onLoadOlder();
    } else {
      pendingJump.current = undefined;
      toast.info(tr("chat.reply.tooFar"));
    }
  }, [
    quoteJump,
    room.id,
    props.messages,
    props.hasMore,
    props.loading,
    props.onLoadOlder,
    props.scrollToMessage?.roomId,
    props.scrollToMessage?.id,
    props.scrollToMessage?.nonce,
  ]);

  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(undefined), 2000);
    return () => clearTimeout(timer);
  }, [highlight]);

  // Still at the bottom when the list's box or its content changes size: the
  // bar growing with a long draft, an image arriving after its message.
  useEffect(() => {
    const element = scroller.current;
    const content = log.current;
    if (!element || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  // Older pages load when the top of the list comes into view.
  useEffect(() => {
    const sentinel = top.current;
    if (
      !sentinel ||
      !props.hasMore ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) props.onLoadOlder();
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [props.hasMore, props.onLoadOlder]);

  // A project agent is named by its row, read on the server, so a renamed
  // or deleted agent's answers show its current name (#Q4198).
  const authorOf = (message: ChatMessageResource | ChatReplyTarget): string =>
    message.agentName ||
    (message.agent && (props.agentLabels[message.agent] ?? message.agent)) ||
    (message.authorId
      ? displayName(
          userById.get(message.authorId),
          tr("chat.message.removedMember"),
        )
      : tr("chat.message.removedMember"));

  const inputCards = useMemo(
    () => openInputCards(props.messages, props.me, authorOf),
    // `authorOf` reads the labels and the members.
    [props.messages, props.me, props.agentLabels, userById],
  );

  /**
   * Whether a reply to `message` has somebody to ping, as the server
   * decides it: a bot the reader may mention, or another member who sees the
   * room, except in a direct message, where every message is for them.
   */
  const canPing = (message: ChatMessageResource): boolean => {
    if (message.agent) {
      const bot = props.bots?.find((it) =>
        message.agentId ? it.id === message.agentId : it.builtin,
      );
      return props.candidates.some(
        (it) => it.agent && it.handle === (bot?.handle ?? message.agent),
      );
    }
    const author = message.authorId;
    if (!author || author === props.me || room.direct) return false;
    return room.private ? props.members.includes(author) : userById.has(author);
  };

  const jumpTo = (id: string) =>
    setQuoteJump((last) => ({ id, nonce: (last?.nonce ?? 0) + 1 }));

  const startReply = (message: ChatMessageResource) => {
    presses.current += 1;
    clearTapped();
    setDraft({
      message,
      press: presses.current,
      ...(canPing(message) ? { ping: true } : {}),
    });
  };

  const rows: ReactNode[] = [];
  let previousDay: string | undefined;
  const shown = shownMessages(props.messages);
  shown.forEach((message, index) => {
    const previous = shown[index - 1];
    const currentDay = messageDayKey(message.createdAt, isClient);
    const sameDay = !!previous && previousDay === currentDay;
    if (!sameDay) {
      rows.push(
        <li
          key={`day-${currentDay}-${message.id}`}
          data-testid="chat-day-divider"
          data-day={currentDay}
          className="my-3 flex items-center gap-3 px-3.5 select-none first:mt-1"
        >
          <span className="bg-border/70 h-px flex-1" aria-hidden="true" />
          <ClientOnly
            fallback={
              <span className="text-muted-foreground shrink-0 text-[11px] font-medium">
                {l(message.createdAt, { date: "D MMMM YYYY", timezone: "UTC" })}
              </span>
            }
          >
            <span className="text-muted-foreground shrink-0 text-[11px] font-medium">
              {l(message.createdAt, { date: "D MMMM YYYY" })}
            </span>
          </ClientOnly>
          <span className="bg-border/70 h-px flex-1" aria-hidden="true" />
        </li>,
      );
    }
    previousDay = currentDay;
    const continued =
      sameDay &&
      !!previous &&
      !previous.deletedAt &&
      !message.deletedAt &&
      !message.replyTo &&
      (previous.authorId ?? previous.agentId ?? previous.agent) ===
        (message.authorId ?? message.agentId ?? message.agent);
    const own = !!props.me && message.authorId === props.me;
    const pending = !!props.sending?.has(message.id);
    const botAgent = message.agent
      ? props.bots?.find((candidate) =>
          message.agentId
            ? candidate.id === message.agentId
            : candidate.builtin || candidate.handle === message.agent,
        )
      : undefined;
    rows.push(
      <ChatMessageRow
        key={message.id}
        message={message}
        revision={props.revision}
        pending={pending}
        author={authorOf(message)}
        user={message.authorId ? userById.get(message.authorId) : undefined}
        botAgent={botAgent}
        continued={continued}
        mentionsMe={!!props.me && message.mentions.includes(props.me)}
        highlighted={highlightedId === message.id}
        projectId={props.projectId}
        projectSlug={props.projectSlug}
        handles={handles}
        canEdit={own && props.canWrite && !room.archivedAt}
        canDelete={own || props.canManage}
        canReport={!own && !message.wake}
        onEdit={(body) => props.onEdit(message, body)}
        onDelete={() => props.onDelete(message)}
        me={props.me}
        agent={
          message.agentRun
            ? {
                mentioner: displayName(
                  userById.get(message.agentRun.mentionerId),
                  tr("chat.message.removedMember"),
                ),
                deciding: props.deciding === message.id,
                onDecide: (decision) => props.onDecide(message, decision),
              }
            : undefined
        }
        nameOf={(userId) =>
          displayName(userById.get(userId), tr("chat.message.removedMember"))
        }
        onReact={
          props.canWrite && !room.archivedAt
            ? (emoji) => props.onReact(message, emoji)
            : undefined
        }
        onReply={
          props.canWrite && !room.archivedAt
            ? () => startReply(message)
            : undefined
        }
        repliedTo={
          message.replyTo
            ? {
                author: authorOf(message.replyTo),
                user: message.replyTo.authorId
                  ? userById.get(message.replyTo.authorId)
                  : undefined,
                onJump: () => jumpTo(message.replyTo!.id),
              }
            : undefined
        }
        tapped={tapped === message.id}
        onReferenceClick={props.onReferenceClick}
      />,
    );
  });

  const roomActions = props.roomActions ?? [];
  const directUser = room.direct ? userById.get(room.direct.userId) : undefined;
  const directName = room.direct
    ? displayName(
        directUser,
        room.direct.handle ?? tr("chat.message.removedMember"),
      )
    : undefined;
  const roomTitle = directName ?? room.name;

  return (
    <section
      aria-label={roomTitle}
      className="bg-background flex h-full min-h-0 flex-1 flex-col"
      data-testid="chat-conversation"
    >
      {/* 44 px toolbar row matching FolioModeToolbar and PaneTabs (#Q5578). */}
      <header className="border-border flex h-11 shrink-0 items-center gap-2 border-b px-3">
        {props.onBack && (
          <Button
            variant="minimal"
            size="icon-sm"
            aria-label={tr("chat.rooms.back")}
            onClick={props.onBack}
          >
            <ArrowLeft className="size-3.5" />
          </Button>
        )}
        <h2
          className="flex min-w-0 items-center gap-1.5 text-sm font-semibold"
          data-testid="chat-room-title"
        >
          {room.direct ? (
            <ProjectUserCard
              user={directUser}
              triggerClassName="flex min-w-0 items-center gap-1.5 hover:underline"
              fallback={
                <>
                  <UserAvatar
                    public
                    user={directUser}
                    alt=""
                    className="size-5 shrink-0"
                  />
                  <span className="truncate">{directName}</span>
                </>
              }
            >
              <UserAvatar
                public
                user={directUser}
                alt=""
                className="size-5 shrink-0"
              />
              <span className="truncate">{directName}</span>
            </ProjectUserCard>
          ) : (
            <>
              <Hash className="text-muted-foreground size-3.5 shrink-0" />
              <span className="truncate">{room.name}</span>
              {room.private && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        className="text-muted-foreground flex shrink-0"
                        aria-label={tr("chat.room.private")}
                      />
                    }
                  >
                    <Lock className="size-3" />
                  </TooltipTrigger>
                  <TooltipContent>{tr("chat.room.private")}</TooltipContent>
                </Tooltip>
              )}
            </>
          )}
        </h2>
        <div className="flex-1" />
        {props.onNotify && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="minimal"
                  size="icon-sm"
                  aria-label={tr("chat.room.notify.bell")}
                  data-testid="chat-room-notify"
                />
              }
            >
              {room.notifyLevel === "muted" ? (
                <BellOff className="size-3.5" />
              ) : (
                <Bell className="size-3.5" />
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuRadioGroup
                value={room.notifyLevel ?? "mentions"}
                onValueChange={(value) => {
                  if (value === "mentions" || value === "muted")
                    props.onNotify?.(value);
                }}
              >
                <DropdownMenuLabel>{tr("chat.room.notify")}</DropdownMenuLabel>
                <DropdownMenuRadioItem value="mentions">
                  {tr("chat.room.notify.mentions")}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="muted">
                  {tr("chat.room.notify.muted")}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {roomActions.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="minimal"
                  size="icon-sm"
                  aria-label={tr("chat.rooms.actions", { args: [roomTitle] })}
                  data-testid="chat-room-menu"
                />
              }
            >
              <Ellipsis className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {roomActions.map((action) => (
                <DropdownMenuItem
                  key={action.key}
                  variant={action.destructive ? "destructive" : "default"}
                  disabled={action.disabled}
                  onClick={action.onSelect}
                >
                  {action.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {props.onOpenInspectorDrawer && (
          <Button
            variant="minimal"
            size="icon-sm"
            aria-label={tr("chat.room.panel.open")}
            data-testid="chat-inspector-drawer-toggle"
            onClick={props.onOpenInspectorDrawer}
          >
            <PanelRightOpen className="size-3.5" />
          </Button>
        )}
      </header>
      <div
        ref={scroller}
        data-testid="chat-scroller"
        className="relative flex min-h-0 flex-1 flex-col overflow-y-auto pt-3 pb-1"
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current =
            element.scrollHeight - element.scrollTop - element.clientHeight <
            48;
        }}
      >
        <div ref={top} />
        {props.hasMore && (
          <p className="text-muted-foreground py-2 text-center text-xs">
            {tr("chat.message.older")}
          </p>
        )}
        {/* Centred in the room, icon over text, as the page's own "no
            such room" state is. */}
        {shown.length === 0 && !props.loading && (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-8 text-center"
            data-testid="chat-room-empty"
          >
            <MessagesSquare className="text-muted-foreground size-8" />
            <p className="text-muted-foreground max-w-md text-sm">
              {tr("chat.room.empty")}
            </p>
          </div>
        )}
        {/* A log: a screen reader announces each new message politely. */}
        <div
          ref={log}
          role="log"
          aria-label={tr("chat.room.messages")}
          className="mt-auto"
        >
          <ul>{rows}</ul>
        </div>
      </div>
      {/* Above the bar, as on Discord: who is typing. */}
      <ChatTypingLine
        names={
          props.onUnblock
            ? []
            : props.typing.map((id) => displayName(userById.get(id)))
        }
      />
      {/* No band: the composer's box floats over the messages, raised on
          `bg-muted`, as on Discord. The space under the box equals the space
          beside it. */}
      <div className="shrink-0 pb-3.5" data-testid="chat-composer-band">
        {room.archivedAt ? (
          <p className="text-muted-foreground bg-muted mx-3.5 rounded-lg border p-3 text-center text-sm">
            {room.direct
              ? tr("chat.direct.archivedNotice")
              : tr("chat.room.archivedNotice")}
          </p>
        ) : props.onUnblock ? (
          <div
            className="text-muted-foreground bg-muted mx-3.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-lg border p-3 text-center text-sm"
            data-testid="chat-blocked-notice"
          >
            {tr("chat.direct.blockedNotice", { args: [roomTitle] })}
            <Button
              type="button"
              variant="outlined"
              size="sm"
              loading={props.unblocking}
              onClick={props.onUnblock}
            >
              {tr("block.undo")}
            </Button>
          </div>
        ) : props.canWrite ? (
          <>
            {/* What waits for the reader docks above the box: the cards a bot
                asked them (#E249), then the open review questions of an epic
                the last bot answer names (#Q5880). */}
            <ComposerTray
              className="mx-3.5 mb-2"
              context={{
                projectId: props.projectId,
                projectSlug: props.projectSlug,
                roomId: room.id,
                epicNumbers,
                cards: inputCards,
                send: (text) =>
                  void props.onSend(text, [], crypto.randomUUID()),
              }}
            />
            <ChatComposer
              room={room}
              directName={directName}
              candidates={props.candidates}
              mentionHandles={mentionHandles}
              onSend={props.onSend}
              reply={reply}
              replyAuthor={reply && authorOf(reply.message)}
              onReplyChange={(next) => {
                // A send that failed after its room was left gives back
                // nothing to answer here.
                if (next && next.message.roomId !== openRoom.current) return;
                setDraft(next);
              }}
              onUpload={props.onUpload}
              onTyping={props.onTyping}
            />
          </>
        ) : (
          <p className="text-muted-foreground bg-muted mx-3.5 rounded-lg border p-3 text-center text-sm">
            {tr("chat.room.readOnly")}
          </p>
        )}
      </div>
    </section>
  );
};

export default Conversation;

const subscribeHydration = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

/**
 * The messages the room shows (#Q5894). A deleted message is a gap nobody
 * needs to see, unless the next message still standing is a bot's answer to
 * its author: that answer would read as orphaned without its tombstone.
 */
export const shownMessages = (
  messages: ChatMessageResource[],
): ChatMessageResource[] =>
  messages.filter((message, index) => {
    if (!message.deletedAt) return true;
    if (!message.authorId) return false;
    const next = messages.slice(index + 1).find((it) => !it.deletedAt);
    return next?.agentRun?.mentionerId === message.authorId;
  });

const messageDayKey = (iso: string, local: boolean): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (!local) {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
