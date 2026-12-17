import { cn, textLinkClassName } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import type { CSSProperties, DragEvent } from "react";

import type { DashboardCardResource } from "../../../../api/schemas/dashboardCardResourceSchema.ts";
import type { DashboardCardValue as CardValue } from "../../../../api/schemas/dashboardCardValueSchema.ts";
import type { DashboardPresentation } from "../../../../api/schemas/DashboardMetricCatalog.ts";
import type { I18n } from "../../services/I18n.ts";
import DashboardCardMenu from "./DashboardCardMenu.tsx";
import {
  dashboardFilterChipKeys,
  dashboardFilterChipLabels,
} from "./dashboardChips.ts";
import { dashboardMetricIcon } from "./dashboardMetricIcon.ts";
import DashboardTileBody from "./tiles/DashboardTileBody.tsx";

export interface DashboardCardProps {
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
  onChangeScope: () => void;
  /**
   * Set the tile's width (columns) and height (rows), from the card menu.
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
  const { tr } = useI18n<I18n, "en">();
  // Untyped on purpose: this navigates to a name or href a module
  // supplies at runtime (a registry entry, a search row), which core's
  // registered routers cannot name.
  const router = useRouter<any>();
  const Icon = dashboardMetricIcon(props.icon);
  const link = props.value?.link;
  // Defaults to true so home, which has no rank to read, is untouched.
  const canEdit = props.canEdit ?? true;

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
  const effectivePresentation = props.value?.presentation ?? props.presentation;
  const rowsInteractive =
    (effectivePresentation === "list" ||
      effectivePresentation === "feed" ||
      effectivePresentation === "status" ||
      effectivePresentation === "table") &&
    (props.value?.rows?.length ?? 0) > 0;

  const body = (
    <DashboardTileBody
      card={props.card}
      value={props.value}
      presentation={props.presentation}
      chartStyle={props.chartStyle}
    />
  );

  const open = () => {
    if (!link) return;
    void router.push(link.route, {
      params: link.params,
      query: link.query,
    });
  };

  return (
    <div
      data-testid="dashboard-card"
      data-metric={props.card.metric}
      data-slot={props.card.slot}
      draggable={(canEdit && props.armed) || undefined}
      onDragStart={props.onDragStart}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onDragEnd={props.onDragEnd}
      // Width and height as variables, applied from `sm` up only: at phone
      // width the grid is one column and every tile one row (#Q2651), and an
      // inline `span 2` there would add an implicit column off the screen.
      style={
        {
          "--tile-cols": props.card.size,
          "--tile-rows": props.card.height ?? 1,
        } as CSSProperties
      }
      // The edge is the kit's one border (feedback #P2179): `--border` at
      // rest, `--border-hover` under the pointer, eased on the same default
      // duration and curve as a field's `transition-colors`. Read from the
      // tokens, never restated, and drawn as an inset shadow because
      // drag-over swaps it for the 2px primary ring - which is why hover is
      // off while `over`, so the ring always wins.
      className={cn(
        "group/tile bg-card relative flex h-full flex-col gap-2.5 rounded-xl p-3.5 shadow-[inset_0_0_0_1px_var(--border)] transition-shadow sm:[grid-column:span_var(--tile-cols)] sm:[grid-row:span_var(--tile-rows)]",
        !props.over && "hover:shadow-[inset_0_0_0_1px_var(--border-hover)]",
        props.dragging && "opacity-45",
        props.over && "shadow-[inset_0_0_0_2px_var(--primary)]",
        // A tile with nothing to show keeps the card it always was (#Q4402):
        // its body says so, gently. Only a tile the reader may not read is
        // dimmed and dashed, a slot rather than a measurement, and only a
        // curator sees one.
        props.value?.empty === "noAccess" &&
          "border-border border border-dashed bg-transparent opacity-70 shadow-none hover:shadow-none",
      )}
    >
      {/* A drag affordance, pointer-only by nature; the card it belongs to is reachable and actionable by keyboard on its own. */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        className={cn(
          "flex shrink-0 items-center gap-2",
          canEdit && "cursor-grab active:cursor-grabbing",
        )}
        onMouseDown={canEdit ? props.onArm : undefined}
        onMouseUp={canEdit ? props.onDisarm : undefined}
        title={canEdit ? tr("dashboard.card.drag") : undefined}
      >
        <Icon className="text-muted-foreground size-3.5 shrink-0" />
        <span className="text-muted-foreground truncate text-[11.5px] font-medium tracking-[0.05em] uppercase">
          {tr(props.labelKey)}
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
        <div className="flex shrink-0 flex-wrap gap-[5px]">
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
          className="flex min-h-0 w-full flex-1 flex-col items-start justify-start gap-1.5 overflow-hidden text-left"
        >
          {body}
        </button>
      ) : (
        <div className="flex min-h-0 w-full flex-1 flex-col items-start justify-start gap-1.5 overflow-hidden">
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
              )}
            >
              {tr("dashboard.card.seeAll")}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default DashboardCard;
