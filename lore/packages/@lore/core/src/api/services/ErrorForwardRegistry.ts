import { AlephaError } from "alepha";

/**
 * The quests errors were forwarded to (#Q3009): an error names its quest, and
 * only Work knows whether that quest finished. Quests are Work's and errors
 * Ship's, and neither module may import the other, so Work registers here and
 * Ship asks.
 */
export class ErrorForwardRegistry {
  protected source?: ProjectErrorForwardSource;

  public register(source: ProjectErrorForwardSource): void {
    if (this.source) {
      throw new AlephaError("An error forward source is already registered");
    }
    this.source = source;
  }

  /**
   * Nothing without a source: a project can run Ship with no Work module.
   */
  public async forwardedProjectErrors(
    projectId: number,
  ): Promise<ProjectErrorForward[]> {
    return (await this.source?.(projectId)) ?? [];
  }
}

export type ProjectErrorForwardSource = (
  projectId: number,
) => Promise<ProjectErrorForward[]>;

export interface ProjectErrorForward {
  errorId: number;
  completedAt?: string;
}
