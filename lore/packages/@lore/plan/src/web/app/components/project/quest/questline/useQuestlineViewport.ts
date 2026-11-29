import {
  type CSSProperties,
  type RefCallback,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
} from "react";

import {
  DRAG_THRESHOLD,
  QuestlineViewport,
  type ViewportPoint,
  type ViewportTransform,
  ZOOM_STEP,
} from "./questlineViewport.ts";

export interface QuestlineViewportControls {
  /**
   * The clipped frame. Every listener hangs off it.
   */
  viewportRef: RefCallback<HTMLDivElement>;
  /**
   * The board inside the frame, measured untransformed for the fit.
   */
  boardRef: RefCallback<HTMLDivElement>;
  /**
   * The transform to put on the board.
   */
  boardStyle: CSSProperties;
  transform: ViewportTransform;
  /**
   * A pan or a pinch is in progress: the cursor and the text selection
   * follow it.
   */
  dragging: boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  /**
   * Back to the fit. A resize re-fits again until the next gesture.
   */
  reset: () => void;
}

/**
 * Drag to pan, cursor-anchored zoom and a two-finger pinch over the
 * questline board.
 *
 * The math is `QuestlineViewport`; this owns the listeners and the one piece
 * of state. Every listener is native rather than a React prop, for two
 * reasons that are not tidiness. React registers `wheel` passively on the
 * root, so `preventDefault()` in an `onWheel` prop is a no-op and the page
 * scrolls behind the map. And the click that ends a pan has to be stopped
 * BEFORE React's root listener dispatches it to the card underneath, which
 * only a capture-phase listener on the frame can do.
 *
 * The frame is `overflow-clip`, not `overflow-hidden`: hidden is still a
 * scroll container, so focusing a card outside it would scroll the frame
 * under the transform and the next pan would jump. Clip cannot scroll, and
 * the `focusin` listener below pans the card into view instead.
 *
 * The two refs are callback refs held in state, not `useRef`: a map that
 * renders an empty state first (no quests yet, contents still loading) has
 * no frame when the effects first run, and a `useRef` would leave it with no
 * listeners once the frame did appear. Nodes in state re-run the effects.
 */
