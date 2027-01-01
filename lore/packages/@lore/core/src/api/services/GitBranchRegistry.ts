import { AlephaError } from "alepha";
import { $logger } from "alepha/logger";

/**
 * What a repository already answered while one operation asks it several
 * questions (#Q6528), by question: a forge is an HTTP call away, and "has it
 * unmerged commits" and "which ones" are the same comparison. A caller makes
 * one per operation and drops it with it, so an answer is never stale. A
 * reader that keeps nothing in it is free to ignore it.
 */
export type GitAnswers = Map<string, Promise<unknown>>;

/**
 * Whether a branch has commits the default branch lacks. A branch the
 * repository does not have answers false, and so does a checker that is not
 * the one of its forge. A forge that does not answer throws, so a failed call
 * is never read as "nothing to land" (#Q6371).
 */
export type GitBranchUnmergedChecker = (
  projectId: number,
  branch: string,
  answers?: GitAnswers,
) => Promise<boolean>;

/**
 * Whether a commit, by its sha, is known to the project's repository and
 * not on its default branch. An unknown sha answers false: a commit recorded
 * from another repository must never hold a quest in `landing`. A forge that
 * does not answer throws.
 */
export type GitCommitUnmergedChecker = (
  projectId: number,
  sha: string,
  answers?: GitAnswers,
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
  answers?: GitAnswers,
) => Promise<GitUnmergedCommit[] | undefined>;

/**
 * The commits the default branch has and `ref` (a branch or a commit sha)
 * lacks, or undefined when the repository cannot say, as for
 * {@link GitBranchUnmergedCommitsReader}.
 */
export type GitDefaultBranchCommitsReader = (
  projectId: number,
  ref: string,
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
 * Where a repository's branches point: its default branch, and each branch
 * asked about, absent from `heads` when the repository has no such branch.
 */
export interface GitBranchTips {
  base: string;
  heads: Record<string, string>;
}

/**
 * The tips of these branches and of the default branch, or undefined when
 * this reader is not the one of the project's forge. A forge that does not
 * answer, or shows no default branch, throws.
 */
export type GitBranchTipsReader = (
  projectId: number,
  branches: ReadonlyArray<string>,
) => Promise<GitBranchTips | undefined>;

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
  protected readonly log = $logger();
  protected checkers: GitBranchUnmergedChecker[] = [];
  protected commitCheckers: GitCommitUnmergedChecker[] = [];
  protected commitsReaders: GitBranchUnmergedCommitsReader[] = [];
  protected defaultCommitsReaders: GitDefaultBranchCommitsReader[] = [];
  protected presenceReaders: GitBranchPresenceReader[] = [];
  protected tipsReaders: GitBranchTipsReader[] = [];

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

  public registerDefaultCommitsReader(
    reader: GitDefaultBranchCommitsReader,
  ): void {
    if (this.defaultCommitsReaders.includes(reader)) {
      throw new AlephaError("Git default commits reader already registered");
    }
    this.defaultCommitsReaders.push(reader);
  }

  public registerPresenceReader(reader: GitBranchPresenceReader): void {
    if (this.presenceReaders.includes(reader)) {
      throw new AlephaError("Git branch presence reader already registered");
    }
    this.presenceReaders.push(reader);
  }

  public registerTipsReader(reader: GitBranchTipsReader): void {
    if (this.tipsReaders.includes(reader)) {
      throw new AlephaError("Git branch tips reader already registered");
    }
    this.tipsReaders.push(reader);
  }

  /**
   * Where the default branch and these branches point (#Q6824): `none` when
   * no reader knows the project's repository, undefined when one failed.
   */
  public async tips(
    projectId: number,
    branches: ReadonlyArray<string>,
  ): Promise<GitBranchTips | "none" | undefined> {
    for (const reader of this.tipsReaders) {
      try {
        const tips = await reader(projectId, branches);
        if (tips) return tips;
      } catch (error) {
        this.log.warn("The repository did not say where its branches point", {
          projectId,
          error,
        });
        return undefined;
      }
    }
    return "none";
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

  /**
   * Whether the branch has commits the default branch lacks. Undefined when
   * the repository did not answer (#Q6371), which is never "none".
   */
  public async hasUnmergedBranch(
    projectId: number,
    branch: string,
    answers?: GitAnswers,
  ): Promise<boolean | undefined> {
    return await this.anyUnmerged(this.checkers, projectId, branch, answers);
  }

  /**
   * The commits the default branch lacks of a branch, or of a commit's
   * history (#Q6062), read from the repository itself, so a commit pushed a
   * moment ago is in them. Undefined when no reader can say, or one failed,
   * which is never "none".
   */
  public async unmergedCommits(
    projectId: number,
    ref: string,
    answers?: GitAnswers,
  ): Promise<GitUnmergedCommit[] | undefined> {
    return await this.firstCommits(
      this.commitsReaders,
      projectId,
      ref,
      answers,
    );
  }

  /**
   * The commits the default branch has and `ref`, a branch or a sha, lacks
   * (#Q6468): where the copy a cherry-pick made of one of `ref`'s commits
   * is found. Undefined when no reader can say, or one failed.
   */
  public async defaultCommitsSince(
    projectId: number,
    ref: string,
  ): Promise<GitUnmergedCommit[] | undefined> {
    return await this.firstCommits(this.defaultCommitsReaders, projectId, ref);
  }

  protected async firstCommits(
    readers: GitBranchUnmergedCommitsReader[],
    projectId: number,
    ref: string,
    answers?: GitAnswers,
  ): Promise<GitUnmergedCommit[] | undefined> {
    for (const reader of readers) {
      try {
        const commits = await reader(projectId, ref, answers);
        if (commits) return commits;
      } catch (error) {
        this.unanswered(projectId, ref, error);
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * Whether the repository holds this commit off its default branch (#Q5793):
   * pushed to a branch nothing landed yet. Undefined when the repository did
   * not answer (#Q6371).
   */
  public async hasUnmergedCommit(
    projectId: number,
    sha: string,
    answers?: GitAnswers,
  ): Promise<boolean | undefined> {
    return await this.anyUnmerged(this.commitCheckers, projectId, sha, answers);
  }

  /**
   * True once one checker says so, undefined when none did and one failed.
   */
  protected async anyUnmerged(
    checkers: Array<GitBranchUnmergedChecker | GitCommitUnmergedChecker>,
    projectId: number,
    ref: string,
    answers?: GitAnswers,
  ): Promise<boolean | undefined> {
    let answer: false | undefined = false;
    for (const checker of checkers) {
      try {
        if (await checker(projectId, ref, answers)) return true;
      } catch (error) {
        this.unanswered(projectId, ref, error);
        answer = undefined;
      }
    }
    return answer;
  }

  protected unanswered(projectId: number, ref: string, error: unknown): void {
    this.log.warn("The repository did not say whether a ref is merged", {
      projectId,
      ref,
      error,
    });
  }
}
