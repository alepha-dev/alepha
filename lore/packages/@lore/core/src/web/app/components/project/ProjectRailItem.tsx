import {
  ContextMenu,
  ContextMenuTrigger,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  cn,
} from "@alepha/ui";
import { useSortableItem } from "@alepha/ui/sortable";
import { useAlepha, useStore } from "alepha/react";
import { Link, useRouter } from "alepha/react/router";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import type { DockStatusItem } from "../../../../api/schemas/dockStatusResponseSchema.ts";
import type { ProjectResource } from "../../../../api/schemas/projectResourceSchema.ts";
import { projectRailHoverDismissedAtom } from "../../atoms/projectRailHoverDismissedAtom.ts";
import {
  capabilityOption,
  hasCapability,
} from "../../helpers/projectCapabilities.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";
import { ProjectRailHoverCard } from "./ProjectRailHoverCard.tsx";

export interface ProjectRailItemProps {
  project: {
    id: number;
    title: string;
    slug: string;
    icon?: string | null;
    lastActivityAt?: string;
    openQuestCount?: number;
    capabilities?: ProjectResource["capabilities"];
  };
  /**
   * The project being looked at: full-height marker, ring, and scrolled into
   * view when the dock overflows.
   */
  active: boolean;
  /**
   * The faded slot of a current project that is not pinned (#E139): drawn
   * below the pins, saved nowhere, and neither dragged nor dropped onto.
   */
  temporary?: boolean;
  /**
   * Some icon of the dock is being dragged: no tooltip opens meanwhile.
   */
  dragging?: boolean;
  /**
   * Picked up by the keyboard, and moving with the arrows (#Q3438).
   */
  picked?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  /**
   * Describes the keyboard reorder to a screen reader.
   */
  describedBy?: string;
  /**
   * The right-click menu's content (`ProjectRailMenu`, #Q3439).
   */
  menu?: ReactNode;
  /**
   * The viewer's unread count in this project (#Q3981): a badge on the
   * icon, capped at 9+, and nothing at zero.
   */
  unread?: number;
  /**
   * What a screen reader hears for the badge, said after the title.
   */
  unreadLabel?: string;
  /**
   * Batched live counts for the project (#Q5394): drives the hover card and
   * the icon's subtle status dot.
   */
  status?: DockStatusItem;
  /**
   * Screen reader summary for the live status dot (running/stalled/alert).
   */
  statusLabel?: string;
}

/**
 * One project icon on the dock (#E139, #Q5394): a link to the project with an
 * interactive hover card showing live status and quick-jump links. A pinned
 * one is also a drag handle and a drop target for reordering the dock (#Q3438).
 */
