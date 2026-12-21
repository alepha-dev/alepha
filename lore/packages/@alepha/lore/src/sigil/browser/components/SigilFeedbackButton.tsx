import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  SIGIL_FEEDBACK_CONTEXT_MAX_LEN,
  type SigilFeedbackContextParam,
} from "../../shared/sigilFeedbackContext.ts";
import {
  SIGIL_FEEDBACK_POSITION_DEFAULT,
  type SigilFeedbackPosition,
} from "../../shared/sigilFeedbackPosition.ts";
import {
  SIGIL_FEEDBACK_SHAPE_DEFAULT,
  type SigilFeedbackShape,
} from "../../shared/sigilFeedbackShape.ts";
import {
  SIGIL_FEEDBACK_THEME_DEFAULT,
  type SigilFeedbackTheme,
} from "../../shared/sigilFeedbackTheme.ts";
import {
  SIGIL_FEEDBACK_READY_MESSAGE,
  SIGIL_FEEDBACK_TRAIL_MESSAGE,
  type SigilFeedbackTrail,
} from "../../shared/sigilFeedbackTrail.ts";
import { SIGIL_FEEDBACK_SUBMITTED_MESSAGE } from "../../shared/sigilMessages.ts";
import { sigilScrubUrl } from "../../shared/sigilScrubUrl.ts";
import { sigilUserAgent } from "../../shared/sigilUserAgent.ts";
import { SIGIL_FEEDBACK_BUTTON_CSS } from "./sigilFeedbackButtonCss.ts";

/**
 * Props for the SigilFeedbackButton component.
 */
export interface SigilFeedbackButtonProps {
  /**
   * The sink-provided feedback URL (see `useFeedbackUrl()`). The host page's
   * context (see {@link collectPageContext}) is appended to it as a query
   * string before the popup opens.
   */
  feedbackUrl: string;
  /**
   * Which corner to sit in. Defaults to `bottom-right`, which is where the
   * button has always been.
   */
  position?: SigilFeedbackPosition;
  /**
   * A round `circle` (the default), a `pill` with a label, or a `tab` on the
   * edge of the page. A tab sits at mid-height, so `position` only picks its
   * side.
   */
  shape?: SigilFeedbackShape;
  /**
   * The colour preset. Defaults to `indigo`.
   */
  theme?: SigilFeedbackTheme;
  /**
   * The feedback trail (#Q4038), read when the popup asks for it. Absent,
   * the popup gets no trail.
   */
  trail?: () => SigilFeedbackTrail;
  /**
   * The page's own title, read when the form opens. Absent, the report
   * carries `document.title`, a tab badge's `(3) ` prefix included.
   */
  title?: () => string | undefined;
  /**
   * Hold duration in milliseconds before a press enters drag mode.
   * Defaults to {@link SIGIL_FEEDBACK_DRAG_HOLD_MS} (1500 ms).
   */
  holdDelayMs?: number;
}

/**
 * Floating feedback button.
 *
 * On click it synchronously opens `feedbackUrl` — the URL the sink handed
 * out via config — in a popup, with the host page's context appended as a
 * query string. There used to be a same-origin proxy here that resolved a
 * secret sigil id to a project server-side; there is no such id any more,
 * the sink now hands out a ready-to-use URL directly, so the popup can point
 * straight at it. It renders its own `<style>` element (see
 * `sigilFeedbackButtonCss.ts`), so the host app imports no stylesheet.
 *
 * When the popup submits feedback it posts a
 * {@link SIGIL_FEEDBACK_SUBMITTED_MESSAGE} message back to this window and
 * closes itself; we flash a brief "thank you" pill above the button so the
 * user gets an acknowledgement once the popup is gone.
 */
