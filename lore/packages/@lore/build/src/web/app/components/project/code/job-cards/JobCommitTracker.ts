import type { PullRequestState } from "@lore/core/schemas";

/**
 * Where a pushed branch is on its way to the default branch.
 */
export interface JobCommitTrack {
  /**
   * `waiting`: no pull request yet, or one whose checks have not started;
   * `running`: checks pending; `passed` / `failed`: their verdict.
   */
  verify: "waiting" | "running" | "passed" | "failed";
  landed: boolean;
  /**
   * The failing run, linked from the red step.
   */
  failedUrl?: string;
  /**
   * Something can still move without anybody acting: the card polls.
   */
  moving: boolean;
  /**
   * How often, while it moves: checks running move in seconds, a green pull
   * request waiting on the lander in minutes.
   */
  pollSeconds?: number;
}

/**
 * Reads the Pushed → Verify → Landed tracker of a branch from the pull
 * request Lore tracks for it (#E245, #Q5770), never from git's output.
 * Until Lore's landing run opens one, only Pushed is done.
 */
export class JobCommitTracker {
  public static of(pr: PullRequestState | undefined): JobCommitTrack {
    if (!pr) return { verify: "waiting", landed: false, moving: false };
    if (pr.state === "merged" || pr.mergedAt) {
      return { verify: "passed", landed: true, moving: false };
    }
    if (pr.state === "closed") {
      return { verify: "waiting", landed: false, moving: false };
    }
    if (pr.checks === "failing") {
      const failedUrl = pr.failingChecks?.find((it) => it.url)?.url ?? pr.url;
      return { verify: "failed", landed: false, failedUrl, moving: false };
    }
    if (pr.checks === "pending") {
      return {
        verify: "running",
        landed: false,
        moving: true,
        pollSeconds: 10,
      };
    }
    if (pr.checks === "passing") {
      // Green and open: the lander takes it from here, in its own time.
      return { verify: "passed", landed: false, moving: true, pollSeconds: 60 };
    }
    // No checks reported: nothing moves until a delivery says so.
    return { verify: "waiting", landed: false, moving: false };
  }

  /**
   * The pull request of a branch among the job's.
   */
  public static prOf(
    prs: ReadonlyArray<PullRequestState> | undefined,
    branch: string,
  ): PullRequestState | undefined {
    const mine = (prs ?? []).filter((pr) => pr.headRef === branch);
    return (
      mine.find((pr) => pr.state === "open" || pr.state === "draft") ??
      mine.find((pr) => pr.state === "merged") ??
      mine[0]
    );
  }
}
