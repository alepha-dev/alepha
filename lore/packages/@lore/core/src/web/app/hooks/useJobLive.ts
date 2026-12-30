import { DateTimeProvider } from "alepha/datetime";
import { useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useState } from "react";

import { jobCiRunsAtom } from "../atoms/jobCiRunsAtom.ts";
import { jobLiveAtom } from "../atoms/jobLiveAtom.ts";
import {
  type JobLiveRef,
  type JobLiveState,
  JobLiveView,
} from "../services/JobLiveView.ts";

export interface JobLiveReader {
  of: (ref: JobLiveRef) => JobLiveState | undefined;
  /**
   * That state in two words: `test 43%`, `release 14/40`,
   * `silent 17m`.
   */
  text: (state: JobLiveState) => string;
}

/**
 * What a list of jobs says of each running one (#Q6544). While `active`, the
 * silences are counted again every fifteen seconds.
 */
export const useJobLive = (active: boolean): JobLiveReader => {
  const { tr } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const [entries] = useStore(jobLiveAtom);
  const [ciRuns] = useStore(jobCiRunsAtom);
  const [, tick] = useState(0);

  useEffect(() => {
    if (!active) return;
    const timer = dateTime.createInterval(
      () => tick((count) => count + 1),
      [15, "seconds"],
      true,
    );
    return () => dateTime.clearInterval(timer);
  }, [active, dateTime]);

  return {
    of: (ref) => JobLiveView.of(entries, ref, dateTime.nowMillis(), ciRuns),
    text: (state) => {
      if (state.silent) return tr("jobs.live.silent", { args: [state.silent] });
      const step = state.step ?? tr("jobs.live.tests");
      if (state.count) return `${step} ${state.count}`;
      return state.percent === undefined ? step : `${step} ${state.percent}%`;
    },
  };
};