export const SigilFeedbackButton = (props: SigilFeedbackButtonProps) => {
  const { feedbackUrl } = props;
  const [showThanks, setShowThanks] = useState(false);
  const [customPos, setCustomPos] = useState<DragPoint | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const holdTimer = useRef<number | undefined>(undefined);
  const pendingCleanupRef = useRef<(() => void) | undefined>(undefined);
  const pressRef = useRef<PendingPress | undefined>(undefined);
  const dragRef = useRef<ActiveDrag | undefined>(undefined);
  const suppressClickRef = useRef(false);
  const suppressClickTimer = useRef<number | undefined>(undefined);

  // One side and one shape for both the button and the "thank you" pill. They
  // are separate fixed-position elements, so a placement applied to only one of
  // them detaches the pill from the button it belongs to.
  const position = props.position ?? SIGIL_FEEDBACK_POSITION_DEFAULT;
  const side = position === "bottom-left" ? "left" : "right";
  const shape = props.shape ?? SIGIL_FEEDBACK_SHAPE_DEFAULT;
  const theme = props.theme ?? SIGIL_FEEDBACK_THEME_DEFAULT;
  const holdDelayMs = props.holdDelayMs ?? SIGIL_FEEDBACK_DRAG_HOLD_MS;

  const detachPendingWindowListeners = () => {
    pendingCleanupRef.current?.();
    pendingCleanupRef.current = undefined;
  };

  const cancelPendingPress = () => {
    if (holdTimer.current !== undefined) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = undefined;
    }
    detachPendingWindowListeners();
    pressRef.current = undefined;
  };

  const endDrag = () => {
    cancelPendingPress();
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = undefined;
    setDragging(false);
    try {
      if (
        typeof active.element.hasPointerCapture !== "function" ||
        active.element.hasPointerCapture(active.pointerId)
      ) {
        active.element.releasePointerCapture?.(active.pointerId);
      }
    } catch {
      // Capture may already have been released or unavailable in jsdom.
    }
    suppressClickRef.current = true;
    if (suppressClickTimer.current !== undefined) {
      window.clearTimeout(suppressClickTimer.current);
    }
    suppressClickTimer.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      suppressClickTimer.current = undefined;
    }, CLICK_SUPPRESS_MS);
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== SIGIL_FEEDBACK_SUBMITTED_MESSAGE) return;
      setShowThanks(true);
      if (hideTimer.current !== undefined) {
        window.clearTimeout(hideTimer.current);
      }
      hideTimer.current = window.setTimeout(() => setShowThanks(false), 3000);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (hideTimer.current !== undefined) {
        window.clearTimeout(hideTimer.current);
      }
      cancelPendingPress();
      if (suppressClickTimer.current !== undefined) {
        window.clearTimeout(suppressClickTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!customPos) return;
    const onResize = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      const width = rect?.width || 38;
      const height = rect?.height || 38;
      setCustomPos((prev) =>
        prev ? clampToViewport(prev.x, prev.y, width, height) : prev,
      );
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [Boolean(customPos)]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.isPrimary === false) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    cancelPendingPress();
    const element = event.currentTarget;
    const pending: PendingPress = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      element,
    };
    pressRef.current = pending;

    const onWindowMove = (moveEvent: PointerEvent) => {
      if (
        pressRef.current !== pending ||
        moveEvent.pointerId !== pending.pointerId
      ) {
        return;
      }
      const moved = Math.hypot(
        moveEvent.clientX - pending.startX,
        moveEvent.clientY - pending.startY,
      );
      if (moved > DRAG_SLOP_PX) {
        cancelPendingPress();
      }
    };
    const onWindowEnd = (endEvent: PointerEvent) => {
      if (
        pressRef.current === pending &&
        endEvent.pointerId === pending.pointerId
      ) {
        cancelPendingPress();
      }
    };
    const onWindowBlur = () => {
      if (pressRef.current === pending) {
        cancelPendingPress();
      }
    };
    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowEnd);
    window.addEventListener("pointercancel", onWindowEnd);
    window.addEventListener("blur", onWindowBlur);
    pendingCleanupRef.current = () => {
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", onWindowEnd);
      window.removeEventListener("pointercancel", onWindowEnd);
      window.removeEventListener("blur", onWindowBlur);
    };

    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = undefined;
      if (pressRef.current !== pending) return;
      detachPendingWindowListeners();
      pressRef.current = undefined;
      const rect = element.getBoundingClientRect();
      const width = rect.width || 38;
      const height = rect.height || 38;
      const initial = clampToViewport(rect.left, rect.top, width, height);
      dragRef.current = {
        pointerId: pending.pointerId,
        startX: pending.startX,
        startY: pending.startY,
        originLeft: initial.x,
        originTop: initial.y,
        width,
        height,
        element,
      };
      try {
        element.setPointerCapture?.(pending.pointerId);
      } catch {
        // Synthetic pointer events in jsdom have no active pointer to capture.
      }
      setCustomPos(initial);
      setDragging(true);
    }, holdDelayMs);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const active = dragRef.current;
    if (active && active.pointerId === event.pointerId) {
      if (event.pointerType === "mouse" && event.buttons === 0) {
        endDrag();
        return;
      }
      const next = clampToViewport(
        active.originLeft + (event.clientX - active.startX),
        active.originTop + (event.clientY - active.startY),
        active.width,
        active.height,
      );
      setCustomPos(next);
      return;
    }

    const pending = pressRef.current;
    if (pending && pending.pointerId === event.pointerId) {
      const moved = Math.hypot(
        event.clientX - pending.startX,
        event.clientY - pending.startY,
      );
      if (moved > DRAG_SLOP_PX) {
        cancelPendingPress();
      }
    }
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (pressRef.current?.pointerId === event.pointerId) {
      cancelPendingPress();
    }
    if (dragRef.current?.pointerId === event.pointerId) {
      endDrag();
    }
  };

  const handleLostPointerCapture = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      endDrag();
    }
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (
      dragging ||
      dragRef.current ||
      pressRef.current?.pointerType === "touch"
    ) {
      event.preventDefault();
    }
  };

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current || dragRef.current) {
      suppressClickRef.current = false;
      if (suppressClickTimer.current !== undefined) {
        window.clearTimeout(suppressClickTimer.current);
        suppressClickTimer.current = undefined;
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    openSigilFeedback(feedbackUrl, { trail: props.trail, title: props.title });
  };

  const buttonStyle: CSSProperties | undefined = customPos
    ? {
        left: `${customPos.x}px`,
        top: `${customPos.y}px`,
      }
    : undefined;

  const thanksStyle: CSSProperties | undefined = (() => {
    if (!showThanks || !customPos) return undefined;
    const rect = buttonRef.current?.getBoundingClientRect();
    const width = rect?.width || 38;
    const height = rect?.height || 38;
    const viewportWidth =
      window.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight =
      window.innerHeight || document.documentElement.clientHeight || 0;
    const placeAbove = customPos.y >= THANKS_ABOVE_THRESHOLD_PX;
    const alignRight = customPos.x + width / 2 > viewportWidth / 2;
    return {
      ...(placeAbove
        ? {
            bottom: `${Math.max(VIEWPORT_MARGIN_PX, viewportHeight - customPos.y + VIEWPORT_MARGIN_PX)}px`,
            top: "auto",
          }
        : {
            top: `${Math.min(Math.max(VIEWPORT_MARGIN_PX, customPos.y + height + VIEWPORT_MARGIN_PX), Math.max(VIEWPORT_MARGIN_PX, viewportHeight - 40))}px`,
            bottom: "auto",
          }),
      ...(alignRight
        ? {
            right: `${Math.max(VIEWPORT_MARGIN_PX, viewportWidth - (customPos.x + width))}px`,
            left: "auto",
          }
        : {
            left: `${Math.max(VIEWPORT_MARGIN_PX, customPos.x)}px`,
            right: "auto",
          }),
      maxWidth: `calc(100vw - ${VIEWPORT_MARGIN_PX * 2}px)`,
    };
  })();

  return (
    <>
      <style>{SIGIL_FEEDBACK_BUTTON_CSS}</style>
      {showThanks && (
        <div
          role="status"
          aria-live="polite"
          className="alepha-sigil-fb-thanks"
          data-shape={shape}
          data-side={side}
          style={thanksStyle}
        >
          {/* lucide Check */}
          <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#34d399"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
          Thank you!
        </div>
      )}
      <button
        ref={buttonRef}
        type="button"
        aria-label="Feedback"
        title="Send feedback"
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handleLostPointerCapture}
        onContextMenu={handleContextMenu}
        className="alepha-sigil-fb"
        data-shape={shape}
        data-theme={theme}
        data-side={side}
        data-positioned={customPos ? "true" : undefined}
        data-dragging={dragging ? "true" : undefined}
        style={buttonStyle}
      >
        {/* lucide MessageSquare. A plain bubble: the "!" it used to carry read
            as a warning about the page rather than an invitation to write. */}
        {shape !== "tab" && (
          <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        )}
        {shape !== "circle" && (
          <span className="alepha-sigil-fb-label">Feedback</span>
        )}
      </button>
    </>
  );
};

