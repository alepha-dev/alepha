import { useEffect, useRef, useState } from "react";

/**
 * The blocks a reader sees as one line: rendered Markdown's, and the
 * editor's own lines.
 */
const BLOCKS =
  ".cm-line, p, li, h1, h2, h3, h4, h5, h6, pre, tr, figcaption, textarea";

const TINT_MS = 2400;

/**
 * Tints for a moment the lines a live refresh changed, so a reader sees what
 * an agent just wrote. Call the returned `capture` right before the new text
 * is applied: the lines that were not there before it are the changed ones.
 *
 * On the DOM and not on the Markdown, so the read view and the editor share
 * it. The Web Animations API leaves no class and no style behind, so a
 * re-render of the document has nothing to reconcile.
 */
export const useFolioChangeTint = (
  container: HTMLElement | null,
): (() => void) => {
  const before = useRef<Map<string, number> | undefined>(undefined);
  const [captured, setCaptured] = useState(0);

  useEffect(() => {
    const known = before.current;
    if (!known || !container) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        before.current = undefined;
        const seen = new Map(known);
        for (const block of blocksOf(container)) {
          const text = block.textContent ?? "";
          const left = seen.get(text) ?? 0;
          if (left > 0) {
            seen.set(text, left - 1);
            continue;
          }
          block.animate?.(
            [
              {
                backgroundColor:
                  "color-mix(in oklab, var(--primary) 18%, transparent)",
              },
              { backgroundColor: "transparent" },
            ],
            { duration: TINT_MS, easing: "ease-out" },
          );
        }
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [captured, container]);

  return () => {
    if (!container) return;
    const known = new Map<string, number>();
    for (const block of blocksOf(container)) {
      const text = block.textContent ?? "";
      known.set(text, (known.get(text) ?? 0) + 1);
    }
    before.current = known;
    setCaptured((count) => count + 1);
  };
};

/**
 * The innermost blocks with text: a list item holding a paragraph is tinted
 * once, by its paragraph.
 */
const blocksOf = (container: HTMLElement): HTMLElement[] =>
  Array.from(container.querySelectorAll<HTMLElement>(BLOCKS)).filter(
    (block) => block.textContent?.trim() && !block.querySelector(BLOCKS),
  );
