import { useI18n } from "alepha/react/i18n";
import { ChevronLeft, Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "../../core/Button.tsx";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../core/Popover.tsx";
import type {
  AnalyticsFilter,
  AnalyticsFilters,
  AnalyticsMetric,
  AnalyticsRange,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import type { AnalyticsTransport } from "./analyticsTypes.ts";
import { AnalyticsValuePicker } from "./AnalyticsValuePicker.tsx";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

export interface AnalyticsFilterMenuProps {
  topic: AnalyticsTopic;
  metric: AnalyticsMetric;
  range: AnalyticsRange;
  filters: AnalyticsFilters;
  transport: AnalyticsTransport;
  onFilter: (by: string, filter: AnalyticsFilter) => void;
}

/**
 * Adds a filter in two steps: a dimension, then one of its values.
 */
export const AnalyticsFilterMenu = (props: AnalyticsFilterMenuProps) => {
  const { tr } = useI18n();
  const labels = useAnalyticsLabels();
  const [open, setOpen] = useState(false);
  const [by, setBy] = useState<string>();
  const { dimensions } = props.topic.view;
  const dimension = dimensions.find((it) => it.key === by);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setBy(undefined);
      }}
    >
      <PopoverTrigger className="text-muted-foreground hover:text-foreground hover:border-primary aria-expanded:border-primary focus-visible:ring-ring/50 inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-dashed ps-2 pe-2.5 text-xs outline-none focus-visible:ring-[3px]">
        <Plus aria-hidden className="size-3.5" />
        {tr("admin.analytics.filter", { default: "Filter" })}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-0.5 p-1">
        {dimension ? (
          <>
            <Button
              size="sm"
              variant="minimal"
              className="w-full justify-start"
              onClick={() => setBy(undefined)}
            >
              <ChevronLeft aria-hidden className="rtl:rotate-180" />
              {labels.dimension(props.topic, dimension)}
            </Button>
            <AnalyticsValuePicker
              topic={props.topic}
              metric={props.metric}
              range={props.range}
              filters={props.filters}
              transport={props.transport}
              dimension={dimension}
              onPick={(filter) => {
                setOpen(false);
                props.onFilter(dimension.key, filter);
              }}
            />
          </>
        ) : (
          dimensions.map((it) => (
            <Button
              key={it.key}
              size="sm"
              variant="minimal"
              className="w-full justify-start font-normal"
              onClick={() => setBy(it.key)}
            >
              {labels.dimension(props.topic, it)}
            </Button>
          ))
        )}
      </PopoverContent>
    </Popover>
  );
};
