import { TraceRuns, type TraceStepCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";

import { normalizeTouchedFilePath } from "../assistantTouchedFiles.ts";
import { JobLoreItems } from "./JobLoreItems.ts";
import { JobRunView } from "./JobRunView.ts";

/**
 * One count of a finished job's summary, and the step its card sits at.
 */
export interface JobSummaryCount {
  count: number;
  /**
   * The step to bring into view: the first that counted.
   */
  stepId?: string;
}

/**
 * What a job session produced, counted from its steps (#Q5809).
 */
export interface JobSummaryProduced {
  files: JobSummaryCount;
  commits: JobSummaryCount & { branches: string[] };
  lore: JobSummaryCount;
  tests?: {
    passed: number;
    failed: number;
    stepId?: string;
  };
}

/**
 * Counts what a job session produced (#E245, #Q5809), from the steps its
 * cards already read: files it edited, commits it made and the branches it
 * pushed, Lore items it changed, and its last test run. Nothing is fetched.
 * The steps given are one job's ({@link JobSummary.stepsOfJob}).
 */
export class JobSummary {
  /**
   * The steps of one job of the session (#Q5826): a resumed session holds
   * every run's steps, and the card's stats are one job's. A step names its
   * job by `jobId`; one that names none is kept only while the session has
   * a single job, where it can belong to no other.
   */
  public static stepsOfJob(
    steps: ReadonlyArray<JobChildCardStep>,
    jobId: string,
    jobCount: number,
  ): JobChildCardStep[] {
    return steps.filter((step) =>
      step.jobId ? step.jobId === jobId : jobCount <= 1,
    );
  }

  public static produced(
    steps: ReadonlyArray<JobChildCardStep>,
    jobBranch?: string,
    workspace?: string,
  ): JobSummaryProduced {
    const files = new Set<string>();
    let filesStep: string | undefined;
    let commits = 0;
    let commitsStep: string | undefined;
    const branches: string[] = [];
    let tests: JobSummaryProduced["tests"];
    for (const step of steps) {
      if (step.state === "denied") continue;
      if (step.kind === "edit" && step.detail && step.state === "done") {
        const path = normalizeTouchedFilePath(step.detail, workspace);
        if (path && !files.has(path)) {
          files.add(path);
          filesStep ??= step.id;
        }
      }
      const card = step.card as TraceStepCard | undefined;
      if (card?.type === "git") {
        if (card.commits.length > 0) {
          commits += card.commits.length;
          commitsStep ??= step.id;
        }
        const branch = card.branch ?? jobBranch;
        if (card.pushed && branch && !branches.includes(branch)) {
          branches.push(branch);
          commitsStep ??= step.id;
        }
      }
      const run = JobRunView.runOf(card);
      const ran = [
        ...(run?.checks ?? []).flatMap((it) =>
          it.steps.flatMap((step) => step.tests ?? []),
        ),
        ...(run?.tests ? [run.tests] : []),
      ].map((it) => TraceRuns.counts(it));
      if (ran.length > 0) {
        tests = {
          passed: ran.reduce((sum, it) => sum + it.passed, 0),
          failed: ran.reduce((sum, it) => sum + it.failed, 0),
          ...(step.id ? { stepId: step.id } : {}),
        };
      } else if (card?.type === "tests") {
        tests = {
          passed: card.passed,
          failed: card.failed,
          ...(step.id ? { stepId: step.id } : {}),
        };
      }
    }
    // One per item, not per call (#Q5826): five objectives ticked on one
    // quest are one quest changed. An item with no number counts alone.
    const loreItems = new Map<string, string>();
    for (const [stepId, item] of JobLoreItems.map(steps)) {
      for (const [index, card] of JobLoreItems.written(item).entries()) {
        const key =
          card.number !== undefined
            ? `${card.entity}:${card.number}`
            : `step:${stepId}:${index}`;
        if (!loreItems.has(key)) loreItems.set(key, stepId);
      }
    }
    const lore = [...loreItems.values()];
    return {
      files: { count: files.size, ...(filesStep ? { stepId: filesStep } : {}) },
      commits: {
        count: commits,
        branches,
        ...(commitsStep ? { stepId: commitsStep } : {}),
      },
      lore: { count: lore.length, ...(lore[0] ? { stepId: lore[0] } : {}) },
      ...(tests ? { tests } : {}),
    };
  }
}
