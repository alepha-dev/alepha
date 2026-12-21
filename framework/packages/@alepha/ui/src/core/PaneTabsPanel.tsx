import type { HTMLAttributes, ReactNode } from "react";
import { useState } from "react";

import type { PaneTab } from "./PaneTabs.tsx";

export interface PaneTabsPanelProps<T extends string = string> extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
> {
  /**
   * The panes in the order their segments are drawn: a later one slides in
   * from the end, an earlier one from the start.
   */
  tabs: readonly PaneTab<T>[] | readonly T[];
  /**
   * The active pane id, the `value` given to `PaneTabs`.
   */
  value: T;
  children?: ReactNode;
}

/**
 * The body of a pane switched by `PaneTabs`: when the active pane
 * changes it slides in horizontally, in the direction of the segment picked,
 * as an app sidebar's body does on a mode change. The first render never
 * slides, nor does a reader who asked for reduced motion.
 *
 * The children are not remounted on a switch, so a pane that keeps its
 * siblings mounted (hidden) keeps their state.
 */
export const PaneTabsPanel = <T extends string = string>(
  props: PaneTabsPanelProps<T>,
) => {
  const { tabs, value, children, className, onAnimationEnd, ...rest } = props;
  const [slide, setSlide] = useState<{
    value: T;
    direction: "forward" | "backward" | undefined;
  }>({ value, direction: undefined });
  if (value !== slide.value) {
    const ids = tabs.map((tab) => (typeof tab === "string" ? tab : tab.id));
    const from = ids.indexOf(slide.value);
    const to = ids.indexOf(value);
    setSlide({
      value,
      direction:
        from === -1 || to === -1
          ? undefined
          : to > from
            ? "forward"
            : "backward",
    });
  }
  return (
    <div
      data-slot="pane-tabs-panel"
      data-pane-transition={slide.direction}
      onAnimationEnd={(event) => {
        onAnimationEnd?.(event);
        if (event.target !== event.currentTarget) return;
        setSlide((prev) =>
          prev.direction === undefined
            ? prev
            : { ...prev, direction: undefined },
        );
      }}
      className={className}
      {...rest}
    >
      {children}
    </div>
  );
};
