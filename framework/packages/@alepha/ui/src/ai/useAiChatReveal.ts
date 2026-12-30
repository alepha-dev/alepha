import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { StreamReveal } from "./StreamReveal.ts";
import type { AiChatItem, UseAiChat } from "./useAiChat.ts";

export interface AiChatReveal {
  /**
   * What `chat.streaming` is drawn through.
   */
  stream: StreamReveal;
  /**
   * The messages that arrived while the reader watched, by id: each is drawn
   * through its own reveal. Absent, it was there already and shows at once.
   */
  messages: ReadonlyMap<string, StreamReveal>;
  /**
   * The steps that arrived the same way: a card of theirs fades in.
   */
  steps: ReadonlySet<string>;
}

/**
 * What the thread held when it was last drawn.
 */
interface AiChatSeen extends AiChatReveal {
  conversationId?: string;
  revision?: number;
  answering: boolean;
  items: AiChatItem[];
  /**
   * The text last streamed, until the message it becomes takes its reveal.
   */
  written: string;
}

/**
 * The thread as it is now, from what it was: which messages are new, and
 * whose reveal each one takes. Nothing is changed here, so a render React
 * drops leaves no trace.
 */
const follow = (seen: AiChatSeen, chat: UseAiChat): AiChatSeen => {
  const { conversationId, revision, answering, items, streaming } = chat;
  const now = { conversationId, revision, answering, items };
  // Kept from what was there: its ids, or the member's message, whose stored
  // copy replaces the one drawn while it was sent.
  const before = new Map(seen.items.map((item) => [item.id, item]));
  const said = new Set(
    seen.items.filter((it) => it.role === "user").map((it) => it.content),
  );
  const first = items.findIndex(
    (it) => before.has(it.id) || (it.role === "user" && said.has(it.content)),
  );
  // A new conversation gets its id while its first answer runs, and holds the
  // message that started it: without it, it is another one, opened meanwhile.
  const same =
    seen.conversationId === conversationId ||
    (seen.conversationId === undefined && seen.answering && first >= 0);
  const live =
    same && seen.revision === revision && (first >= 0 || seen.answering);
  // Opened, or read again after a lost connection: all of it is history.
  if (!live) {
    return {
      ...now,
      stream: new StreamReveal(streaming),
      messages: new Map(),
      steps: new Set(),
      written: streaming,
    };
  }

  const ids = new Set(items.map((item) => item.id));
  const gone = seen.items.filter(
    (it) => it.role === "assistant" && it.content && !ids.has(it.id),
  );
  const messages = new Map<string, StreamReveal>();
  const steps = new Set<string>();
  // Still the same text being written, or its end not placed yet.
  let written = seen.written;
  let stream = seen.stream;
  const goesOn = Boolean(streaming) && streaming.startsWith(written);

  for (const [index, item] of items.entries()) {
    // What came above the lines already there is older than them.
    const isNew = !before.has(item.id) && index > first;
    if (item.role === "tool") {
      if (isNew || seen.steps.has(item.id)) steps.add(item.id);
      continue;
    }
    if (item.role !== "assistant") continue;
    if (!isNew) {
      const reveal = seen.messages.get(item.id);
      if (reveal) messages.set(item.id, reveal);
      continue;
    }
    // The last piece of an answer takes its message's id once it ends.
    const renamed = gone.find((it) => item.content.startsWith(it.content));
    if (renamed) {
      const reveal = seen.messages.get(renamed.id);
      if (reveal) messages.set(item.id, reveal);
    } else if (written && !goesOn) {
      messages.set(item.id, stream);
      written = "";
      stream = new StreamReveal();
    } else {
      messages.set(item.id, new StreamReveal());
    }
  }

  // A text that ended with no message: a turn that failed.
  if (!answering && !seen.answering) written = "";
  return { ...now, stream, messages, steps, written: streaming || written };
};

/**
 * The reveals of a conversation (#Q6132, #Q6601): the text being written,
 * followed to the message it becomes, and every message that arrives while
 * the reader watches, seen streaming or not. A short reply lands with the end
 * of its turn, and a job's text with the tool call after it.
 *
 * A conversation opened, or read again (`UseAiChat.revision`), shows what it
 * holds at once.
 */
export const useAiChatReveal = (chat: UseAiChat): AiChatReveal => {
  const [initial] = useState<AiChatSeen>(() => ({
    conversationId: chat.conversationId,
    revision: chat.revision,
    answering: chat.answering,
    items: chat.items,
    stream: new StreamReveal(chat.streaming),
    messages: new Map(),
    steps: new Set(),
    written: chat.streaming,
  }));
  const last = useRef(initial);
  const next = follow(last.current, chat);

  useLayoutEffect(() => {
    for (const item of next.items) {
      next.messages.get(item.id)?.update(item.content, false);
    }
    if (chat.streaming) next.stream.update(chat.streaming, true);
    last.current = next;
  });
  useEffect(() => {
    const all = () => [last.current.stream, ...last.current.messages.values()];
    for (const reveal of all()) reveal.resume();
    return () => {
      for (const reveal of all()) reveal.stop();
    };
  }, []);

  return next;
};
