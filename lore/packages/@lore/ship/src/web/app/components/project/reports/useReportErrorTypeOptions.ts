import { useI18n } from "alepha/react/i18n";

/**
 * What an error is, for the Delivery tab's filter (#Q5978).
 */
export const useReportErrorTypeOptions = () => {
  const { tr } = useI18n();
  return (["crash", "rule"] as const).map((value) => ({
    value,
    label: tr(`reports.filter.type.${value}`),
  }));
};
