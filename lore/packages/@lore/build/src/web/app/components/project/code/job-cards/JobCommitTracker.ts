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
   * The failing run, linked from the red step.
   */
  failedUrl?: string;
  /**
   * Something can still move without anybody acting: the card polls.
   */
  moving: boolean;
  /**
   * How often, while it moves: checks running move in seconds, a green
   * branch waiting on the landing run in minutes.
   */
  pollSeconds?: number;
}

/**
 * The Pushed → Verify → Landed tracker of a pushed branch (#E245, #Q5770).
 * Quest Flow opens no pull request (#E246), so nothing reports a branch's
 * Verify or Landed to the job yet: only Pushed is done.
 */
export class JobCommitTracker {
  public static pushed(): JobCommitTrack {
    return { verify: "waiting", landed: false, moving: false };
  }
}
