import { useI18n } from "alepha/react/i18n";

/**
 * How a report names the page a feedback came from (`FeedbackPageName`): its
 * path, but for the two that have none worth reading.
 */
export const useFeedbackPageLabel = () => {
  const { tr } = useI18n();
  return (page: string) =>
    page === ":project"
      ? tr("reports.feedback.page.project")
      : page === "/"
        ? tr("reports.feedback.page.home")
        : page;
};