/**
 * Default long-press duration (in milliseconds) to start dragging the
 * floating feedback button (#Q5661).
 */
export const SIGIL_FEEDBACK_DRAG_HOLD_MS = 1500;

/**
 * Maximum pointer movement (in pixels) tolerated before the long-press hold
 * completes; moving further cancels the hold so scrolling or sloppy clicks
 * are never hijacked.
 */
const DRAG_SLOP_PX = 8;

/**
 * Viewport edge margin (in pixels) enforced while dragging and on resize.
 */
const VIEWPORT_MARGIN_PX = 8;

/**
 * Minimum space above the button needed to place the "Thank you!" pill above
 * it; otherwise the pill renders below the button.
 */
const THANKS_ABOVE_THRESHOLD_PX = 52;

/**
 * Window (in milliseconds) after a drag release during which a trailing
 * synthetic click (including delayed mobile touch clicks) is suppressed.
 */
const CLICK_SUPPRESS_MS = 400;

interface DragPoint {
  x: number;
  y: number;
}

interface PendingPress {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  element: HTMLButtonElement;
}

interface ActiveDrag {
  pointerId: number;
  startX: number;
  startY: number;
  originLeft: number;
  originTop: number;
  width: number;
  height: number;
  element: HTMLButtonElement;
}

const clampToViewport = (
  left: number,
  top: number,
  width: number,
  height: number,
): DragPoint => {
  const viewportWidth =
    window.innerWidth || document.documentElement.clientWidth || 0;
  const viewportHeight =
    window.innerHeight || document.documentElement.clientHeight || 0;
  const maxLeft = Math.max(
    VIEWPORT_MARGIN_PX,
    viewportWidth - width - VIEWPORT_MARGIN_PX,
  );
  const maxTop = Math.max(
    VIEWPORT_MARGIN_PX,
    viewportHeight - height - VIEWPORT_MARGIN_PX,
  );
  return {
    x: Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(left, maxLeft))),
    y: Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(top, maxTop))),
  };
};

