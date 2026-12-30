import { cn } from "@alepha/ui";

import LoreInkLine from "./LoreInkLine.tsx";
import LorePenCaret from "./LorePenCaret.tsx";

export interface LoreCardTitleProps {
  title: string | undefined;
  /**
   * The pen is on it.
   */
  caret?: boolean;
  /**
   * Nothing is written yet: a line of ink stands for it.
   */
  ink?: boolean;
  muted?: boolean;
}

/**
 * The title of what a card is about.
 */
const LoreCardTitle = (props: LoreCardTitleProps) =>
  props.title || props.ink ? (
    <div
      data-testid="job-lore-title"
      className={cn(
        "mt-1.5 min-h-5 leading-5 font-semibold text-pretty break-words",
        props.muted && "text-muted-foreground",
      )}
    >
      {props.title ? (
        <>
          {props.title}
          {props.caret && <LorePenCaret />}
        </>
      ) : (
        <LoreInkLine />
      )}
    </div>
  ) : null;

export default LoreCardTitle;
