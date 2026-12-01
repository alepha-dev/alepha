import { useEffect, useState } from "react";

/**
 * The width of an element, in pixels, kept current by a `ResizeObserver`.
 * `undefined` until it is measured, while `enabled` is false, and where the
 * browser has no `ResizeObserver`.
 *
 * Takes the element rather than a ref, so an element mounted after the hook
 * (under `ClientOnly`) is observed once it exists.
 */
export const useElementWidth = (
  element: HTMLElement | null,
  enabled: boolean,
): number | undefined => {
  // The width with the element it was measured on, so a width read off an
  // element since replaced is never returned for the new one.
  const [measured, setMeasured] = useState<{
    element: HTMLElement;
    width: number;
  }>();
  useEffect(() => {
    if (!enabled || !element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) {
        setMeasured({ element, width: Math.round(entry.contentRect.width) });
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, enabled]);
  return enabled && measured && measured.element === element
    ? measured.width
    : undefined;
};
