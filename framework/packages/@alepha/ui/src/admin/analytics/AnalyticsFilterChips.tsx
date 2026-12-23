import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import type { AnalyticsFilters, AnalyticsTopic } from "./analyticsPageTypes.ts";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

export interface AnalyticsFilterChipsProps {
  topic: AnalyticsTopic;
  filters: AnalyticsFilters;
  onRemove: (by: string) => void;
  /**
   * After the last chip.
   */
  children?: ReactNode;
}

/**
 * The filters in force, each one a button that takes it away.
 */
export const AnalyticsFilterChips = (props: AnalyticsFilterChipsProps) => {
  const { tr } = useI18n();
  const labels = useAnalyticsLabels();
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      {Object.entries(props.filters).map(([by, filter]) => {
        const dimension = props.topic.view.dimensions.find(
          (it) => it.key === by,
        );
        const name = dimension ? labels.dimension(props.topic, dimension) : by;
        return (
          <button
            key={by}
            type="button"
            aria-label={tr("admin.analytics.dropFilter", {
              default: "Remove the filter $1: $2",
              args: [name, filter.label],
            })}
            onClick={() => props.onRemove(by)}
            className="border-primary/45 bg-primary/10 hover:border-primary text-foreground focus-visible:ring-ring/50 inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border ps-2.5 pe-1.5 text-xs outline-none focus-visible:ring-[3px]"
          >
            <span className="truncate">
              {name}: <span className="font-semibold">{filter.label}</span>
            </span>
            <X aria-hidden className="size-3.5 flex-none" />
          </button>
        );
      })}
      {props.children}
    </div>
  );
};
