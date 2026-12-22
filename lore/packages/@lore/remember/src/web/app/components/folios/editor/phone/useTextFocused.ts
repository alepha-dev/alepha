import { useEffect, useState } from "react";

/**
 * Whether the folio's text holds the caret, which is when a phone shows its
 * keyboard.
 */
export const useTextFocused = (container: HTMLElement | null): boolean => {
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!container) return;
    const isText = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest(".cm-content") !== null;
    const enter = (event: FocusEvent) => setFocused(isText(event.target));
    const leave = (event: FocusEvent) =>
      setFocused(isText(event.relatedTarget));
    container.addEventListener("focusin", enter);
    container.addEventListener("focusout", leave);
    return () => {
      container.removeEventListener("focusin", enter);
      container.removeEventListener("focusout", leave);
    };
  }, [container]);

  return focused;
};
