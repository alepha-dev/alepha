import { useI18n } from "alepha/react/i18n";

import { Badge } from "../../core/Badge.tsx";
import type { AnalyticsMetric, AnalyticsRange } from "./analyticsPageTypes.ts";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";

export interface AnalyticsChangeProps {
  format: AnalyticsMetric["format"];
  /**
   * `null` when the two periods do not compare: nothing is drawn.
   */
  value: number | null;
  range: AnalyticsRange;
}

/**
 * How a figure moved since the period before. Neutral on purpose: more
 * errors and more visitors are not the same news.
 */
export const AnalyticsChange = (props: AnalyticsChangeProps) => {
  const { tr } = useI18n();
  const format = useAnalyticsFormat();
  if (props.value === null) return null;

  const against =
    props.range === "today"
      ? tr("admin.analytics.againstYesterday", {
          default: "Compared with the same hours of yesterday",
        })
      : tr("admin.analytics.againstPrevious", {
          default: "Compared with the $1 before",
          args: [format.range(props.range)],
        });
  const change = format.change(props.format, props.value);

  return (
    <Badge
      variant="tint"
      tone="neutral"
      className="text-foreground h-[18px] px-1.5 text-[11px] tabular-nums"
      title={against}
      aria-label={`${change}. ${against}`}
      role="img"
    >
      {change}
    </Badge>
  );
};
