import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { UseAiChat } from "./useAiChat.ts";

/**
 * How near the bottom, in pixels, the thread still counts as at it: a
 * reader a line or so up still follows the conversation.
 */
const PIN_THRESHOLD_PX = 48;

/**
 * How long after a fold was clicked the thread takes its growth for that
 * fold opening.
 */
const UNFOLD_MS = 400;

export interface UseAiChatFollowOptions {
  /**
   * What grows in it: the messages, and the composer at its foot.
   */
  content: RefObject<HTMLElement | null>;
  band: RefObject<HTMLElement | null>;
  chat: UseAiChat;
  conversation: string;
  /**
   * A new conversation's welcome is read from its top.
   */
  empty: boolean;
}

export interface AiChatFollow {
  /**
   * For the scroll container.
   */
  thread: RefObject<HTMLDivElement | null>;
  /**
   * The reader left the bottom of this conversation: the thread shows the
   * button that brings them back, which calls `pin`.
   */
  scrolledUp: boolean;
  pin: () => void;
  /**
   * Go to the end, if the thread is pinned to it.
   */
  follow: () => void;
  onScroll: () => void;
  onClickCapture: (event: MouseEvent) => void;
}

/**
 * Keeps a thread at its end while the reader is there (#Q5797): once they
 * scroll up to read, a new line no longer pulls them down.
 *
 * Opening a conversation, and a new message of the member's however it was
 * sent (the composer, a card's button), land at the end again. Pinned, the
 * thread stays there whatever changes size: text, steps, a card that loads
 * its data, the composer (#Q6598).
 */
export const useAiChatFollow = (
  options: UseAiChatFollowOptions,
): AiChatFollow => {
  const { chat, conversation } = options;
  const thread = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // The member's messages are counted, not named: the optimistic one gives
  // way to the stored one, under another id, and is the same message.
  const said = chat.items.filter(
    (item) => item.role === "user" && !item.notice && !item.byOther,
  ).length;
  // Where the reader scrolled up, if they did: another conversation, or one
  // more message of theirs, is at the end again.
  const [left, setLeft] = useState<
    { conversation: string; said: number } | undefined
  >();
  // Where the thread was last seen: a scroll event that finds it higher is
  // the reader's, one that finds it lower or unmoved is not.
  const lastTop = useRef(0);
  const unfolding = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const toBottom = () => {
    const node = thread.current;
    if (!node || options.empty) return;
    node.scrollTop = node.scrollHeight;
    lastTop.current = node.scrollTop;
  };
  const setPinned = (next: boolean) => {
    pinned.current = next;
    setLeft(next ? undefined : { conversation, said });
  };
  const isAtBottom = (node: HTMLElement) =>
    node.scrollHeight - node.scrollTop - node.clientHeight <= PIN_THRESHOLD_PX;

  const land = () => {
    clearTimeout(unfolding.current);
    unfolding.current = undefined;
    pinned.current = true;
    toBottom();
  };
  const pin = () => {
    setLeft(undefined);
    land();
  };

  const follow = () => {
    const node = thread.current;
    if (!node || !pinned.current) return;
    // The reader opened a fold: its line stays where they clicked it, and
    // what it shows may leave the end further down.
    if (unfolding.current !== undefined) {
      if (!isAtBottom(node)) setPinned(false);
      return;
    }
    toBottom();
  };

  const onScroll = () => {
    const node = thread.current;
    if (!node) return;
    const up = node.scrollTop < lastTop.current;
    lastTop.current = node.scrollTop;
    if (isAtBottom(node)) {
      setPinned(true);
    } else if (up) {
      setPinned(false);
    }
  };

  const onClickCapture = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.closest("[aria-expanded], summary")) return;
    clearTimeout(unfolding.current);
    unfolding.current = setTimeout(() => {
      unfolding.current = undefined;
    }, UNFOLD_MS);
  };
  useEffect(() => () => clearTimeout(unfolding.current), []);

  // Another conversation opens at its newest line.
  useLayoutEffect(() => {
    land();
  }, [conversation]);

  const lastSaid = useRef(said);
  useLayoutEffect(() => {
    const more = said > lastSaid.current;
    lastSaid.current = said;
    if (more) land();
  }, [said]);

  useLayoutEffect(() => {
    follow();
  }, [chat.items.length, chat.streaming, chat.activity, chat.pending]);

  // What changes size with no message to say so.
  const latest = useRef(follow);
  latest.current = follow;
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => latest.current());
    for (const ref of [thread, options.content, options.band]) {
      if (ref.current) observer.observe(ref.current);
    }
    return () => observer.disconnect();
  }, []);

  return {
    thread,
    scrolledUp: left?.conversation === conversation && said <= left.said,
    pin,
    follow,
    onScroll,
    onClickCapture,
  };
};
