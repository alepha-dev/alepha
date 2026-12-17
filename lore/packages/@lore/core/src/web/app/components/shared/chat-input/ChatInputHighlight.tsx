import { cn } from "@alepha/ui";
import type { RefObject } from "react";

import { composerSegments } from "./chatInputMentions.ts";

export interface ChatInputHighlightProps {
  /**
   * The composer's text, as the textarea holds it.
   */
  value: string;
  /**
   * The handles a mention may name: the room's members and its agents.
   */
  handles: string[];
  /**
   * Also highlight `#Q<n>`, `#F<n>` and `#E<n>` references inline (#Q5422).
   */
  highlightReferences?: boolean;
  /**
   * The backdrop, which the composer scrolls with its textarea.
   */
  backdrop: RefObject<HTMLDivElement | null>;
  className?: string;
}

/**
 * The chat input's mention & reference highlight (#Q4867, #Q5422): a backdrop
 * behind the textarea, with the same font, padding, line height and wrapping,
 * that draws the text transparent and each `@handle` or `#Q`/`#F`/`#E` token
 * on the tint of the pill it becomes once sent. The textarea's own text stays
 * on top, so the caret, the selection and typing are untouched.
 *
 * Background only: the pill's padding and weight would change glyph widths
 * and the caret would drift from the text. Hidden from assistive
 * technology, which reads the textarea.
 */
const ChatInputHighlight = (props: ChatInputHighlightProps) => (
  <div
    ref={props.backdrop}
    aria-hidden="true"
    data-testid="chat-composer-highlight"
    className={cn(
      "pointer-events-none absolute inset-0 overflow-hidden text-base [overflow-wrap:break-word] whitespace-pre-wrap text-transparent md:text-sm",
      props.className,
    )}
  >
    {composerSegments(
      props.value,
      props.handles,
      props.highlightReferences,
    ).map((segment, index) =>
      segment.mention ? (
        <mark
          // Keyed by position: the segments are rebuilt on every keystroke.
          key={index}
          data-testid="chat-composer-mention"
          className="rounded-sm bg-blue-500/15 text-transparent"
        >
          {segment.text}
        </mark>
      ) : segment.reference ? (
        <mark
          key={index}
          data-testid="chat-composer-reference"
          className="bg-primary/15 rounded-sm text-transparent"
        >
          {segment.text}
        </mark>
      ) : (
        <span key={index}>{segment.text}</span>
      ),
    )}
    {/* A trailing line break takes a line in the textarea, not in a div. */}
    {props.value.endsWith("\n") ? " " : null}
  </div>
);

export default ChatInputHighlight;
