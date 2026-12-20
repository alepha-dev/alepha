import { AlephaError } from "alepha";

export type GitBranchUnmergedChecker = (
  projectId: number,
  branch: string,
) => Promise<boolean>;

/**
 * Cross-package branch-state registry (#E243, #Q5739, #E244, #Q5750):
 * Build registers the Lore Git implementation and Core registers the external
 * forge implementation (`CodeForgeProvider.compareCommits`); Plan queries it
 * from `QuestLandingService.landsOnComplete`.
 */
export class GitBranchRegistry {
  protected checkers: GitBranchUnmergedChecker[] = [];

  public register(checker: GitBranchUnmergedChecker): void {
    if (this.checkers.includes(checker)) {
      throw new AlephaError("Git branch checker already registered");
    }
    this.checkers.push(checker);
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
}
