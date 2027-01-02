import { MemberFeedHub } from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import {
  type InfiniteQueryData,
  useClient,
  useInfiniteQuery,
  useInject,
  useQueryClient,
} from "alepha/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { ChatMessageController } from "../../../api/controllers/ChatMessageController.ts";
import {
  type ChatMessageResource,
  ChatReplyQuote,
  type ChatReplyTarget,
  type ChatServerFrame,
} from "../../../schemas/index.ts";

/**
 * One page of a room, newest first, as `listChatMessages` answers it.
 */
interface MessagePage {
  items: ChatMessageResource[];
  hasMore: boolean;
}

type MessagePages = InfiniteQueryData<MessagePage, string | undefined>;

/**
 * A change to the messages a room holds: a live frame, or the answer to
 * something this tab did.
 */
type MessageChange = (pages: MessagePage[]) => MessagePage[];

/**
 * A read of one page of the room, from its being asked for until what it
 * answered is in the cache. The newest page's covers the older ones read
 * again after it, which are written with it.
 */
interface RoomRead {
  roomId: string | undefined;
  /**
   * What changed since it started, the last change of each message by its
   * id: its answer may predate any of it. One per message, since a bot's
   * answer being written sends its whole text again and again.
   */
  changes: Map<string, MessageChange>;
  /**
   * The page as answered: once the cache holds it, this read is over.
   */
  page?: MessagePage;
}

/**
 * What the room draws, oldest first: the stored messages of every page held,
 * then this tab's pending copies of `roomId` (#Q4112).
 *
 * ⚠️ A pending copy whose key a stored message already carries
 * is left out (#Q5320). The stored message reaches the cache before the send
 * settles, by the live `message.created` frame or by the reply's `add`, in
 * either order: matched here, the copy goes in the very render its stored
 * message appears, and the room never shows the message twice.
 */
export const roomMessages = (
  pages: ReadonlyArray<{ items: ChatMessageResource[] }>,
  sending: ChatMessageResource[],
  roomId: string | undefined,
): ChatMessageResource[] => {
  const byId = new Map<string, ChatMessageResource>();
  for (const page of pages) {
    for (const message of page.items) byId.set(message.id, message);
  }
  const stored = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  const own = sending.filter((it) => it.roomId === roomId);
  if (!own.length) return stored;
  const keys = new Set(stored.map((it) => it.idempotencyKey).filter(Boolean));
  const pending = own.filter(
    (it) => !it.idempotencyKey || !keys.has(it.idempotencyKey),
  );
  return pending.length ? [...stored, ...pending] : stored;
};

/**
 * The pages with every reply to a message quoting it as it reads now
 * (#Q5991): the original was edited, finished or deleted.
 */
export const requoted = (
  pages: MessagePage[],
  target: ChatReplyTarget,
): MessagePage[] =>
  pages.map((page) =>
    page.items.some((it) => it.replyTo?.id === target.id)
      ? {
          ...page,
          items: page.items.map((it) =>
            it.replyTo?.id === target.id ? { ...it, replyTo: target } : it,
          ),
        }
      : page,
  );

/**
 * The pages with this message as it reads now: in place wherever it is held,
 * else in the newest page.
 */
const placed = (
  pages: MessagePage[],
  message: ChatMessageResource,
): MessagePage[] => {
  if (pages.some((page) => page.items.some((it) => it.id === message.id))) {
    return pages.map((page) => ({
      ...page,
      items: page.items.map((it) => (it.id === message.id ? message : it)),
    }));
  }
  const [first, ...rest] = pages;
  return first
    ? [{ ...first, items: [message, ...first.items] }, ...rest]
    : pages;
};

/**
 * Whether a message is older than every one held while the room has more to
 * load: it is on a page not loaded yet. One newer than the oldest held is
 * not: its change can come before its `message.created`.
 */
const isBeforePages = (pages: MessagePage[], messageId: string): boolean => {
  const items = pages.flatMap((page) => page.items);
  return (
    !!pages.at(-1)?.hasMore &&
    items.length > 0 &&
    items.every((it) => messageId.localeCompare(it.id) < 0)
  );
};

/**
 * The messages of the open room (#E161, #Q3929), oldest first, as the
 * conversation draws them.
 *
 * Read page by page under one key, newest page first, each next page older
 * than the last (`before` the oldest id held). A live frame for this room is
 * written into that same cache entry, so a refetch and a frame never draw
 * two versions of one message; `resync` reads the key again when the
 * feed connects late or anew, and what was sent while no socket was open is
 * read from the database, never replayed.
 *
 * ⚠️ A frame can arrive while a page is being read. The newest page's answer
 * replaces the whole entry, or is the first one (#Q6929); an older page's is
 * appended, and the frame found its message on no page held (#Q6934). What
 * changed meanwhile is kept and written again over the answer, which may have
 * been read before it.
 */
