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
 * A commit of a branch the default branch lacks.
 */
export interface GitUnmergedCommit {
  sha: string;
  message: string;
}

/**
 * Every commit of a branch its default branch lacks, or undefined when the repository cannot say: not this checker's forge, an
 * unknown branch, a failed call, or more commits than it lists.
 */
export type GitBranchUnmergedCommitsReader = (
  projectId: number,
  branch: string,
) => Promise<GitUnmergedCommit[] | undefined>;

/**
 * Whether the project's repository has a branch of this name, or undefined
 * when this reader is not the one of its forge. A forge that does not answer
 * throws, so a failed call is never read as "gone".
 */
export type GitBranchPresenceReader = (
  projectId: number,
  branch: string,
) => Promise<boolean | undefined>;

/**
 * Cross-package branch-state registry (#E243, #Q5739, #E244, #Q5750):
 * Build registers the Lore Git implementation and Core registers the external
 * forge implementation (`CodeForgeProvider.compareCommits`); Plan queries it
 * from `QuestLandingService.landsOnComplete`, for a quest's Quest Flow branch
 * and for the commits recorded on it (#Q5793), and the commits of a run's
 * or an epic's shared branch, to tell whose its unmerged commits are (#Q6062,
 * #Q6193).
 */
export class GitBranchRegistry {
  protected checkers: GitBranchUnmergedChecker[] = [];
  protected commitCheckers: GitCommitUnmergedChecker[] = [];
  protected commitsReaders: GitBranchUnmergedCommitsReader[] = [];
  protected presenceReaders: GitBranchPresenceReader[] = [];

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

  public registerCommitsReader(reader: GitBranchUnmergedCommitsReader): void {
    if (this.commitsReaders.includes(reader)) {
      throw new AlephaError("Git branch commits reader already registered");
    }
    this.commitsReaders.push(reader);
  }

  public registerPresenceReader(reader: GitBranchPresenceReader): void {
    if (this.presenceReaders.includes(reader)) {
      throw new AlephaError("Git branch presence reader already registered");
    }
    this.presenceReaders.push(reader);
  }

  /**
   * Whether the repository has this branch (#Q6193), merged or not.
   * Undefined when no reader can say, or one failed, which is never "gone".
   */
  public async holdsBranch(
    projectId: number,
    branch: string,
  ): Promise<boolean | undefined> {
    let known: boolean | undefined;
    for (const reader of this.presenceReaders) {
      try {
        const holds = await reader(projectId, branch);
        if (holds) return true;
        known ??= holds;
      } catch {
        return undefined;
      }
    }
    return known;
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
   * The branch's commits the default branch lacks (#Q6062),
   * read from the repository itself, so a commit pushed a moment ago is in
   * them. Undefined when no reader can say, which is never "none".
   */
  public async unmergedCommits(
    projectId: number,
    branch: string,
  ): Promise<GitUnmergedCommit[] | undefined> {
    for (const reader of this.commitsReaders) {
      const commits = await reader(projectId, branch);
      if (commits) return commits;
    }
    return undefined;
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
