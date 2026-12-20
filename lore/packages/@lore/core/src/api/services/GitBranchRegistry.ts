import { AlephaError } from "alepha";

export type GitBranchUnmergedChecker = (
  projectId: number,
  branch: string,
) => Promise<boolean>;

/**
 * Cross-package branch-state registry (#E243, #Q5739): Build registers the
 * Lore Git implementation checking whether a branch exists and has commits
 * ahead of the repository's default branch; Plan queries it from
 * `QuestLandingService.landsOnComplete`.
 */
export class GitBranchRegistry {
  protected checker?: GitBranchUnmergedChecker;

  public register(checker: GitBranchUnmergedChecker): void {
    if (this.checker) {
      throw new AlephaError("Git branch checker already registered");
    }
    this.checker = checker;
  }

  public async hasUnmergedBranch(
    projectId: number,
    branch: string,
  ): Promise<boolean> {
    if (!this.checker) return false;
    return this.checker(projectId, branch);
  }
}
