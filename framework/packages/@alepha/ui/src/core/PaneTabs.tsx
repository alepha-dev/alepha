import type { KeyboardEvent, ReactNode } from "react";
import { useRef } from "react";

import { inlineArrowKey } from "./inlineArrowKey.ts";
import { cn } from "./utils.ts";

export interface PaneTab<T extends string = string> {
  id: T;
  label: ReactNode;
}

export interface PaneTabsProps<T extends string = string> {
  /**
   * Tabs rendered in order as pill buttons inside the 44 px header row.
   */
  tabs: PaneTab<T>[];
  /**
   * Currently active tab id.
   */
  value: T;
  /**
   * Called when the user picks a tab by click or keyboard navigation.
   */
  onChange: (id: T) => void;
  /**
   * Accessible label for the `role="tablist"` container.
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
 * The 44 px header tab row of a side inspector pane, shared by workspace
 * inspectors alongside `PaneRail` and `PaneResizer`.
 *
 * A 26 px (`h-6.5`) pill tab inside a 44 px (`h-11`) row sits 9 px from its
 * top and bottom edges, so the row uses `ps-2.25` (9 px) on the start edge
 * and `pe-2` (8 px, matching the inset of a 28 px `icon-sm` trailing button)
 * on the end edge.
 */
export const PaneTabs = <T extends string = string>(
  props: PaneTabsProps<T>,
) => {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeIndex = props.tabs.findIndex((t) => t.id === props.value);
  const tabStop = activeIndex >= 0 ? activeIndex : 0;

  const move = (nextIndex: number) => {
    const count = props.tabs.length;
    if (count === 0) return;
    const wrapped = ((nextIndex % count) + count) % count;
    const target = props.tabs[wrapped];
    if (!target) return;
    props.onChange(target.id);
    itemRefs.current[wrapped]?.focus();
  };

  const handleKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    switch (inlineArrowKey(event)) {
      case "ArrowRight":
        event.preventDefault();
        move(index + 1);
        return;
      case "ArrowLeft":
        event.preventDefault();
        move(index - 1);
        return;
      case "Home":
        event.preventDefault();
        move(0);
        return;
      case "End":
        event.preventDefault();
        move(props.tabs.length - 1);
        return;
      default:
    }
  };

  return (
    <div
      data-slot="pane-tabs"
      data-testid={props["data-testid"]}
      className={cn(
        "border-border flex h-11 flex-none items-center gap-2 border-b ps-2.25 pe-2",
        props.className,
      )}
    >
      <div
        role="tablist"
        aria-label={props["aria-label"]}
        className="flex min-w-0 items-center gap-0.5"
      >
        {props.tabs.map((tab, index) => {
          const active = tab.id === props.value;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={index === tabStop ? 0 : -1}
              data-slot="pane-tab"
              data-state={active ? "active" : "inactive"}
              onClick={() => props.onChange(tab.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={cn(
                "focus-visible:ring-ring/50 flex h-6.5 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2",
                active
                  ? "bg-hover text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      <div className="flex-1" />
      {props.trailing}
    </div>
  );
};
