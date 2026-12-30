import type { ChatMessageResource } from "@lore/chat/schemas";
import { TraceRuns } from "@lore/core/schemas";
import type { JobLiveEntries } from "@lore/core/web";

import { JobRunView } from "../cards/JobRunView.ts";
import { SessionLive } from "./SessionLive.ts";

type JobLiveEntryValue = JobLiveEntries[string];

/**
 * Turns a job's answer into what the lists say of it (#Q6544).
 */
export class JobLiveEntry {
  /**
   * How often an entry that says the same is written again, for its time.
   */
  protected static readonly SEEN_EVERY_MS = 15_000;

  /**
   * The entries with that answer read in, or the same object when nothing
   * a reader would see changed.
   */
  public static merge(
    entries: JobLiveEntries,
    message: ChatMessageResource,
    nowMs: number,
  ): JobLiveEntries {
    if (!message.agentRun) return entries;
    const known = entries[message.roomId];
    const next = JobLiveEntry.read([message], nowMs);
    if (!next) {
      if (!known) return entries;
      const { [message.roomId]: _ended, ...rest } = entries;
      return rest;
    }
    if (
      known &&
      known.running === next.running &&
      known.step === next.step &&
      known.percent === next.percent &&
      known.progress === next.progress &&
      known.failed === next.failed &&
      next.at - known.at < JobLiveEntry.SEEN_EVERY_MS
    ) {
      return entries;
    }
    return { ...entries, [message.roomId]: next };
  }

  /**
   * How far the last answer of a session is, or nothing once it ended.
   */
  public static read(
    messages: ReadonlyArray<ChatMessageResource>,
    nowMs: number,
  ): JobLiveEntryValue | undefined {
    const live = SessionLive.read(messages);
    if (!live) return undefined;
    const jobId = messages.findLast((it) => it.agentRun)?.agentRun?.jobId;
    const run = live.main?.run ?? live.steps.findLast((it) => it.run)?.run;
    const base = { ...(jobId ? { jobId } : {}), at: nowMs };
    if (!run || !TraceRuns.live(run)) {
      return { ...base, running: false, failed: false };
    }
    const check = run.checks?.findLast((it) => it.state === "running");
    const current = check ? TraceRuns.current(check) : undefined;
    const tests = check ? current?.tests : run.tests;
    const step = JobRunView.at(run);
    const progress = TraceRuns.progress(run, nowMs);
    const percent = (share: number) => Math.floor(share * 100);
    return {
      ...base,
      running: true,
      failed: TraceRuns.failed(run),
      ...(step ? { step } : {}),
      ...(tests ? { percent: percent(TraceRuns.counts(tests).share) } : {}),
      ...(progress !== undefined ? { progress: percent(progress) } : {}),
    };
  }
}