export const useQuestlineViewport = (): QuestlineViewportControls => {
  const geometry = useMemo(() => new QuestlineViewport(), []);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [board, setBoard] = useState<HTMLDivElement | null>(null);
  const [transform, setTransform] = useState<ViewportTransform>(
    geometry.identity,
  );
  const [dragging, setDragging] = useState(false);
  /**
   * Whether the reader has panned or zoomed. A resize re-fits only until
   * then: recentring a map somebody is reading is worse than a stale fit.
   */
  const touched = useRef(false);
  /**
   * The transform as last set, read by the listeners. A gesture works from
   * it rather than from a `setTransform` updater: a pinch starts from the
   * transform the second finger landed on, which an updater cannot hand out.
   */
  const current = useRef<ViewportTransform>(geometry.identity);
  const commit = useCallback((next: ViewportTransform) => {
    current.current = next;
    setTransform(next);
  }, []);

  const fit = useCallback(() => {
    if (!frame || !board) return;
    touched.current = false;
    commit(
      geometry.fit(
        { width: frame.clientWidth, height: frame.clientHeight },
        // `offsetWidth` ignores the transform, which is the size a fit wants.
        { width: board.offsetWidth, height: board.offsetHeight },
      ),
    );
  }, [frame, board, geometry, commit]);

  // After hydration and before paint. The server renders `identity` because
  // it has nothing to measure, and a fit in a plain effect would flash one
  // frame of the board at its natural size first.
  useLayoutEffect(() => {
    // Measuring the DOM is the "synchronize with an external system" case
    // the rule exempts: the sizes do not exist until the commit this runs
    // after, so they cannot be derived during render.
    // oxlint-disable-next-line react/set-state-in-effect
    fit();
  }, [fit]);

  useEffect(() => {
    if (!frame || !board || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!touched.current) fit();
    });
    observer.observe(frame);
    // The board as well: a quest edited from the dialog can change the layout.
    observer.observe(board);
    return () => observer.disconnect();
  }, [frame, board, fit]);

  useEffect(() => {
    if (!frame) return;

    // Plain wheel pans, ctrl-wheel zooms. Browsers synthesise `ctrlKey` for
    // a trackpad pinch, so this one branch is what makes it feel native.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      touched.current = true;
      const box = frame.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        const factor = geometry.wheelZoomFactor(event.deltaY, event.deltaMode);
        const px = event.clientX - box.left;
        const py = event.clientY - box.top;
        commit(geometry.zoomAt(current.current, factor, px, py));
        return;
      }
      const dx = geometry.wheelPixels(event.deltaX, event.deltaMode, box.width);
      const dy = geometry.wheelPixels(
        event.deltaY,
        event.deltaMode,
        box.height,
      );
      commit(geometry.panBy(current.current, -dx, -dy));
    };

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const box = frame.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      commit(
        geometry.panTo(
          current.current,
          {
            x: rect.left - box.left,
            y: rect.top - box.top,
            width: rect.width,
            height: rect.height,
          },
          { width: box.width, height: box.height },
        ),
      );
    };

    // Every finger or button on the frame, by pointer id: where it is now,
    // and what kind of pointer it is.
    const pointers = new Map<number, ViewportPoint & { type: string }>();
    // One pointer down and not pinching: a press that may become a pan.
    let pan: {
      id: number;
      x: number;
      y: number;
      dragging: boolean;
    } | null = null;
    // Two pointers down: the pair, where they were and the transform when
    // the second one landed. `QuestlineViewport.pinch` works from there.
    let pinch: {
      ids: [number, number];
      from: [ViewportPoint, ViewportPoint];
      start: ViewportTransform;
    } | null = null;
    // The gesture panned or pinched, so the click its last release makes
    // is not a click on a card.
    let moved = false;
    let swallowClick = false;

    const capture = (id: number) => {
      // Throws for a pointer the browser no longer holds as active.
      try {
        frame.setPointerCapture(id);
      } catch {
        // Nothing to capture: its release is on its way.
      }
    };

    const startPinch = () => {
      const [[a, pa], [b, pb]] = [...pointers.entries()];
      pinch = {
        ids: [a, b],
        from: [{ ...pa }, { ...pb }],
        start: current.current,
      };
      pan = null;
      moved = true;
      touched.current = true;
      // Both fingers stay the frame's even when they slide off it.
      capture(a);
      capture(b);
      setDragging(true);
    };

    const endGesture = () => {
      pointers.clear();
      pan = null;
      pinch = null;
      if (moved) swallowClick = true;
      moved = false;
      setDragging(false);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (pointers.size === 0) {
        // A cancelled gesture never produces the click it armed against, so
        // a stale flag would eat the next real one.
        swallowClick = false;
        moved = false;
      }
      // Only pointers of one kind make a gesture. A mouse press whose
      // release happened off the frame is still listed until the mouse
      // comes back, and a finger landing meanwhile must not pinch against
      // it.
      for (const [id, other] of pointers) {
        if (other.type !== event.pointerType) pointers.delete(id);
      }
      if (pan && !pointers.has(pan.id)) pan = null;
      if (pinch && !pinch.ids.every((id) => pointers.has(id))) pinch = null;
      pointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
        type: event.pointerType,
      });
      if (pointers.size === 1) {
        pan = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          dragging: false,
        };
      } else if (!pinch) {
        // A third finger joins nothing: the pinch is the first two.
        startPinch();
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const point = pointers.get(event.pointerId);
      if (!point) return;
      if (event.buttons === 0) {
        // A press whose release the frame missed: nothing is held any more.
        // A finger reports a button while it touches, so this is a mouse or
        // a pen hovering back over the frame.
        endGesture();
        return;
      }
      point.x = event.clientX;
      point.y = event.clientY;

      if (pinch) {
        if (!pinch.ids.includes(event.pointerId)) return;
        const a = pointers.get(pinch.ids[0]);
        const b = pointers.get(pinch.ids[1]);
        if (!a || !b) return;
        const box = frame.getBoundingClientRect();
        const local = (p: ViewportPoint) => ({
          x: p.x - box.left,
          y: p.y - box.top,
        });
        commit(
          geometry.pinch(
            pinch.start,
            [local(pinch.from[0]), local(pinch.from[1])],
            [local(a), local(b)],
          ),
        );
        return;
      }

      if (!pan || event.pointerId !== pan.id) return;
      const dx = event.clientX - pan.x;
      const dy = event.clientY - pan.y;
      if (!pan.dragging) {
        // Under the threshold this is still a click on whatever is under
        // the pointer, and the card keeps it.
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        pan.dragging = true;
        moved = true;
        touched.current = true;
        // Capture only once it IS a drag. Capturing on pointerdown would
        // retarget the pointerup, and with it the click, away from the card.
        capture(event.pointerId);
        setDragging(true);
      }
      pan.x = event.clientX;
      pan.y = event.clientY;
      commit(geometry.panBy(current.current, dx, dy));
    };

    const onPointerEnd = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      if (frame.hasPointerCapture(event.pointerId)) {
        frame.releasePointerCapture(event.pointerId);
      }
      if (pointers.size === 0) {
        endGesture();
        return;
      }
      if (pinch?.ids.includes(event.pointerId)) {
        pinch = null;
        if (pointers.size >= 2) {
          startPinch();
          return;
        }
        // One finger left: it pans on from where it is now, so the board
        // does not jump to catch up with where it was when the pinch began.
        const [[id, point]] = [...pointers.entries()];
        pan = { id, x: point.x, y: point.y, dragging: true };
      }
    };

    // Capture phase on the frame runs before the click reaches the card and
    // before React's root listener sees it, so a finished pan opens nothing.
    const onClick = (event: MouseEvent) => {
      if (!swallowClick) return;
      // A click from Enter or Space on a focused card ends no pan. A pinch
      // arms the flag and is followed by no click of its own, so without
      // this the next card opened from the keyboard would be eaten.
      if (event.detail === 0) {
        swallowClick = false;
        return;
      }
      swallowClick = false;
      event.stopPropagation();
      event.preventDefault();
    };

    // A link is draggable by default, so a pan that starts on one becomes a
    // native drag-and-drop a few pixels in, and the browser answers with a
    // `pointercancel` that ends the pan there. Measured on the release map:
    // a 160px drag moved the board 13px. The release map's cards are links.
    const onDragStart = (event: DragEvent) => {
      event.preventDefault();
    };

    frame.addEventListener("wheel", onWheel, { passive: false });
    frame.addEventListener("focusin", onFocusIn);
    frame.addEventListener("pointerdown", onPointerDown);
    frame.addEventListener("pointermove", onPointerMove);
    frame.addEventListener("pointerup", onPointerEnd);
    frame.addEventListener("pointercancel", onPointerEnd);
    frame.addEventListener("click", onClick, true);
    frame.addEventListener("dragstart", onDragStart);
    return () => {
      frame.removeEventListener("wheel", onWheel);
      frame.removeEventListener("focusin", onFocusIn);
      frame.removeEventListener("pointerdown", onPointerDown);
      frame.removeEventListener("pointermove", onPointerMove);
      frame.removeEventListener("pointerup", onPointerEnd);
      frame.removeEventListener("pointercancel", onPointerEnd);
      frame.removeEventListener("click", onClick, true);
      frame.removeEventListener("dragstart", onDragStart);
    };
  }, [frame, geometry, commit]);

  // The buttons zoom about the frame's centre, since there is no cursor to
  // anchor on.
  const zoomBy = useCallback(
    (factor: number) => {
      if (!frame) return;
      touched.current = true;
      const px = frame.clientWidth / 2;
      const py = frame.clientHeight / 2;
      commit(geometry.zoomAt(current.current, factor, px, py));
    },
    [frame, geometry, commit],
  );
  const zoomIn = useCallback(() => zoomBy(ZOOM_STEP), [zoomBy]);
  const zoomOut = useCallback(() => zoomBy(1 / ZOOM_STEP), [zoomBy]);

  const boardStyle = useMemo<CSSProperties>(
    () => ({ transform: geometry.css(transform), transformOrigin: "0 0" }),
    [geometry, transform],
  );

  return {
    viewportRef: setFrame,
    boardRef: setBoard,
    boardStyle,
    transform,
    dragging,
    zoomIn,
    zoomOut,
    reset: fit,
  };
};
