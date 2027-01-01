/**
 * The colours of the Reports charts (#Q5972). A series keeps its colour on
 * every tab: what came in or was done first, its counterpart second, a third
 * only where a chart compares that many, failures in the kit's danger, and the previous period in a grey that never competes.
 */
export const REPORTS_COLORS = {
  first: { color: "var(--primary)" },
  second: { color: "#1c9a8f" },
  third: { color: "#e76624" },
  danger: { color: "var(--danger)" },
  muted: { theme: { light: "oklch(70% 0 0)", dark: "oklch(55% 0 0)" } },
} as const;

export type ReportsColor = keyof typeof REPORTS_COLORS;

/**
 * The same colours outside a chart, for a legend's swatch.
 */
export const REPORTS_SWATCH_CLASS: Record<ReportsColor, string> = {
  first: "bg-primary",
  second: "bg-[#1c9a8f]",
  third: "bg-[#e76624]",
  danger: "bg-danger",
  muted: "bg-[oklch(70%_0_0)] dark:bg-[oklch(55%_0_0)]",
};