export const useRoomMessages = (projectId: number, roomId?: string) => {
  const api = useClient<ChatMessageController>();
  const queries = useQueryClient();
  const feed = useInject(MemberFeedHub);
  const dateTime = useInject(DateTimeProvider);
  const key = ["chat-messages", projectId, roomId];

  // The reads in flight, by room and by the page asked for (`before`): the
  // newest page and an older one can be read at once, and a room that was
  // left goes on asking for the pages it had.
  const reads = useRef(new Map<string, RoomRead>());
  useEffect(() => {
    for (const [id, read] of reads.current) {
      if (read.roomId !== roomId) reads.current.delete(id);
    }
  }, [roomId]);

  const query = useInfiniteQuery<MessagePage, string | undefined>(
    {
      key,
      enabled: !!roomId,
      handler: async (_context, before) => {
        const read: RoomRead = { roomId, changes: new Map() };
        reads.current.set(`${roomId}:${before ?? ""}`, read);
        const page = await api.listChatMessages({
          params: { projectId, roomId: roomId! },
          query: before ? { before } : {},
        });
        read.page = page;
        return page;
      },
      initialPageParam: undefined,
      getNextPageParam: (last) =>
        last.hasMore ? last.items.at(-1)?.id : undefined,
    },
    [api, projectId, roomId],
  );

  const [revision, setRevision] = useState(0);

  // What this tab sent and the server has not answered yet (#Q4112),
  // drawn after the stored messages until the answer replaces it.
  const [sending, setSending] = useState<ChatMessageResource[]>([]);

  const messages = useMemo(
    () => roomMessages(query.pages, sending, roomId),
    [query.pages, sending, roomId],
  );

  const sendingIds = useMemo(
    () => new Set(sending.map((it) => it.id)),
    [sending],
  );

  /**
   * Write what changed during the reads that just answered over their answers.
   */
  const settleReads = () => {
    const held = queries.get<MessagePages>(key);
    if (!held) return;
    const changes: MessageChange[] = [];
    for (const [id, read] of reads.current) {
      if (!read.page || !held.pages.includes(read.page)) continue;
      reads.current.delete(id);
      changes.push(...read.changes.values());
    }
    if (!changes.length) return;
    queries.setData<MessagePages>(key, {
      ...held,
      pages: changes.reduce((pages, change) => change(pages), held.pages),
    });
  };

  // Before the answer is painted, so a message already shown never blinks.
  useLayoutEffect(settleReads, [query.pages]);

  /**
   * Write into the newest page, or change a message wherever it is held.
   */
  const write = (messageId: string, change: MessageChange) => {
    settleReads();
    for (const read of reads.current.values()) {
      if (read.roomId !== roomId) continue;
      // Set anew, so it comes after what changed before it.
      read.changes.delete(messageId);
      read.changes.set(messageId, change);
    }
    const held = queries.get<MessagePages>(key);
    if (held) {
      queries.setData<MessagePages>(key, {
        ...held,
        pages: change(held.pages),
      });
    }
  };

  const add = (message: ChatMessageResource) =>
    write(message.id, (pages) =>
      requoted(placed(pages, message), ChatReplyQuote.of(message)),
    );

  /**
   * A message that changed. One of a page not loaded yet changes only the
   * replies that quote it: that page brings it, in its place (#Q6935).
   */
  const update = (message: ChatMessageResource) =>
    write(message.id, (pages) =>
      requoted(
        isBeforePages(pages, message.id) ? pages : placed(pages, message),
        ChatReplyQuote.of(message),
      ),
    );

  /**
   * Fold a live frame into what the room shows. Frames of another room or
   * project are not this hook's.
   */
  const apply = (frame: ChatServerFrame) => {
    if (!roomId || frame.projectId !== projectId || frame.roomId !== roomId) {
      return;
    }
    if (frame.type === "message.created") {
      add(frame.message);
    } else if (frame.type === "message.updated") {
      update(frame.message);
    } else if (frame.type === "message.deleted") {
      const deletedAt = dateTime.nowISOString();
      write(frame.messageId, (pages) =>
        requoted(
          pages.map((page) => ({
            ...page,
            items: page.items.map((it) =>
              it.id === frame.messageId
                ? { ...it, body: "", mentions: [], references: [], deletedAt }
                : it,
            ),
          })),
          ChatReplyQuote.deleted(frame.messageId),
        ),
      );
    }
  };

  return {
    messages,
    hasMore: query.hasMore,
    loading: query.loading || query.loadingMore,
    loadOlder: query.loadMore,
    // A hidden tab waits to be seen, through the member feed (#Q4759). In a
    // visible one the entry is kept while it is read again: dropped, it
    // blanked the room just opened when the first connection was slow
    // (#Q6933).
    resync: () => {
      setRevision((current) => current + 1);
      if (!roomId) return;
      if (document.hidden) feed.refresh(key);
      else void query.refetch();
    },
    /**
     * Changes on each `resync`: an answer it brings further shows at once,
     * instead of flowing in as one being written.
     */
    revision,
    apply,
    /**
     * A message this tab just sent, shown before its frame arrives.
     */
    add,
    /**
     * A message this tab just changed, shown before its frame arrives.
     */
    update,
    /**
     * Show a message as pending while its send is in flight; returns its
     * local id, for {@link settle}.
     */
    pend: (draft: {
      roomId: string;
      authorId?: string;
      body: string;
      files: Array<{ id: string; name: string }>;
      /**
       * The composer's key for the message (#Q5199): the stored message
       * carries it back, and the pending copy goes as it appears.
       */
      idempotencyKey: string;
      /**
       * The message it replies to, quoted above it at once.
       */
      replyTo?: ChatMessageResource;
    }): string => {
      const id = crypto.randomUUID();
      setSending((current) => [
        ...current,
        {
          id,
          roomId: draft.roomId,
          createdAt: dateTime.nowISOString(),
          ...(draft.authorId ? { authorId: draft.authorId } : {}),
          body: draft.body,
          idempotencyKey: draft.idempotencyKey,
          ...(draft.replyTo
            ? { replyTo: ChatReplyQuote.of(draft.replyTo) }
            : {}),
          mentions: [],
          references: [],
          reactions: [],
          attachments: draft.files.map((file) => ({
            id: file.id,
            name: file.name,
            mimeType: "application/octet-stream",
            size: 0,
            url: `/api/files/${file.id}`,
          })),
        },
      ]);
      return id;
    },
    /**
     * The send answered, either way: the pending copy goes.
     */
    settle: (id: string) =>
      setSending((current) => current.filter((it) => it.id !== id)),
    /**
     * The local ids of the pending messages.
     */
    sending: sendingIds,
  };
};