/**
 * What {@link openSigilFeedback} can hand the feedback form besides the page
 * context.
 */
export interface OpenSigilFeedbackOptions {
  /**
   * Pre-fills the message (a passage the user selected, for instance). The
   * reporter reads it, edits it and sends it: it is never submitted on its
   * own. Cut to `SIGIL_FEEDBACK_CONTEXT_MAX_LEN` characters.
   */
  text?: string;
  /**
   * The feedback trail, handed to the popup when it asks for it.
   */
  trail?: () => SigilFeedbackTrail;
  /**
   * The page's own title. Defaults to `document.title`.
   */
  title?: () => string | undefined;
}

/**
 * Open the feedback form in a popup, with the host page's context (see
 * {@link collectPageContext}) and an optional pre-filled `text` appended to
 * `feedbackUrl` as a query string. What the floating button does on click; a
 * host page that opens the form from its own control calls it too, usually
 * through `useOpenFeedback()`. Call it from a user gesture, or the browser
 * blocks the popup.
 */
export const openSigilFeedback = (
  feedbackUrl: string,
  options: OpenSigilFeedbackOptions = {},
): void => {
  const width = 480;
  const height = 720;
  // Center on the CURRENT monitor (screenLeft/Top + innerWidth/Height),
  // not just the primary screen - matters on multi-monitor setups.
  const dualLeft = window.screenLeft ?? window.screenX;
  const dualTop = window.screenTop ?? window.screenY;
  const viewportWidth =
    window.innerWidth ?? document.documentElement.clientWidth ?? screen.width;
  const viewportHeight =
    window.innerHeight ??
    document.documentElement.clientHeight ??
    screen.height;
  const left = Math.max(0, dualLeft + (viewportWidth - width) / 2);
  const top = Math.max(0, dualTop + (viewportHeight - height) / 2);

  const features = `width=${width},height=${height},left=${left},top=${top}`;
  // Carry the host page's context to the feedback form via the popup URL.
  // The Lore feedback page (`@alepha/lore`) reads this same
  // whitelist back off the query string.
  const context = collectPageContext(options.text, options.title);
  const separator = feedbackUrl.includes("?") ? "&" : "?";
  const target = context ? `${feedbackUrl}${separator}${context}` : feedbackUrl;
  const popup = window.open(target, "lore-feedback", features);
  if (!popup) {
    // No popup, no opener: the `_blank` fallback gets no trail.
    window.open(target, "_blank");
    return;
  }
  answerTrail(popup, feedbackUrl, options.trail);
};

