import { useI18n } from "alepha/react/i18n";

import type {
  AnalyticsDimension,
  AnalyticsMetric,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";

export interface AnalyticsLabels {
  title: (topic: AnalyticsTopic) => string;
  unit: (topic: AnalyticsTopic) => string | undefined;
  metric: (topic: AnalyticsTopic, metric: AnalyticsMetric) => string;
  dimension: (topic: AnalyticsTopic, dimension: AnalyticsDimension) => string;
  value: (
    topic: AnalyticsTopic,
    by: string,
    row: { key: string | number | null; label: string | null },
  ) => string;
  /**
   * What the alert says of `count` values: `2 down`.
   */
  alert: (topic: AnalyticsTopic, count: number) => string;
  /**
   * What it says of one value, and of one that is fine.
   */
  alertState: (topic: AnalyticsTopic, firing: boolean) => string | undefined;
}

/**
 * The names of a dataset, as its view declares them, or as the app's own
 * catalogue translates them under `analytics.<dataset>.*`: `title`, `unit`,
 * `metrics.<key>`, `dimensions.<key>`, `values.<dimension>.<value>`, `alert`
 * and `alertOk`.
 */
export const useAnalyticsLabels = (): AnalyticsLabels => {
  const { tr, l, lang } = useI18n();

  // The declared name is never handed over as a default: `tr` reads a
  // default as a template, and a stored value may hold a `$1` of its own.
  const named = (topic: AnalyticsTopic, path: string, declared: string) => {
    const key = `analytics.${topic.name}.${path}`;
    const translated = tr(key);
    return translated === key ? declared : translated;
  };

  const country = (code: string) => {
    if (!/^[A-Za-z]{2}$/.test(code)) return code;
    return (
      new Intl.DisplayNames([lang, "en"], { type: "region" }).of(
        code.toUpperCase(),
      ) ?? code
    );
  };

  const alertState = (topic: AnalyticsTopic, firing: boolean) => {
    const alert = topic.view.alert;
    if (!alert) return undefined;
    if (firing) return named(topic, "alert", alert.label);
    return alert.ok === undefined
      ? undefined
      : named(topic, "alertOk", alert.ok);
  };

  return {
    title: (topic) => named(topic, "title", topic.view.title),
    unit: (topic) =>
      topic.view.unit === undefined
        ? undefined
        : named(topic, "unit", topic.view.unit),
    metric: (topic, metric) =>
      named(topic, `metrics.${metric.key}`, metric.label),
    dimension: (topic, dimension) =>
      named(topic, `dimensions.${dimension.key}`, dimension.label),
    value: (topic, by, row) => {
      if (row.label === null) {
        return tr("admin.analytics.notRecorded", { default: "Not recorded" });
      }
      const label = named(topic, `values.${by}.${row.key}`, row.label);
      const dimension = topic.view.dimensions.find((it) => it.key === by);
      return dimension?.format === "country" ? country(label) : label;
    },
    alert: (topic, count) =>
      topic.view.alert?.by
        ? `${l(count)} ${alertState(topic, true)}`
        : (alertState(topic, true) ?? ""),
    alertState,
  };
};
