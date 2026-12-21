import type { QuestFlowBranchState } from "@lore/core/schemas";

/**
 * Where a pushed branch is on its way to the default branch.
 */
export interface JobCommitTrack {
  /**
   * `waiting`: checks not started; `running`: checks pending;
   * `passed` / `failed`: their verdict.
   */
  verify: "waiting" | "running" | "passed" | "failed";
  landed: boolean;
  /**
   * The landing run that left the branch out, linked from the red step.
   */
  failedUrl?: string;
  /**
   * Something can still move without anybody acting: the card polls.
   */
  moving: boolean;
  /**
   * How often, while it moves: a landing run verifying moves in seconds, a
   * branch waiting on the next landing run in minutes.
   */
  pollSeconds?: number;
}

/**
 * The Pushed → Verify → Landed tracker of a pushed branch (#E245, #Q5770),
 * read from Quest Flow's landing state (#Q5792): Verify runs while a
 * landing run has the branch stacked on `lore/land`, fails when that run
 * left it out, and the branch has Landed once its quest (or epic)
 * completed with its commits on the default branch.
 */
export class JobCommitTracker {
  public static pushed(): JobCommitTrack {
    return { verify: "waiting", landed: false, moving: false };
  }

  public static of(
    state: QuestFlowBranchState | undefined,
    projectSlug: string,
  ): JobCommitTrack {
    switch (state?.state) {
      case "landed":
        return { verify: "passed", landed: true, moving: false };
      case "verifying":
        return {
          verify: "running",
          landed: false,
          moving: true,
          pollSeconds: 15,
        };
      case "failed":
        return {
          verify: "failed",
          landed: false,
          ...(state.jobId
            ? { failedUrl: `/${projectSlug}/jobs/${state.jobId}` }
            : {}),
          // Its fix puts it back in line: a minute is soon enough.
          moving: true,
          pollSeconds: 60,
        };
      case "waiting":
        return {
          verify: "waiting",
          landed: false,
          moving: true,
          pollSeconds: 60,
        };
      default:
        return JobCommitTracker.pushed();
    }
  }
}
