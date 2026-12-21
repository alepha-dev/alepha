import type { TraceStepCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";

import { normalizeTouchedFilePath } from "../assistantTouchedFiles.ts";
import { JobLoreItems } from "./JobLoreItems.ts";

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
 */
export class JobSummary {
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
      if (card?.type === "tests") {
        tests = {
          passed: card.passed,
          failed: card.failed,
          ...(step.id ? { stepId: step.id } : {}),
        };
      }
    }
    const lore = [...JobLoreItems.map(steps).keys()];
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
