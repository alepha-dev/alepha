import type { TraceGitCommit, TraceStepCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";

/**
 * One pushed branch of a job session: the card drawn at its last push.
 */
export interface JobCommitBranch {
  branch: string;
  /**
   * The step of the branch's last push, where its card is drawn.
   */
  stepId: string;
  /**
   * Every commit the session made before that push, in order.
   */
  commits: TraceGitCommit[];
  pushes: number;
}

/**
 * An earlier push of a branch whose card sits at a later one: how many
 * commits it pushed.
 */
export interface JobCommitEarlierPush {
  branch: string;
  commits: number;
}

/**
 * Groups a job session's `git commit` / `git push` steps by pushed branch
 * (#E245, #Q5770): one card per branch, at its last push, listing the
 * commits pushed (an epic job pushes one per quest to one branch); each
 * earlier push of the branch keeps a one-line "pushed N commits" row. A
 * push that names no branch is the job's own branch's.
 */
export class JobCommitBranches {
  public static group(
    steps: ReadonlyArray<JobChildCardStep>,
    jobBranch: string | undefined,
  ): {
    branches: Map<string, JobCommitBranch>;
    earlier: Map<string, JobCommitEarlierPush>;
  } {
    const latest = new Map<string, JobCommitBranch & { carried: number }>();
    const earlier = new Map<string, JobCommitEarlierPush>();
    const made: TraceGitCommit[] = [];
    let sincePush = 0;
    for (const step of steps) {
      const card = step.card as TraceStepCard | undefined;
      if (card?.type !== "git" || !step.id) continue;
      made.push(...card.commits);
      sincePush += card.commits.length;
      if (!card.pushed) continue;
      const branch = card.branch ?? jobBranch;
      if (!branch) continue;
      const previous = latest.get(branch);
      if (previous) {
        earlier.set(previous.stepId, { branch, commits: previous.carried });
      }
      latest.set(branch, {
        branch,
        stepId: step.id,
        commits: [...made],
        pushes: (previous?.pushes ?? 0) + 1,
        carried: sincePush,
      });
      sincePush = 0;
    }
    const branches = new Map<string, JobCommitBranch>();
    for (const { carried: _carried, ...value } of latest.values()) {
      branches.set(value.stepId, value);
    }
    return { branches, earlier };
  }
}
