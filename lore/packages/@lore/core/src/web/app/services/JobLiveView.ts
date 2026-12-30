import type { Infer } from "alepha";

import {
  JobSilence,
  type JobSilenceSource,
} from "../../../api/schemas/JobSilence.ts";
import type { jobLiveAtom } from "../atoms/jobLiveAtom.ts";
import { LiveFormat } from "./LiveFormat.ts";

export type JobLiveEntries = Infer<typeof jobLiveAtom.schema>;

/**
 * A job as a list knows it: its session or its id, and its last output.
 */
export interface JobLiveRef extends JobSilenceSource {
  roomId?: string;
  jobId?: string;
}

/**
 * What a list says of a running job: how far it is, or that it is silent.
 */
export interface JobLiveState {
  tone: "live" | "bad" | "warn";
  /**
   * How long it has been silent, in minutes: `17m`.
   */
  silent?: string;
  step?: string;
  percent?: number;
  progress?: number;
}

/**
 * Reads what a list says of a running job (#Q6544).
 */
export class JobLiveView {
  public static of(
    entries: JobLiveEntries,
    ref: JobLiveRef,
    nowMs: number,
  ): JobLiveState | undefined {
    if (ref.status !== "running") return undefined;
    const entry =
      (ref.roomId ? entries[ref.roomId] : undefined) ??
      (ref.jobId
        ? Object.values(entries).find((it) => it.jobId === ref.jobId)
        : undefined);
    const silence = JobSilence.read(ref, nowMs, entry?.at);
    if (silence) {
      return {
        tone: "warn",
        silent: LiveFormat.minutes(silence.silentMs),
      };
    }
    if (!entry?.running) return undefined;
    return {
      tone: entry.failed ? "bad" : "live",
      ...(entry.step ? { step: entry.step } : {}),
      ...(entry.percent !== undefined ? { percent: entry.percent } : {}),
      ...(entry.progress !== undefined ? { progress: entry.progress } : {}),
    };
  }
}
