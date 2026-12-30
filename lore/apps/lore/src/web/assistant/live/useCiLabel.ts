import { type JobCiRun, JobCiRuns } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

/**
 * Says a moving CI run and where it is: "Release · Build", "Nightly · 1
 * failed", "Verify · 14 / 40".
 */
export const useCiLabel = (): ((run: JobCiRun) => string) => {
  const { tr } = useI18n();
  return (run) => {
    const { ended, failed, total } = JobCiRuns.counts(run);
    const at =
      failed > 0
        ? tr("assistant.live.ci.failed", { args: [String(failed)] })
        : (JobCiRuns.current(run) ??
          (total > 0 && !JobCiRuns.waits(run) ? `${ended} / ${total}` : ""));
    return [JobCiRuns.shortName(run), at].filter(Boolean).join(" · ");
  };
};
