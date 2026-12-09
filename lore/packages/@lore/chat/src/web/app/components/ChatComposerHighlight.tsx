import { cn } from "@alepha/ui";
import type { RefObject } from "react";

import { composerSegments } from "../services/composerMentions.ts";

export interface ChatComposerHighlightProps {
  /**
   * The composer's text, as the textarea holds it.
   */
  value: string;
  /**
   * The handles a mention may name: the room's members and its agents.
   */
  handles: string[];
  /**
   * The backdrop, which the composer scrolls with its textarea.
   */
  backdrop: RefObject<HTMLDivElement | null>;
  className?: string;
}

/**
 * The composer's mention highlight (#Q4867): a backdrop behind the
 * textarea, with the same font, padding, line height and wrapping, that
 * draws the text transparent and each `@handle` naming a member or an agent
 * on the blue of the pill it becomes once sent. The textarea's own text
 * stays on top, so the caret, the selection and typing are untouched.
 *
 * Background only: the pill's padding and weight would change glyph widths
 * and the caret would drift from the text. Hidden from assistive
 * technology, which reads the textarea.
 */
const ChatComposerHighlight = (props: ChatComposerHighlightProps) => (
  <div
    ref={props.backdrop}
    aria-hidden="true"
    data-testid="chat-composer-highlight"
    className={cn(
      "pointer-events-none absolute inset-0 overflow-hidden text-base [overflow-wrap:break-word] whitespace-pre-wrap text-transparent md:text-sm",
      props.className,
    )}
  >
    {composerSegments(props.value, props.handles).map((segment, index) =>
      segment.mention ? (
        <mark
          // Keyed by position: the segments are rebuilt on every keystroke.
          key={index}
          data-testid="chat-composer-mention"
          className="rounded-sm bg-blue-500/15 text-transparent"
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

export default ChatComposerHighlight;
