import { AlephaError } from "alepha";

export type GitBranchUnmergedChecker = (
  projectId: number,
  branch: string,
) => Promise<boolean>;

/**
 * Whether a commit, by its sha, is known to the project's repository and
 * not on its default branch. An unknown sha answers false: a commit recorded
 * from another repository must never hold a quest in `landing`.
 */
export type GitCommitUnmergedChecker = (
  projectId: number,
  sha: string,
) => Promise<boolean>;

/**
 * Cross-package branch-state registry (#E243, #Q5739, #E244, #Q5750):
 * Build registers the Lore Git implementation and Core registers the external
 * forge implementation (`CodeForgeProvider.compareCommits`); Plan queries it
 * from `QuestLandingService.landsOnComplete`, for a quest's Quest Flow branch
 * and for the commits recorded on it (#Q5793).
 */
export class GitBranchRegistry {
  protected checkers: GitBranchUnmergedChecker[] = [];
  protected commitCheckers: GitCommitUnmergedChecker[] = [];

  public register(checker: GitBranchUnmergedChecker): void {
    if (this.checkers.includes(checker)) {
      throw new AlephaError("Git branch checker already registered");
    }
    this.checkers.push(checker);
  }

  public registerCommitChecker(checker: GitCommitUnmergedChecker): void {
    if (this.commitCheckers.includes(checker)) {
      throw new AlephaError("Git commit checker already registered");
    }
    this.commitCheckers.push(checker);
  }

  public async hasUnmergedBranch(
    projectId: number,
    branch: string,
  ): Promise<boolean> {
    for (const checker of this.checkers) {
      if (await checker(projectId, branch)) return true;
    }
    return false;
  }

  /**
   * Whether the repository holds this commit off its default branch (#Q5793):
   * pushed to a branch nothing landed yet.
   */
  public async hasUnmergedCommit(
    projectId: number,
    sha: string,
  ): Promise<boolean> {
    for (const checker of this.commitCheckers) {
      if (await checker(projectId, sha)) return true;
    }
    return false;
  }
}
