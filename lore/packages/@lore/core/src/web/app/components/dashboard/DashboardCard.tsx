import { cn, textLinkClassName } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import type {
  CSSProperties,
  DragEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useEffect, useRef, useState } from "react";

import type { DashboardCardResource } from "../../../../api/schemas/dashboardCardResourceSchema.ts";
import type { DashboardCardValue as CardValue } from "../../../../api/schemas/dashboardCardValueSchema.ts";
import type { DashboardPresentation } from "../../../../api/schemas/DashboardMetricCatalog.ts";
import type { StoredCard } from "../../../../schemas/cards/storedCardSchema.ts";
import DashboardCardMenu from "./DashboardCardMenu.tsx";
import {
  dashboardFilterChipKeys,
  dashboardFilterChipLabels,
} from "./dashboardChips.ts";
import { dashboardMetricIcon } from "./dashboardMetricIcon.ts";
import {
  computeResizedTile,
  type DashboardGridMetrics,
  type DashboardResizeAxis,
  measureDashboardGrid,
} from "./dashboardResize.ts";
import DashboardTileBody from "./tiles/DashboardTileBody.tsx";

export interface DashboardCardProps {
  className?: string;
  card: DashboardCardResource;
  /**
   * Absent until the first resolve returns.
   */
  value?: CardValue;
  /**
   * i18n key for the metric's title, from the catalogue.
   */
  labelKey: string;
  /**
   * lucide id for the metric's icon, from the catalogue.
   */
  icon: string;
  /**
   * How this metric renders its figure, from the catalogue. A `progress`
   * metric's number is a percentage and is drawn as one.
   */
  presentation?: DashboardPresentation;
  /**
   * A `chart` metric's drawing, from the catalogue.
   */
  chartStyle?: "area" | "bars";
  /**
   * The project this board belongs to, on a project board.
   *
   * ⚠️ It exists for ONE rule, and the rule is mechanical rather than a
   * judgement: a project-board card that points at the project stores
   * `kind: "projects", projectIds: [thisProject]`, so `scopeNames` answers the
   * project's own title and every card on the board would wear the same chip.
   * The chip is suppressed for exactly that scope and kept for an app, an
   * epic or a release, which genuinely differ from one card to the next.
   */
  boardProjectId?: number;
  /**
   * Whether the viewer may curate the board. `false` renders no menu and no
   * drag affordance at all, rather than disabled ones.
   */
  canEdit?: boolean;
  /**
   * Whether a mousedown on this card's header has armed it for dragging.
   *
   * `draggable` is toggled rather than left on: a permanently draggable card
   * cannot be clicked, because the browser starts a drag on the first pixel
   * of movement and the click never lands.
   */
  armed: boolean;
  dragging: boolean;
  over: boolean;
  onArm: () => void;
  onDisarm: () => void;
  onDragStart: () => void;
  onDragOver: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
  onDragEnd: () => void;
  /**
   * Absent for a tile with no scope to choose (a Bot card, #Q5928).
   */
  onChangeScope?: () => void;
  /**
   * Set the tile's width (columns) and height (rows), from the card menu or
   * edge/corner drag-to-resize (#Q5640).
   */
  onResize?: (size: { size: number; height: number }) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  /**
   * True while a card write runs: the menu's writes are held until it lands,
   * since `run()` would drop a second one in silence (#E59 rule 10).
   */
  busy?: boolean;
}

/**
 * One tile.
 *
 * ## Drag comes from the header, not the whole card
 *
 * `draggable` is armed on mousedown over the header strip and disarmed on
 * mouseup, exactly as the mockup does it. Without that, a card whose body is
 * a link cannot be clicked: the browser starts a drag on the first pixel of
 * movement and the click never lands.
 *
 * Native HTML5 drag rather than `@dnd-kit`, which the kanban board uses. The
 * board needs cross-column transfer, drop-zone hit-testing and a lifecycle
 * gate; this is a flat list reordering itself, `@dnd-kit/sortable` is not a
 * dependency of this app, and the mockup was drawn with the native events.
 *
 * ## The whole tile is the drill-through
 *
 * A card with a `link` is a button over its own body. Cards without one (a
 * failed resolve, or a visitors card with no beacon app) are inert rather
 * than clickable-but-dead, because a link to a 404 is worse than no link.
 */