export const ProjectRailItem = (props: ProjectRailItemProps) => {
  const alepha = useAlepha();
  const router = useRouter();
  const ref = useRef<HTMLDivElement | null>(null);
  const [dismissed, setDismissed] = useStore(projectRailHoverDismissedAtom);
  const [open, setOpen] = useState(false);
  const { project, active, status } = props;
  const dismissedHere = dismissed.projectId === project.id;
  const sortable = !props.temporary;
  const suppressed = Boolean(props.dragging || props.picked);
  const caps = { capabilities: project.capabilities ?? [] };
  const canPrompts = hasCapability(caps, "prompts");
  const downMonitors = capabilityOption(caps, "ship", "uptime")
    ? (status?.downMonitors ?? 0)
    : 0;
  const stalledJobs = canPrompts ? (status?.stalledJobs ?? 0) : 0;
  const runningJobs = canPrompts ? (status?.runningJobs ?? 0) : 0;
  const dotState =
    downMonitors > 0
      ? "alert"
      : stalledJobs > 0
        ? "stalled"
        : runningJobs > 0
          ? "running"
          : undefined;
  const ariaLabel = [
    project.title,
    props.unread && props.unreadLabel ? props.unreadLabel : undefined,
    props.statusLabel,
  ]
    .filter(Boolean)
    .join(", ");

  // The shared sortable item (#Q4128).
  const item = useSortableItem(project.id, { disabled: !sortable });
  const { isDragging, isOver } = item;

  // Clear local open state whenever drag or keyboard reorder suppresses the
  // hover card, so dropping does not pop it back open (#Q5394).
  if (suppressed && open) {
    setOpen(false);
  }

  // The middle of the dock scrolls when it overflows: the project being
  // looked at must not sit out of sight below the fold.
  useEffect(() => {
    if (active) {
      ref.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [active]);

  // If the pointer moved off this button while `ProjectView` was remounting on
  // a project switch, neither the old nor the new button saw `pointerleave`:
  // clear the dismissal on the first pointer move outside this slot (#Q5572).
  useEffect(() => {
    if (!dismissedHere) {
      return;
    }
    const onPointerMove = (event: PointerEvent) => {
      if (
        ref.current &&
        event.target instanceof Node &&
        !ref.current.contains(event.target)
      ) {
        setDismissed({});
      }
    };
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => document.removeEventListener("pointermove", onPointerMove);
  }, [dismissedHere, setDismissed]);

  const clearDismissed = () => {
    if (
      alepha.store.get(projectRailHoverDismissedAtom).projectId === project.id
    ) {
      setDismissed({});
    }
  };

  return (
    // The wrapper carries dnd-kit's refs and pointer listener: `Link`
    // forwards no ref. Only the pointer listener, not `attributes` nor the
    // keyboard one: the link is the
    // focusable element, and the keyboard reorder is the rail's own.
    <div
      ref={(node) => {
        ref.current = node;
        item.ref(node);
      }}
      // In the capture phase: the context-menu and tooltip triggers
      // inside handle `pointerdown` themselves, and a bubbling listener here
      // never heard it, so no drag ever started.
      onPointerDownCapture={item.onPointerDown}
      data-testid="project-rail-slot"
      style={item.style}
      className={cn(
        "relative flex shrink-0 touch-none",
        isDragging && "cursor-grabbing",
      )}
    >
      <ContextMenu>
        <ContextMenuTrigger render={<div className="flex" />}>
          <HoverCard
            // A hover card left open when a drag or keyboard reorder starts
            // would ride along with the pointer: shut while suppressed.
            open={open && !suppressed && !dismissedHere}
            onOpenChange={(next) => {
              if (
                next &&
                (suppressed ||
                  alepha.store.get(projectRailHoverDismissedAtom).projectId ===
                    project.id)
              ) {
                return;
              }
              setOpen(next);
            }}
          >
            <HoverCardTrigger
              delay={250}
              render={
                <Link
                  href={router.path("project", {
                    params: { projectSlug: project.slug },
                  })}
                  aria-label={ariaLabel}
                  aria-current={active ? "page" : undefined}
                  aria-describedby={sortable ? props.describedBy : undefined}
                  aria-pressed={props.picked ? true : undefined}
                  data-testid={
                    props.temporary
                      ? "project-rail-temporary"
                      : "project-rail-item"
                  }
                  data-project-id={project.id}
                  draggable={false}
                  onKeyDown={props.onKeyDown}
                  onClick={() => {
                    setDismissed({ projectId: project.id });
                    setOpen(false);
                  }}
                  onPointerLeave={clearDismissed}
                  onMouseLeave={clearDismissed}
                  className={cn(
                    "group/rail relative flex shrink-0 rounded-2xl",
                    props.temporary && "opacity-50 hover:opacity-100",
                  )}
                />
              }
            >
              {/* The marker on the rail's edge: full height on the current
                  project, a short notch under the pointer elsewhere. */}
              <span
                aria-hidden
                className={cn(
                  "bg-foreground absolute top-1/2 -left-3 w-1 -translate-y-1/2 rounded-r-full transition-[height] duration-150",
                  active ? "h-8" : "h-0 group-hover/rail:h-4",
                )}
              />
              <ProjectIcon
                fileId={project.icon}
                title={project.title}
                seed={project.slug}
                className={cn(
                  "size-10 transition-[border-radius] duration-150",
                  active
                    ? "ring-ring/40 rounded-xl ring-2"
                    : "rounded-2xl group-hover/rail:rounded-xl",
                  // Where a drop lands, and what the keyboard holds.
                  (isOver || props.picked) && "ring-primary ring-2",
                  isDragging && "opacity-70 shadow-lg",
                )}
              />
              {props.unread ? (
                <span
                  aria-hidden
                  data-testid="project-rail-badge"
                  className="bg-danger text-danger-foreground ring-sidebar absolute -end-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums ring-2"
                >
                  {props.unread > 9 ? "9+" : props.unread}
                </span>
              ) : null}
              {dotState && (
                <span
                  aria-hidden
                  data-testid="project-rail-status-dot"
                  data-state={dotState}
                  className={cn(
                    "ring-sidebar absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full ring-2",
                    dotState === "alert" && "bg-danger",
                    dotState === "stalled" && "bg-warning",
                    dotState === "running" &&
                      "bg-success animate-pulse motion-reduce:animate-none",
                  )}
                />
              )}
            </HoverCardTrigger>
            <HoverCardContent
              side="right"
              sideOffset={10}
              arrow
              className="w-64 p-3"
              data-testid="project-rail-hover-card"
            >
              <ProjectRailHoverCard
                project={project}
                unread={props.unread}
                status={status}
                onNavigate={() => setOpen(false)}
              />
            </HoverCardContent>
          </HoverCard>
        </ContextMenuTrigger>
        {props.menu}
      </ContextMenu>
    </div>
  );
};
