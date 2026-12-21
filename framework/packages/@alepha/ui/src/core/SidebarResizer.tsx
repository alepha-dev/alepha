import { useI18n } from "alepha/react/i18n";
import { type ReactElement, useRef } from "react";

import { PaneResizer } from "./PaneResizer.tsx";
import { useSidebar } from "./Sidebar.tsx";

export interface SidebarResizerProps {
  /**
   * The expanded sidebar's width, in pixels: the one kept.
   */
  width: number;
  /**
   * Keeps a new expanded width, once per gesture (or arrow key). Folding to
   * the icon rail and unfolding go through the sidebar's own open state.
   */
  onWidth: (width: number) => void;
  /**
   * What the sidebar looks like while the edge is dragged, for the shell to
   * draw it under the pointer; `undefined` once the drag ends.
   */
  onPreview?: (preview: SidebarResizePreview | undefined) => void;
  /**
   * The narrowest expanded width: dragged below it, the sidebar folds to
   * the icon rail. Defaults to {@link SIDEBAR_RESIZE_MIN_WIDTH}.
   */
  minWidth?: number;
  /**
   * Defaults to {@link SIDEBAR_RESIZE_MAX_WIDTH}.
   */
  maxWidth?: number;
  /**
   * What a double click on the edge resets to. Defaults to
   * {@link SIDEBAR_RESIZE_DEFAULT_WIDTH}.
   */
  defaultWidth?: number;
}

/**
 * The drag handle on a desktop sidebar's edge, in place of a collapse button
 * (`Sidebar`'s `edge`). Dragging sets the expanded width between
 * `minWidth` and `maxWidth`; dragged below `minWidth` the sidebar folds to
 * its icon rail, and the rail dragged back past `minWidth` unfolds at the
 * width it had, or wider when the pointer is. Arrow keys step it, and fold
 * and unfold it at the same bounds; a double click resets the width.
 *
 * Built on {@link PaneResizer}, quiet at rest: the sidebar's border or the
 * inset's gap is its edge, and the handle shows on hover. Not rendered on a
 * phone, where the sidebar is a sheet. For a `start` sidebar, the
 * default: on a right-to-left page the handle and the drag follow it to the
 * right of the page.
 */
export const SidebarResizer = (
  props: SidebarResizerProps,
): ReactElement | null => {
  const { tr, dir } = useI18n();
  const { open, setOpen, isMobile } = useSidebar();
  const minWidth = props.minWidth ?? SIDEBAR_RESIZE_MIN_WIDTH;
  const maxWidth = props.maxWidth ?? SIDEBAR_RESIZE_MAX_WIDTH;
  const clamp = (value: number) =>
    Math.round(Math.min(maxWidth, Math.max(minWidth, value)));
  // The pointer's width during a drag: a release that follows none is an
  // arrow key or a double click.
  const live = useRef<number | undefined>(undefined);
  // Whether the sidebar was open when the drag began: the shell draws the
  // preview through the same open state, so `open` follows the pointer.
  const wasOpen = useRef(open);

  if (isMobile) return null;

  const preview = (width: number): SidebarResizePreview =>
    width < minWidth
      ? { open: false, width: props.width }
      : // Unfolding from the rail brings the sidebar back at its width.
        {
          open: true,
          width: wasOpen.current ? width : Math.max(width, props.width),
        };

  return (
    <PaneResizer
      quiet
      // A start sidebar sits on the right of a right-to-left page: its edge,
      // and the way that widens it, are the left.
      side={dir === "rtl" ? "left" : "right"}
      label={tr("nav.sidebar.resize", { default: "Resize sidebar" })}
      width={open ? props.width : SIDEBAR_RESIZE_ICON_WIDTH}
      minWidth={SIDEBAR_RESIZE_ICON_WIDTH}
      maxWidth={maxWidth}
      defaultWidth={props.defaultWidth ?? SIDEBAR_RESIZE_DEFAULT_WIDTH}
      onResize={(width) => {
        if (live.current === undefined) wasOpen.current = open;
        live.current = width;
        props.onPreview?.(preview(width));
      }}
      onCancel={() => {
        live.current = undefined;
        props.onPreview?.(undefined);
      }}
      onWidth={(width) => {
        const dragged = live.current !== undefined;
        live.current = undefined;
        props.onPreview?.(undefined);
        if (dragged ? wasOpen.current : open) {
          // A press and release that moved nothing keeps nothing: a width
          // never set stays the shell's default.
          if (!dragged && width === props.width) return;
          if (width < minWidth) setOpen(false);
          else props.onWidth(clamp(width));
          return;
        }
        // From the rail: a drag past the fold point, an arrow key outward,
        // or a double click unfolds it.
        if (dragged ? width < minWidth : width <= SIDEBAR_RESIZE_ICON_WIDTH) {
          return;
        }
        props.onWidth(
          clamp(
            dragged
              ? Math.max(width, props.width)
              : width >= minWidth
                ? width
                : props.width,
          ),
        );
        setOpen(true);
      }}
    />
  );
};

/**
 * The sidebar while its edge is dragged.
 */
export interface SidebarResizePreview {
  open: boolean;
  width: number;
}

/**
 * The icon rail's width in pixels (`--sidebar-width-icon`, 3rem).
 */
export const SIDEBAR_RESIZE_ICON_WIDTH = 48;
/**
 * The fold point: 12rem.
 */
export const SIDEBAR_RESIZE_MIN_WIDTH = 192;
/**
 * 28rem.
 */
export const SIDEBAR_RESIZE_MAX_WIDTH = 448;
/**
 * 16rem, the sidebar's fixed width.
 */
export const SIDEBAR_RESIZE_DEFAULT_WIDTH = 256;
