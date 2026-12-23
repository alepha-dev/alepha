import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import { AnalyticsAnswer } from "./AnalyticsAnswer.tsx";
import { AnalyticsFilterChips } from "./AnalyticsFilterChips.tsx";
import { AnalyticsFilterMenu } from "./AnalyticsFilterMenu.tsx";
import { toggleAnalyticsFilter } from "./analyticsFilters.ts";
import { AnalyticsMessage } from "./AnalyticsMessage.tsx";
import type {
  AnalyticsFilter,
  AnalyticsFilters,
  AnalyticsRange,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import { AnalyticsPick } from "./AnalyticsPick.tsx";
import {
  type AnalyticsQuestion,
  readAnalyticsQuestion,
} from "./analyticsQuestion.ts";
import type { AnalyticsAskedFiltered } from "./analyticsSavedTabs.ts";
import type { AnalyticsTransport } from "./analyticsTypes.ts";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

export interface AnalyticsExploreProps {
  topics: AnalyticsTopic[];
  range: AnalyticsRange;
  transport: AnalyticsTransport;
  question: AnalyticsQuestion;
  onQuestion: (question: AnalyticsQuestion) => void;
  /**
   * By dataset.
   */
  filters: Record<string, AnalyticsFilters>;
  onFilters: (dataset: string, filters: AnalyticsFilters) => void;
  /**
   * What can be done with the question, at the end of its sentence.
   */
  actions?: (asked: AnalyticsAskedFiltered) => ReactNode;
}

const NONE: AnalyticsFilters = {};

/**
 * A question of one's own, written as a sentence: show a metric from a
 * dataset by a dimension. Every sentence it can write has an answer.
 */
export const AnalyticsExplore = (props: AnalyticsExploreProps) => {
  const { tr } = useI18n();
  const labels = useAnalyticsLabels();
  const { range, topics, transport } = props;
  const asked = readAnalyticsQuestion(topics, props.question);
  if (!asked) {
    return (
      <AnalyticsMessage>
        {tr("admin.analytics.nothing", { default: "Nothing recorded" })}
      </AnalyticsMessage>
    );
  }

  const { dimension, metric, topic } = asked;
  const question = {
    dataset: topic.name,
    metric: metric.key,
    by: dimension.key,
  };
  const filters = props.filters[topic.name] ?? NONE;
  const toggle = (by: string, filter: AnalyticsFilter) =>
    props.onFilters(topic.name, toggleAnalyticsFilter(filters, by, filter));

  return (
    <div className="flex flex-col gap-3">
      <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
        {tr("admin.analytics.askShow", { default: "Show" })}
        <AnalyticsPick
          label={tr("admin.analytics.metric", { default: "Metric" })}
          value={metric.key}
          options={topic.view.metrics.map((it) => ({
            value: it.key,
            label: labels.metric(topic, it),
          }))}
          onChange={(value) => props.onQuestion({ ...question, metric: value })}
        />
        {tr("admin.analytics.askFrom", { default: "from" })}
        <AnalyticsPick
          label={tr("admin.analytics.dataset", { default: "Dataset" })}
          value={topic.name}
          options={topics
            .filter((it) => it.view.dimensions.length > 0)
            .map((it) => ({ value: it.name, label: labels.title(it) }))}
          onChange={(value) => props.onQuestion({ dataset: value })}
        />
        {tr("admin.analytics.askBy", { default: "by" })}
        <AnalyticsPick
          label={tr("admin.analytics.dimension", { default: "Dimension" })}
          value={dimension.key}
          options={topic.view.dimensions.map((it) => ({
            value: it.key,
            label: labels.dimension(topic, it),
          }))}
          onChange={(value) => props.onQuestion({ ...question, by: value })}
        />
        <AnalyticsFilterChips
          topic={topic}
          filters={filters}
          onRemove={(by) => toggle(by, filters[by])}
        >
          <AnalyticsFilterMenu
            // The menu of one dataset holds no dimension of another.
            key={topic.name}
            topic={topic}
            metric={metric}
            range={range}
            filters={filters}
            transport={transport}
            onFilter={(by, filter) =>
              props.onFilters(topic.name, { ...filters, [by]: filter })
            }
          />
        </AnalyticsFilterChips>
        {props.actions ? (
          <div className="ms-auto flex items-center gap-1">
            {props.actions({ ...asked, filters })}
          </div>
        ) : null}
      </div>
      <AnalyticsAnswer
        key={`${topic.name}:${dimension.key}`}
        topic={topic}
        metric={metric}
        dimension={dimension}
        range={range}
        filters={filters}
        transport={transport}
        onFilter={toggle}
      />
    </div>
  );
};
