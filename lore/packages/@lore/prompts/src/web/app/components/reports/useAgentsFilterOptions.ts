import { useReportsValues } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

/**
 * The options of the Agents tab's filters (#Q5977): what ran in the period,
 * as the open report found it.
 */
export const useReportPromptOptions = () => useReportsValues("prompt");

export const useReportMachineOptions = () => useReportsValues("machine");

export const useReportStartedByOptions = () => {
  const { tr } = useI18n();
  return useReportsValues("startedBy").map(({ value }) => ({
    value,
    label: tr(`reports.agents.startedBy.${value}`),
  }));
};

export const useReportResultOptions = () => {
  const { tr } = useI18n();
  return (["succeeded", "failed", "cancelled", "running"] as const).map(
    (value) => ({ value, label: tr(`reports.agents.result.${value}`) }),
  );
};
