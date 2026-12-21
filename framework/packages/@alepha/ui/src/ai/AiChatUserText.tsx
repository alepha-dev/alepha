import { useI18n } from "alepha/react/i18n";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../core/utils.ts";

export interface AiChatUserTextProps {
  children: ReactNode;
}

/**
 * A long message of the user's, shown cut to its first lines with a fade:
 * a click (or Enter) on it opens it whole, where its text can be selected.
 * A short one is drawn as is, with nothing to click.
 */
export const AiChatUserText = (props: AiChatUserTextProps) => {
  const { tr } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);

  // Measured with the cut on: taller than the cut means there is more.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  });

  const cut = long && !open;
  return (
    <div className="relative">
      <div
        ref={ref}
        data-testid="ai-chat-user-text"
        data-cut={cut ? "" : undefined}
        className={cn(
          !open && "max-h-40 overflow-hidden",
          cut &&
            "[mask-image:linear-gradient(to_bottom,black_60%,transparent)]",
        )}
      >
        {props.children}
      </div>
      {cut ? (
        // A real button over the cut text: the whole of it is the target.
        <button
          type="button"
          data-testid="ai-chat-user-text-open"
          aria-expanded={false}
          aria-label={tr("ai.chat.showWholeMessage", {
            default: "Show the whole message",
          })}
          title={tr("ai.chat.showWholeMessage", {
            default: "Show the whole message",
          })}
          onClick={() => setOpen(true)}
          className="focus-visible:ring-ring/50 absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-2"
        />
      ) : null}
    </div>
  );
};