/**
 * Snapshot the host page's context (URL, title, referrer, UA, locale, viewport)
 * as a query string the popup carries to the feedback form. Best-effort: any
 * field that throws or is unavailable is simply omitted. Each value is capped
 * so a hostile/huge value can't blow out the popup URL — the server schema
 * enforces the authoritative bounds on persist. Keys match
 * `SIGIL_FEEDBACK_CONTEXT_PARAMS`.
 *
 * Three of the values are reduced before they leave the page, and none of the
 * three ever needed to be whole:
 *
 * - `url` goes through {@link sigilScrubUrl}, the same treatment an error's
 *   `sourceUrl` gets. Query strings hold reset tokens, invite codes and email
 *   addresses; fragments hold OAuth implicit-flow access tokens. Feedback sent
 *   from `/reset?token=abc` used to ship the token to a third-party form that
 *   persists it verbatim, where every member of the receiving project can read
 *   it.
 * - `path` is the pathname alone, for the same reason: it used to append
 *   `location.search`, which is the very thing `url` is scrubbed of.
 * - `ua` goes through {@link sigilUserAgent}. A full user-agent string is one
 *   of the highest-entropy identifiers a browser hands out; the browser family,
 *   its major version and the OS are what a bug report is read for.
 */
const collectPageContext = (
  text?: string,
  title?: () => string | undefined,
): string => {
  const params = new URLSearchParams();
  const put = (
    key: SigilFeedbackContextParam,
    value: string | undefined | null,
  ) => {
    if (value) params.set(key, value.slice(0, SIGIL_FEEDBACK_CONTEXT_MAX_LEN));
  };
  try {
    put("url", sigilScrubUrl(window.location.href));
    put("path", window.location.pathname);
    put("title", title ? title() : document.title);
    put("ref", document.referrer);
    put("ua", sigilUserAgent(navigator.userAgent));
    put("lang", navigator.language);
    put("vp", `${window.innerWidth}x${window.innerHeight}`);
    put("scr", `${window.screen.width}x${window.screen.height}`);
    put("tz", Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    // Best-effort — a missing global just means fewer context fields.
  }
  put("text", text?.trim());
  return params.toString();
};

/**
 * Hand the trail to the popup that asks for it (#Q4038), once. The trail
 * rides a message rather than the URL, which is length-capped and lands in
 * history and logs. Checked both ways: the asker must be this popup and come
 * from the feedback URL's origin, and the answer is addressed to that origin
 * only. Forgotten after a minute: a popup that never asks gets nothing.
 */
const answerTrail = (
  popup: Window,
  feedbackUrl: string,
  trail: (() => SigilFeedbackTrail) | undefined,
): void => {
  if (!trail) return;
  let origin: string;
  try {
    origin = new URL(feedbackUrl, window.location.href).origin;
  } catch {
    return;
  }
  const onMessage = (event: MessageEvent) => {
    if (event.source !== popup || event.origin !== origin) return;
    if (event.data?.type !== SIGIL_FEEDBACK_READY_MESSAGE) return;
    window.removeEventListener("message", onMessage);
    popup.postMessage(
      { type: SIGIL_FEEDBACK_TRAIL_MESSAGE, trail: trail() },
      origin,
    );
  };
  window.addEventListener("message", onMessage);
  window.setTimeout(
    () => window.removeEventListener("message", onMessage),
    60_000,
  );
};
