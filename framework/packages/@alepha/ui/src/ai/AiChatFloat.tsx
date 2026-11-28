import { useI18n } from "alepha/react/i18n";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "../core/utils.ts";
import { animateAiChatClose } from "./aiChatMotion.ts";

export interface AiChatFloatProps {
  children: ReactNode;
  className?: string;
  /**
   * Where a drag put the card (`useAiChatFloatDrag`).
   */
  style?: CSSProperties;
  /**
   * The card's accessible name, the panel's title. Defaults to "Assistant".
   */
  title?: string;
  /**
   * True, the card is closing: it fades out in place, then calls
   * `onClosed`. At once under reduced motion.
   */
  closing?: boolean;
  /**
   * Where the focus goes when the card closes with it inside: the app's
   * button for the chat.
   */
  closeTarget?: () => Element | null | undefined;
  /**
   * The close is over: the card can go.
   */
  onClosed?: () => void;
  /**
   * The card's element, as it mounts and goes (`AiChat` grows it to full
   * screen and back from it).
   */
  surfaceRef?: (element: HTMLElement | null) => void;
}

/**
 * The assistant as a card over the page's bottom corner, the way a support
 * chat sits: rounded, shadowed, a fixed size that never outgrows the screen.
 * No backdrop, no focus trap and nothing that closes it on a click
 * elsewhere, so the page under it stays usable while the conversation goes
 * on. Rendered into `document.body`, above the page's own layers. Closing,
 * it fades out in place (`closing`), and gives the focus to the app's
 * button for the chat (`closeTarget`).
 */
export const AiChatFloat = (props: AiChatFloatProps) => {
  const { tr } = useI18n();
  const [target, setTarget] = useState<Element>();
  const card = useRef<HTMLElement>(null);
  const closing = Boolean(props.closing);
  const onClosed = useRef(props.onClosed);
  onClosed.current = props.onClosed;
  const surfaceRef = useRef(props.surfaceRef);
  surfaceRef.current = props.surfaceRef;
  const setCard = useCallback((element: HTMLElement | null) => {
    card.current = element;
    surfaceRef.current?.(element);
  }, []);

  // Closing: fade, then go. Opened again mid-close, the card comes back
  // whole: the animation is cancelled.
  useLayoutEffect(() => {
    if (!closing || !card.current) return;
    const into = props.closeTarget?.();
    // The focus was on the close button, in a card about to go: it goes to
    // the app's button, where the chat opens again.
    if (
      into instanceof HTMLElement &&
      card.current.contains(document.activeElement)
    ) {
      into.focus();
    }
    const animation = animateAiChatClose(card.current);
    if (!animation) {
      onClosed.current?.();
      return;
    }
    let done = false;
    animation.onfinish = () => {
      done = true;
      onClosed.current?.();
    };
    return () => {
      if (!done) animation.cancel();
    };
  }, [closing, target]);

  useEffect(() => {
    // After the commit: the server has no document.
    // oxlint-disable-next-line react/set-state-in-effect -- the portal target only exists in the browser
    setTarget(document.body);
  }, []);

  if (!target) {
    return null;
  }

  return createPortal(
    <section
      data-testid="ai-chat-float"
      ref={setCard}
      data-ai-chat-float=""
      data-closing={closing ? "" : undefined}
      inert={closing || undefined}
      style={props.style}
      aria-label={props.title ?? tr("ai.chat.title", { default: "Assistant" })}
      className={cn(
        "bg-card text-card-foreground fixed end-4 bottom-4 z-40 flex h-[min(44rem,calc(100dvh-2rem))] w-[min(30rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border text-sm shadow-2xl",
        "data-closing:pointer-events-none",
        props.className,
      )}
    >
      {props.children}
    </section>,
    target,
  );
};
