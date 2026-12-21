import type { ReactNode } from "react";

import { Segmented } from "./Segmented.tsx";
import { cn } from "./utils.ts";

export interface PaneTab<T extends string = string> {
  id: T;
  label: ReactNode;
}

export interface PaneTabsProps<T extends string = string> {
  /**
   * Panes rendered in order as the segments of a small `Segmented` control
   * inside the 44 px header row.
   */
  tabs: PaneTab<T>[];
  /**
   * Currently active pane id.
   */
  value: T;
  /**
   * Called when the user picks a pane by click or keyboard navigation.
   */
  onChange: (id: T) => void;
  /**
   * Accessible label of the switch (`role="radiogroup"`).
   */
  "aria-label": string;
  /**
   * Trailing controls placed at the end of the row (e.g. a collapse icon button).
   */
  trailing?: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/**
 * The 44 px header row of a side inspector pane, shared by workspace
 * inspectors alongside `PaneRail` and `PaneResizer`: a small (`sm`) neutral
 * `Segmented` control switches its panes, the same control as an app
 * sidebar's mode switch, and `PaneTabsPanel` slides the pane's body
 * the way the sidebar body slides on a mode change.
 *
 * A 28 px (`h-7`) control inside a 44 px (`h-11`) row sits 8 px from its top
 * and bottom edges, so the row uses `px-2` (8 px) on both edges, matching
 * the inset of a 28 px `icon-sm` trailing button.
 */
export const PaneTabs = <T extends string = string>(
  props: PaneTabsProps<T>,
) => (
  <div
    data-slot="pane-tabs"
    data-testid={props["data-testid"]}
    className={cn(
      "border-border flex h-11 flex-none items-center gap-2 border-b px-2",
      props.className,
    )}
  >
    <Segmented
      size="sm"
      tone="neutral"
      aria-label={props["aria-label"]}
      className="min-w-0"
      options={props.tabs.map((tab) => ({ value: tab.id, label: tab.label }))}
      value={props.value}
      onChange={(id) => props.onChange(id as T)}
    />
    <div className="flex-1" />
    {props.trailing}
  </div>
);
