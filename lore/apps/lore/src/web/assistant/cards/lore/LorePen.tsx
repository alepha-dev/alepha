import { cn } from "@alepha/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

import LorePenMark from "./LorePenMark.tsx";
import { prefersReducedMotion } from "./prefersReducedMotion.ts";

export interface LorePenProps {
  /**
   * The card, positioned: the pen follows the caret written in it.
   */
  box: RefObject<HTMLElement | null>;
  /**
   * Off: the pen leaves the paper.
   */
  writing: boolean;
}

/**
 * The pen on a card being written (#Q6591): on its last letter, along the
 * line, gliding from a line to the next, never out of the card.
 */
const LorePen = (props: LorePenProps) => {
  const { box, writing } = props;
  const pen = useRef<HTMLSpanElement>(null);
  const at = useRef<{ x: number; y: number } | undefined>(undefined);

  const place = () => {
    const card = box.current;
    const caret = card?.querySelector<HTMLElement>("[data-caret]");
    if (!card || !caret || !pen.current) return;
    const frame = card.getBoundingClientRect();
    const letter = caret.getBoundingClientRect();
    const x = Math.max(0, Math.min(letter.left - frame.left, frame.width - 18));
    const y = letter.bottom - frame.top - 15;
    const from = at.current ?? { x, y };
    const alongTheLine = Math.abs(y - from.y) < 1 && x >= from.x;
    const pace = alongTheLine || prefersReducedMotion() ? 1 : 0.5;
    at.current = {
      x: from.x + (x - from.x) * pace,
      y: from.y + (y - from.y) * pace,
    };
    pen.current.style.transform = `translate(${at.current.x}px, ${at.current.y}px)`;
    pen.current.style.opacity = "1";
  };

  // In the frame that draws the letter, then until the pen has reached it.
  useLayoutEffect(() => {
    if (writing) place();
  });
  useEffect(() => {
    if (!writing) return;
    let frame = 0;
    const follow = () => {
      place();
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [writing]);

  return (
    <span
      ref={pen}
      aria-hidden="true"
      data-testid="lore-pen"
      className="pointer-events-none absolute top-0 left-0 z-10 opacity-0"
    >
      <span
        className={cn("block", writing ? "lore-pen-write" : "lore-pen-lift")}
      >
        <LorePenMark />
      </span>
    </span>
  );
};

export default LorePen;
