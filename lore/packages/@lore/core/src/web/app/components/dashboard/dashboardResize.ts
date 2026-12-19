export type DashboardResizeAxis = "right" | "bottom" | "corner";

export interface DashboardGridMetrics {
  columnWidth: number;
  columnGap: number;
  columnCount: number;
  rowHeight: number;
  rowGap: number;
}

export const DASHBOARD_ROW_HEIGHT = 168;
export const DASHBOARD_GRID_GAP = 12;
export const DASHBOARD_MIN_COL_WIDTH = 216;
export const DASHBOARD_MAX_COL_WIDTH = 300;
export const DASHBOARD_MAX_SIZE = 3;
export const DASHBOARD_MAX_HEIGHT = 2;

/**
 * The sizes a tile may take: width in columns, height in rows. Shared by
 * `DashboardCardMenu` (keyboard-accessible presets) and `DashboardCard`
 * drag-to-resize clamping so both surfaces agree on the bounds (#Q5640).
 */
export const DASHBOARD_SIZE_PRESETS = [
  { size: 1, height: 1 },
  { size: 2, height: 1 },
  { size: 3, height: 1 },
  { size: 1, height: 2 },
  { size: 2, height: 2 },
  { size: 3, height: 2 },
] as const;

/**
 * Measure the live CSS Grid track dimensions of a `DashboardGrid` container so
 * drag-to-resize snaps accurately at any container width (#Q5640).
 */
export const measureDashboardGrid = (
  grid: HTMLElement | null | undefined,
  card?: HTMLElement | null,
  currentSize = 1,
): DashboardGridMetrics => {
  const style =
    grid && typeof window !== "undefined"
      ? window.getComputedStyle(grid)
      : undefined;

  const parsedColGap = style ? Number.parseFloat(style.columnGap) : Number.NaN;
  const parsedRowGap = style ? Number.parseFloat(style.rowGap) : Number.NaN;
  const parsedRowHeight = style
    ? Number.parseFloat(style.gridAutoRows)
    : Number.NaN;

  const columnGap =
    Number.isFinite(parsedColGap) && parsedColGap >= 0
      ? parsedColGap
      : DASHBOARD_GRID_GAP;
  const rowGap =
    Number.isFinite(parsedRowGap) && parsedRowGap >= 0
      ? parsedRowGap
      : DASHBOARD_GRID_GAP;
  const rowHeight =
    Number.isFinite(parsedRowHeight) && parsedRowHeight > 0
      ? parsedRowHeight
      : DASHBOARD_ROW_HEIGHT;

  const rawCols = style?.gridTemplateColumns?.trim() ?? "";
  const tracks = rawCols
    ? rawCols
        .split(/\s+/)
        .filter((token) => token.endsWith("px"))
        .map((token) => Number.parseFloat(token))
        .filter((n) => Number.isFinite(n) && n > 0)
    : [];

  if (tracks.length > 0) {
    const columnWidth =
      tracks.reduce((sum, width) => sum + width, 0) / tracks.length;
    return {
      columnWidth,
      columnGap,
      columnCount: tracks.length,
      rowHeight,
      rowGap,
    };
  }

  const gridWidth = grid?.getBoundingClientRect().width ?? 0;
  if (gridWidth > 0) {
    const minTrack = Math.min(
      DASHBOARD_MAX_COL_WIDTH,
      Math.max(DASHBOARD_MIN_COL_WIDTH, gridWidth * 0.15),
    );
    const columnCount = Math.max(
      1,
      Math.floor((gridWidth + columnGap) / (minTrack + columnGap)),
    );
    const columnWidth =
      (gridWidth - columnGap * (columnCount - 1)) / columnCount;
    return { columnWidth, columnGap, columnCount, rowHeight, rowGap };
  }

  const cardWidth = card?.getBoundingClientRect().width ?? 0;
  if (cardWidth > 0) {
    const span = Math.max(1, currentSize);
    const columnWidth = (cardWidth - columnGap * (span - 1)) / span;
    return {
      columnWidth: Math.max(1, columnWidth),
      columnGap,
      columnCount: DASHBOARD_MAX_SIZE,
      rowHeight,
      rowGap,
    };
  }

  return {
    columnWidth: DASHBOARD_MIN_COL_WIDTH,
    columnGap,
    columnCount: DASHBOARD_MAX_SIZE,
    rowHeight,
    rowGap,
  };
};

/**
 * Snap a pointer drag delta to a clamped `{ size, height }` in grid tracks.
 */
export const computeResizedTile = (input: {
  axis: DashboardResizeAxis;
  startSize: number;
  startHeight: number;
  deltaX: number;
  deltaY: number;
  metrics: DashboardGridMetrics;
}): { size: number; height: number } => {
  const colStep = Math.max(
    1,
    input.metrics.columnWidth + input.metrics.columnGap,
  );
  const rowStep = Math.max(1, input.metrics.rowHeight + input.metrics.rowGap);
  const maxCols = Math.min(
    DASHBOARD_MAX_SIZE,
    Math.max(1, input.metrics.columnCount),
  );

  const size =
    input.axis === "bottom"
      ? input.startSize
      : Math.min(
          maxCols,
          Math.max(1, input.startSize + Math.round(input.deltaX / colStep)),
        );
  const height =
    input.axis === "right"
      ? input.startHeight
      : Math.min(
          DASHBOARD_MAX_HEIGHT,
          Math.max(1, input.startHeight + Math.round(input.deltaY / rowStep)),
        );

  return { size, height };
};
