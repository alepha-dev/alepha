import type { ReactNode } from "react";

export interface AiChatMessageActionsProps {
  children: ReactNode;
}

/**
 * An answer's action row (Copy, View job), always visible under a finished
 * answer. `AiChatPanel` draws it itself after the cards that close an answer.
 */
export const AiChatMessageActions = (props: AiChatMessageActionsProps) => (
  <div
    data-testid="ai-chat-message-actions"
    className="mt-1.5 flex items-center gap-1"
  >
    {props.children}
  </div>
);
