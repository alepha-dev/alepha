import type { ReactNode } from "react";

export interface AiChatMessageActionsProps {
  children: ReactNode;
}

/**
 * An answer's action row (Copy, View job), shown on hover of its message.
 * `AiChatPanel` also draws it on its own after the cards that close an
 * answer, and the answer's text (marked `data-answer-end`) still shows it.
 */
export const AiChatMessageActions = (props: AiChatMessageActionsProps) => (
  <div
    data-testid="ai-chat-message-actions"
    // Always visible was tried (#Q6600) and the owner went back to hover two
    // days later (#Q6839): do not propose it again. `opacity`, so the row
    // keeps its space and nothing moves when it appears.
    className="pointer-events-none mt-1.5 flex items-center gap-1 opacity-0 transition-opacity group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100 group-hover/message:pointer-events-auto group-hover/message:opacity-100 group-has-[[data-answer-end]:hover]/thread:pointer-events-auto group-has-[[data-answer-end]:hover]/thread:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
  >
    {props.children}
  </div>
);
