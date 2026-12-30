import { cn, SidebarMenuItem } from "@alepha/ui";
import { useSortableItem } from "@alepha/ui/sortable";
import type { ReactNode } from "react";

export interface AgentsSessionItemProps {
  id: string;
  draggable: boolean;
  /**
   * Picked up from the keyboard.
   */
  picked: boolean;
  children: ReactNode;
}

/**
 * One session's place in the Bots sidebar (#Q6599): what a drag starts from,
 * and where another one lands, drawn as a line above it.
 *
 * A mouse drags it at once, a finger after a long press, so that a swipe
 * still scrolls the list. What moves is the sidebar's `DragOverlay`: the row
 * itself stays in place, faded.
 */
const AgentsSessionItem = (props: AgentsSessionItemProps) => {
  const item = useSortableItem(props.id, { disabled: !props.draggable });
  return (
    <SidebarMenuItem
      ref={item.ref}
      data-testid="assistant-rail-item"
      data-draggable={props.draggable ? "true" : "false"}
      data-drop-before={item.isOver ? "true" : undefined}
      // Captured, so the row's own buttons do not swallow the press. React
      // sends what happens in the row's open menu here too: not a drag.
      onPointerDownCapture={(event) => {
        if (event.pointerType === "touch") return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        item.onPointerDown?.(event);
      }}
      onTouchStartCapture={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        item.onTouchStart?.(event);
      }}
      className={cn(
        "group/session relative rounded-md",
        props.draggable && "select-none [-webkit-touch-callout:none]",
        item.isDragging && "opacity-50",
        props.picked && "ring-ring ring-2",
      )}
    >
      {item.isOver && (
        <span
          aria-hidden="true"
          data-testid="agents-drop-line"
          className="bg-primary pointer-events-none absolute inset-x-1 -top-px z-10 h-0.5 rounded-full"
        />
      )}
      {props.children}
    </SidebarMenuItem>
  );
};

export default AgentsSessionItem;
