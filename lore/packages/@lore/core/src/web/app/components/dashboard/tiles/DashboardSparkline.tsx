import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import {
  type MouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { scaleSeries } from "./dashboardSeriesScale.ts";

export interface DashboardSparklineProps {
  /**
   * A reading with no `value` was not taken: the line goes straight to the
   * next one, which stays on its own date.
   */
  series: Array<{ at: string; value?: number }>;
  /**
   * Height in pixels, or absent to fill a parent that sizes it. The width is
   * always the container's.
   */
  height?: number;
  className?: string;
  /**
   * The wash under the line. `true` when absent.
   */
  fill?: boolean;
  /**
   * Start the line at its lowest reading instead of zero. See `scaleSeries`.
   */
  zoom?: boolean;
  /**
   * How the tooltip writes a reading. A plain number when absent.
   */
  format?: (value: number) => string;
}

/**
 * A line with an area fill under it, and its last reading emphasised.
 *
 * Drawn to scale from a zero baseline (`scaleSeries`). The SVG stretches to
 * its box with `preserveAspectRatio="none"`, so the stroke opts out of the
 * stretch with `non-scaling-stroke`; the endpoint is an HTML dot placed in
 * percent over it, because a circle inside a non-uniformly scaled SVG is an
 * ellipse.
 *
 * One colour, `currentColor`, so the parent decides it and both themes come
 * from the token.
 *
 * Hovered, the nearest day is marked with a dot like the last one, and a
 * tooltip gives its date and its count (#Q4239): the shape alone says
 * nothing of the numbers. Every tile that draws a sparkline gets it.
 *
 * The tooltip portals to `document.body` with `position: fixed` viewport
 * coordinates (#Q5522) so `DashboardCard`'s `overflow-hidden` body, sibling
 * tiles, and transformed hover-card ancestors (`MachineLoadCell`) never clip
 * or bury it.
 */
const DashboardSparkline = (props: DashboardSparklineProps) => {
  const { l } = useI18n();
  const [hovered, setHovered] = useState<SparklineHover | undefined>(undefined);
  const tooltipRef = useRef<HTMLSpanElement | null>(null);
  const taken = props.series.flatMap((point, index) =>
    point.value === undefined ? [] : [{ ...point, value: point.value, index }],
  );
  const values = taken.map((point) => point.value);
  const span = Math.max(props.series.length - 1, 1);
  const points = scaleSeries(
    values,
    props.zoom && values.length > 0 ? Math.min(...values) : 0,
  ).points.map((point, index) =>
    taken.length === props.series.length
      ? point
      : { ...point, x: (taken[index]!.index / span) * 100 },
  );
  const hover = hovered === undefined ? undefined : points[hovered.index];
  const hoverPoint = hovered === undefined ? undefined : taken[hovered.index];

  const anchorX =
    hovered && hover
      ? hovered.rect.left + (hover.x / 100) * hovered.rect.width
      : undefined;
  const anchorTop = hovered?.rect.top;
  const anchorBottom = hovered?.rect.bottom;

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 0;
  const initialLeft =
    anchorX === undefined
      ? 0
      : viewportWidth > 0
        ? Math.max(
            VIEWPORT_MARGIN,
            Math.min(viewportWidth - VIEWPORT_MARGIN, anchorX),
          )
        : anchorX;
  const initialTop = (anchorTop ?? 0) - TOOLTIP_GAP;

  useLayoutEffect(() => {
    const tip = tooltipRef.current;
    if (
      !tip ||
      anchorX === undefined ||
      anchorTop === undefined ||
      anchorBottom === undefined
    ) {
      return;
    }

    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    if (width <= 0 && height <= 0) {
      return;
    }

    const vw = typeof window !== "undefined" ? window.innerWidth : 0;
    const left =
      vw > 0
        ? Math.max(
            VIEWPORT_MARGIN,
            Math.min(
              Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN),
              anchorX - width / 2,
            ),
          )
        : anchorX - width / 2;

    const above = anchorTop - TOOLTIP_GAP - height;
    const top = above >= VIEWPORT_MARGIN ? above : anchorBottom + TOOLTIP_GAP;

    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tip.style.transform = "none";
  }, [anchorX, anchorTop, anchorBottom, hoverPoint?.at, hoverPoint?.value]);

  useEffect(() => {
    if (!hovered) return;
    const onScroll = () => setHovered(undefined);
    window.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [hovered !== undefined]);

  if (points.length === 0) return null;

  const line = points.map((p) => `${p.x},${p.y}`).join(" ");
  const area = `${points[0]!.x},100 ${line} ${points[points.length - 1]!.x},100`;
  const last = points[points.length - 1]!;

  // The nearest reading to the pointer, by its x.
  const onMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const ratio = (event.clientX - box.left) / box.width;
    let index = 0;
    points.forEach((point, at) => {
      if (
        Math.abs(point.x - ratio * 100) <
        Math.abs(points[index]!.x - ratio * 100)
      ) {
        index = at;
      }
    });
    setHovered((prev) =>
      prev &&
      prev.index === index &&
      prev.rect.left === box.left &&
      prev.rect.top === box.top &&
      prev.rect.width === box.width &&
      prev.rect.bottom === box.bottom
        ? prev
        : {
            index,
            rect: {
              left: box.left,
              top: box.top,
              width: box.width,
              bottom: box.bottom,
            },
          },
    );
  };

  return (
    <div
      className={cn(
        "text-primary relative w-full max-sm:min-h-11",
        props.className,
      )}
      style={props.height ? { height: props.height } : undefined}
      data-testid="dashboard-sparkline"
      onMouseMove={onMouseMove}
      onMouseLeave={() => setHovered(undefined)}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 size-full overflow-visible"
        aria-hidden
      >
        {props.fill === false ? null : (
          <polygon points={area} className="fill-current opacity-15" />
        )}
        <polyline
          points={line}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span
        data-testid="dashboard-sparkline-end"
        className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current"
        style={{ left: `${last.x}%`, top: `${last.y}%` }}
        aria-hidden
      />
      {hover && hoverPoint && (
        <>
          <span
            data-testid="dashboard-sparkline-hover"
            className="ring-background pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ring-2"
            style={{ left: `${hover.x}%`, top: `${hover.y}%` }}
            aria-hidden
          />
          {typeof document !== "undefined" &&
            createPortal(
              <span
                ref={tooltipRef}
                data-testid="dashboard-sparkline-tooltip"
                role="tooltip"
                className="bg-popover text-popover-foreground ring-foreground/10 pointer-events-none fixed z-[60] rounded-md px-2 py-1 text-xs whitespace-nowrap tabular-nums shadow-md ring-1"
                style={{
                  left: initialLeft,
                  top: initialTop,
                  transform: "translate(-50%, -100%)",
                }}
              >
                {l(hoverPoint.at, { date: "ll" })}:{" "}
                {props.format
                  ? props.format(hoverPoint.value)
                  : l(hoverPoint.value)}
              </span>,
              document.body,
            )}
        </>
      )}
    </div>
  );
};

interface SparklineHover {
  index: number;
  rect: {
    left: number;
    top: number;
    width: number;
    bottom: number;
  };
}

const VIEWPORT_MARGIN = 8;
const TOOLTIP_GAP = 6;

export default DashboardSparkline;