const DashboardCard = (props: DashboardCardProps) => {
  const { tr } = useI18n();
  // Untyped on purpose: this navigates to a name or href a module
  // supplies at runtime (a registry entry, a search row), which core's
  // registered routers cannot name.
  const router = useRouter<any>();
  const Icon = dashboardMetricIcon(props.icon);
  const link = props.value?.link;
  // Defaults to true so home, which has no rank to read, is untouched.
  const canEdit = props.canEdit ?? true;
  const canResize = canEdit && Boolean(props.onResize);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [resizePreview, setResizePreview] = useState<
    { axis: DashboardResizeAxis; size: number; height: number } | undefined
  >(undefined);
  const resizeSessionRef = useRef<ResizeSession | undefined>(undefined);
  const onResizeRef = useRef(props.onResize);
  onResizeRef.current = props.onResize;
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<
    ReturnType<typeof setTimeout> | undefined
  >(undefined);

  const isResizing = resizePreview !== undefined;
  const displaySize = resizePreview?.size ?? props.card.size;
  const displayHeight = resizePreview?.height ?? props.card.height ?? 1;

  const updateResizeFromPoint = (clientX: number, clientY: number) => {
    const session = resizeSessionRef.current;
    if (!session) return;
    const next = computeResizedTile({
      axis: session.axis,
      startSize: session.startSize,
      startHeight: session.startHeight,
      deltaX: clientX - session.startX,
      deltaY: clientY - session.startY,
      metrics: session.metrics,
    });
    if (
      next.size !== session.current.size ||
      next.height !== session.current.height
    ) {
      session.current = next;
      setResizePreview({ axis: session.axis, ...next });
    }
  };

  const finishResize = (commit: boolean) => {
    const session = resizeSessionRef.current;
    if (!session) return;
    resizeSessionRef.current = undefined;
    session.cleanup();
    try {
      if (
        typeof session.target.hasPointerCapture !== "function" ||
        session.target.hasPointerCapture(session.pointerId)
      ) {
        session.target.releasePointerCapture(session.pointerId);
      }
    } catch {
      // Ignore when capture was already released or unavailable (e.g. jsdom).
    }
    setResizePreview(undefined);
    suppressClickRef.current = true;
    if (suppressClickTimerRef.current !== undefined) {
      clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = setTimeout(() => {
      suppressClickRef.current = false;
      suppressClickTimerRef.current = undefined;
    }, 0);
    if (
      commit &&
      (session.current.size !== session.startSize ||
        session.current.height !== session.startHeight)
    ) {
      onResizeRef.current?.(session.current);
    }
  };

  const startResize = (
    axis: DashboardResizeAxis,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!canResize || props.busy || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    props.onDisarm();
    if (resizeSessionRef.current) {
      finishResize(false);
    }

    const cardEl = cardRef.current;
    const startSize = props.card.size;
    const startHeight = props.card.height ?? 1;
    const metrics = measureDashboardGrid(
      cardEl?.parentElement,
      cardEl,
      startSize,
    );
    const target = event.currentTarget;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in jsdom have no active pointer to capture.
    }

    const onWindowMove = (nativeEvent: PointerEvent) => {
      const active = resizeSessionRef.current;
      if (!active || active.pointerId !== nativeEvent.pointerId) return;
      updateResizeFromPoint(nativeEvent.clientX, nativeEvent.clientY);
    };
    const onWindowUp = (nativeEvent: PointerEvent) => {
      const active = resizeSessionRef.current;
      if (!active || active.pointerId !== nativeEvent.pointerId) return;
      finishResize(true);
    };
    const onWindowCancel = (nativeEvent: PointerEvent) => {
      const active = resizeSessionRef.current;
      if (!active || active.pointerId !== nativeEvent.pointerId) return;
      finishResize(false);
    };
    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowUp);
    window.addEventListener("pointercancel", onWindowCancel);

    resizeSessionRef.current = {
      pointerId: event.pointerId,
      axis,
      startX: event.clientX,
      startY: event.clientY,
      startSize,
      startHeight,
      metrics,
      current: { size: startSize, height: startHeight },
      target,
      cleanup: () => {
        window.removeEventListener("pointermove", onWindowMove);
        window.removeEventListener("pointerup", onWindowUp);
        window.removeEventListener("pointercancel", onWindowCancel);
      },
    };
    setResizePreview({ axis, size: startSize, height: startHeight });
  };

  const handleResizePointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    updateResizeFromPoint(event.clientX, event.clientY);
  };

  const handleResizePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    finishResize(true);
  };

  const handleResizePointerCancel = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.stopPropagation();
    finishResize(false);
  };

  const handleLostPointerCapture = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    finishResize(false);
  };

  useEffect(() => {
    if (!canResize && resizeSessionRef.current) {
      finishResize(false);
    }
  }, [canResize]);

  useEffect(() => {
    return () => {
      const session = resizeSessionRef.current;
      if (session) {
        resizeSessionRef.current = undefined;
        session.cleanup();
      }
      if (suppressClickTimerRef.current !== undefined) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = undefined;
      }
      suppressClickRef.current = false;
    };
  }, []);

  const scopeChip = (() => {
    if (props.card.scope.kind === "all") return tr("dashboard.scope.all");
    if (props.card.scope.kind === "viewer") return tr("dashboard.scope.you");
    if (
      props.boardProjectId !== undefined &&
      props.card.scope.kind === "projects" &&
      (props.card.scope.projectIds ?? []).length === 1 &&
      props.card.scope.projectIds?.[0] === props.boardProjectId
    ) {
      // The board's own project. See `boardProjectId`.
      return undefined;
    }
    const names = props.value?.scopeNames ?? [];
    if (names.length === 1) return names[0];
    if (names.length === 0) return undefined;
    return tr(
      props.card.scope.kind === "apps"
        ? "dashboard.scope.apps"
        : "dashboard.scope.projects",
      { args: [String(names.length)] },
    );
  })();

  const filterChipLabels = dashboardFilterChipLabels(props.card);
  const filterChipKeys = dashboardFilterChipKeys(props.card);
  const hasChips =
    !!scopeChip || filterChipLabels.length > 0 || filterChipKeys.length > 0;

  /**
   * A tile whose body holds row links or a vertical scrollbar cannot sit inside
   * a `<button>`: nested buttons are invalid HTML and dragging/clicking a
   * scrollbar would trigger card navigation. Its drill-through moves to a
   * pinned "See all" link under the rows.
   */
  const effectivePresentation =
    (props.value?.ok && !props.value.empty
      ? props.value.presentation
      : undefined) ?? props.presentation;
  const isScrollablePresentation =
    effectivePresentation === "list" ||
    effectivePresentation === "feed" ||
    effectivePresentation === "status" ||
    effectivePresentation === "table";
  // A Bot card is its own content (#Q5928): it draws, and scrolls, before
  // any resolve.
  const held =
    effectivePresentation === "card"
      ? (props.card.filters.card as StoredCard | undefined)
      : undefined;
  const scrollableBody =
    !!held ||
    (Boolean(props.value?.ok && !props.value.empty) &&
      isScrollablePresentation);
  const tableCellsCount = Array.isArray(props.value?.detail?.cells)
    ? props.value.detail.cells.length
    : 0;
  const rowsInteractive =
    scrollableBody &&
    ((props.value?.rows?.length ?? 0) > 0 ||
      (effectivePresentation === "table" && tableCellsCount > 0));

  const body = (
    <DashboardTileBody
      card={props.card}
      value={props.value}
      presentation={props.presentation}
      chartStyle={props.chartStyle}
    />
  );

  const open = () => {
    if (!link || resizeSessionRef.current || suppressClickRef.current) return;
    void router.push(link.route, {
      params: link.params,
      query: link.query,
    });
  };

  const stopResizeConflict = (event: {
    preventDefault?: () => void;
    stopPropagation: () => void;
  }) => {
    event.preventDefault?.();
    event.stopPropagation();
  };

  return (
    <div
      ref={cardRef}
      data-testid="dashboard-card"
      data-metric={props.card.metric}
      data-slot={props.card.slot}
      data-resizing={isResizing ? "true" : undefined}
      draggable={(canEdit && props.armed && !isResizing) || undefined}
      onDragStart={props.onDragStart}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onDragEnd={props.onDragEnd}
      // Width and height as variables, applied from `sm` up only: at phone
      // width the grid is one column and every tile one row (#Q2651), and an
      // inline `span 2` there would add an implicit column off the screen.
      style={
        {
          "--tile-cols": displaySize,
          "--tile-rows": displayHeight,
        } as CSSProperties
      }
      // The edge is the kit's one border (feedback #P2179): `--border` at
      // rest, `--border-hover` under the pointer, eased on the same default
      // duration and curve as a field's `transition-colors`. Read from the
      // tokens, never restated, and drawn as an inset shadow because
      // drag-over swaps it for the 2px primary ring - which is why hover is
      // off while `over`, so the ring always wins.
      className={cn(
        "group/tile bg-card relative flex h-full flex-col gap-2.5 rounded-xl py-3.5 shadow-[inset_0_0_0_1px_var(--border)] transition-shadow max-sm:max-h-[420px] sm:[grid-column:span_var(--tile-cols)] sm:[grid-row:span_var(--tile-rows)]",
        !(props.over || isResizing) &&
          "hover:shadow-[inset_0_0_0_1px_var(--border-hover)]",
        props.dragging && "opacity-45",
        (props.over || isResizing) && "shadow-[inset_0_0_0_2px_var(--primary)]",
        isResizing && "select-none",
        // A tile with nothing to show keeps the card it always was (#Q4402):
        // its body says so, gently. Only a tile the reader may not read is
        // dimmed and dashed, a slot rather than a measurement, and only a
        // curator sees one.
        props.value?.empty === "noAccess" &&
          "border-border border border-dashed bg-transparent opacity-70 shadow-none hover:shadow-none",
        props.className,
      )}
    >
      {/* A drag affordance, pointer-only by nature; the card it belongs to is reachable and actionable by keyboard on its own. */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        className={cn(
          "flex shrink-0 items-center gap-2 px-3.5",
          canEdit && "cursor-grab active:cursor-grabbing",
        )}
        onMouseDown={canEdit && !isResizing ? props.onArm : undefined}
        onMouseUp={canEdit ? props.onDisarm : undefined}
        title={canEdit ? tr("dashboard.card.drag") : undefined}
      >
        <Icon className="text-muted-foreground size-3.5 shrink-0" />
        <span className="text-muted-foreground truncate text-[11.5px] font-medium tracking-[0.05em] uppercase">
          {/* Several Bot cards on one board would all read the same. */}
          {held?.title || tr(props.labelKey)}
          {/* What one card of a metric shows when several sit on a board,
              by key: `Host usage · Disk %` (#Q4425). */}
          {typeof props.value?.detail?.subtitle === "string" &&
            ` · ${tr(`dashboard.subtitle.${props.value.detail.subtitle}`)}`}
        </span>
        <span className="flex-1" />
        {/* ⚠️ ABSENT without the permission, never disabled. A greyed kebab
            advertises a board this reader cannot curate; the empty state says
            who can, once, instead.

            Shown on hover, the way Cloudflare's dashboard tiles do it: the
            header is always there, title on the left, and the actions fade in
            over the tile the pointer is on. Also on keyboard focus, and kept
            while its own menu is open, since the pointer leaves the tile to
            reach the menu. The whole header is the drag handle, so no grip
            icon is drawn. */}
        {canEdit && (
          <div className="flex shrink-0 items-center opacity-0 transition-opacity group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 has-[[data-popup-open]]:opacity-100">
            <DashboardCardMenu
              onChangeScope={props.onChangeScope}
              size={props.card.size}
              height={props.card.height ?? 1}
              onResize={props.onResize}
              onDuplicate={props.onDuplicate}
              onRemove={props.onRemove}
              busy={props.busy}
            />
          </div>
        )}
      </div>
      {/* Only when there is a chip: an empty row still costs the card's gap,
          which a chart tile needs for its footer. */}
      {hasChips && (
        <div className="flex shrink-0 flex-wrap gap-[5px] px-3.5">
          {scopeChip && (
            <span className="bg-muted inline-flex h-[19px] items-center rounded-full px-[7px] text-[11px]">
              {scopeChip}
            </span>
          )}
          {filterChipLabels.map((label) => (
            <span
              key={label}
              className="bg-muted inline-flex h-[19px] items-center rounded-full px-[7px] text-[11px]"
            >
              {label}
            </span>
          ))}
          {filterChipKeys.map((key) => (
            <span
              key={key}
              className="bg-muted inline-flex h-[19px] items-center rounded-full px-[7px] text-[11px]"
            >
              {tr(key)}
            </span>
          ))}
        </div>
      )}
      {link && !rowsInteractive ? (
        <button
          type="button"
          onClick={open}
          data-testid="dashboard-card-open"
          className={cn(
            "flex min-h-0 w-full flex-1 flex-col items-start justify-start gap-1.5 overflow-hidden text-left",
            scrollableBody ? "pr-px" : "px-3.5",
          )}
        >
          {body}
        </button>
      ) : (
        <div
          className={cn(
            "flex min-h-0 w-full flex-1 flex-col items-start justify-start gap-1.5 overflow-hidden",
            scrollableBody ? "pr-px" : "px-3.5",
          )}
        >
          {body}
          {link && (
            <button
              type="button"
              onClick={open}
              data-testid="dashboard-card-open"
              // The standard text link (#Q4444): muted at rest, so hovering
              // to the foreground is a visible change. `pb-1` keeps its
              // underline, drawn 4px under the baseline, inside the tile's
              // `overflow-hidden` body, which cut it off at the bottom edge.
              className={cn(
                textLinkClassName,
                "mt-auto shrink-0 cursor-pointer pb-1 text-xs",
                scrollableBody && "mx-3.5",
              )}
            >
              {tr("dashboard.card.seeAll")}
            </button>
          )}
        </div>
      )}
      {isResizing && (
        <span
          aria-hidden="true"
          data-testid="dashboard-card-resize-badge"
          className="bg-primary text-primary-foreground pointer-events-none absolute right-2 bottom-2 z-30 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums shadow-sm"
        >
          {`${displaySize}×${displayHeight}`}
        </span>
      )}
      {/* Pointer-only drag-to-resize handles along the outer edges, hidden
          below `sm:` where the grid is one column and one row per tile. The
          card menu's Size presets stay the keyboard-accessible path (#Q5640). */}
      {canResize && (
        <>
          <div
            aria-hidden="true"
            data-testid="dashboard-card-resize-right"
            onPointerDown={(event) => startResize("right", event)}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerUp}
            onPointerCancel={handleResizePointerCancel}
            onLostPointerCapture={handleLostPointerCapture}
            onMouseDown={(event) => {
              event.stopPropagation();
              props.onDisarm();
            }}
            onClick={stopResizeConflict}
            onDragStart={stopResizeConflict}
            className={cn(
              "group/handle absolute top-3 -right-2 bottom-4 z-10 hidden w-2 touch-none items-center justify-center sm:flex",
              props.busy ? "pointer-events-none" : "cursor-ew-resize",
            )}
          >
            <span
              className={cn(
                "bg-border group-hover/handle:bg-primary h-8 w-1 rounded-full opacity-0 transition-opacity group-hover/handle:opacity-100",
                (resizePreview?.axis === "right" ||
                  resizePreview?.axis === "corner") &&
                  "bg-primary opacity-100",
              )}
            />
          </div>
          <div
            aria-hidden="true"
            data-testid="dashboard-card-resize-bottom"
            onPointerDown={(event) => startResize("bottom", event)}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerUp}
            onPointerCancel={handleResizePointerCancel}
            onLostPointerCapture={handleLostPointerCapture}
            onMouseDown={(event) => {
              event.stopPropagation();
              props.onDisarm();
            }}
            onClick={stopResizeConflict}
            onDragStart={stopResizeConflict}
            className={cn(
              "group/handle absolute right-4 -bottom-1 left-3 z-10 hidden h-2.5 touch-none items-center justify-center sm:flex",
              props.busy ? "pointer-events-none" : "cursor-ns-resize",
            )}
          >
            <span
              className={cn(
                "bg-border group-hover/handle:bg-primary h-1 w-8 rounded-full opacity-0 transition-opacity group-hover/handle:opacity-100",
                (resizePreview?.axis === "bottom" ||
                  resizePreview?.axis === "corner") &&
                  "bg-primary opacity-100",
              )}
            />
          </div>
          <div
            aria-hidden="true"
            data-testid="dashboard-card-resize-corner"
            onPointerDown={(event) => startResize("corner", event)}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerUp}
            onPointerCancel={handleResizePointerCancel}
            onLostPointerCapture={handleLostPointerCapture}
            onMouseDown={(event) => {
              event.stopPropagation();
              props.onDisarm();
            }}
            onClick={stopResizeConflict}
            onDragStart={stopResizeConflict}
            className={cn(
              "group/handle absolute -right-1 -bottom-1 z-20 hidden size-5 touch-none sm:flex",
              props.busy ? "pointer-events-none" : "cursor-nwse-resize",
            )}
          >
            <span
              className={cn(
                "border-muted-foreground/45 group-hover/handle:border-primary pointer-events-none absolute right-1.5 bottom-1.5 size-3 rounded-br-[10px] border-r-2 border-b-2 opacity-0 transition-opacity group-hover/handle:opacity-100 group-hover/tile:opacity-65",
                resizePreview?.axis === "corner" &&
                  "border-primary opacity-100",
              )}
            />
          </div>
        </>
      )}
    </div>
  );
};

interface ResizeSession {
  pointerId: number;
  axis: DashboardResizeAxis;
  startX: number;
  startY: number;
  startSize: number;
  startHeight: number;
  metrics: DashboardGridMetrics;
  current: { size: number; height: number };
  target: HTMLDivElement;
  cleanup: () => void;
}

export default DashboardCard;
