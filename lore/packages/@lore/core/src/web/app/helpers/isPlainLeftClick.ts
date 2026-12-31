import type { MouseEvent } from "react";

/**
 * True only for an unmodified primary click (no Cmd/Ctrl/Shift/Alt, left
 * button, not already prevented). Modifier and middle clicks keep the browser's
 * default link behaviour (new tab / window).
 */
export const isPlainLeftClick = (
  event: Pick<
    MouseEvent,
    | "button"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
    | "altKey"
    | "defaultPrevented"
  >,
): boolean =>
  !event.defaultPrevented &&
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;
