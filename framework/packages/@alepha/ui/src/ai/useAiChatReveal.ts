import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { StreamReveal } from "./StreamReveal.ts";
import type { AiChatItem, UseAiChat } from "./useAiChat.ts";

export interface AiChatReveal {
  reveal: StreamReveal;
  /**
   * The message the streamed text became, once it left `chat.streaming` (a
   * tool call starts, the turn ends): it is drawn through `reveal` too, so
   * its last words finish showing instead of jumping in.
   */
  tail?: AiChatItem;
}

/**
 * The reveal of the text a conversation streams, followed from
 * `chat.streaming` to the message it becomes. A conversation opened in the
 * middle of an answer shows what is already written at once.
 */
export const useAiChatReveal = (chat: UseAiChat): AiChatReveal => {
  const { conversationId, streaming, answering } = chat;
  const [reveal] = useState(() => new StreamReveal(streaming));
  const last = useRef({ conversationId, answering, text: streaming });

  // A new conversation gets its id while its first answer runs.
  const same =
    last.current.conversationId === conversationId ||
    (last.current.conversationId === undefined && last.current.answering);
  const written = same ? last.current.text : "";
  const tail =
    !streaming && written
      ? chat.items.findLast(
          (item) =>
            item.role === "assistant" && item.content.startsWith(written),
        )
      : undefined;
  const text = streaming || tail?.content || "";

  useLayoutEffect(() => {
    if (same) {
      reveal.update(text, Boolean(streaming));
    } else {
      reveal.show(text);
    }
    last.current = {
      conversationId,
      answering,
      text: streaming || (tail ? written : ""),
    };
  });
  useEffect(() => {
    reveal.resume();
    return () => reveal.stop();
  }, [reveal]);

  return { reveal, tail };
};
