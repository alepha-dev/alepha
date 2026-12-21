import { AlephaError } from "alepha";

export {
  batchBranchOf,
  parseQuestFlowBranch,
  type QuestFlowBranchTarget,
  questFlowBranchOf,
} from "../schemas/questFlowBranch.ts";

export interface GitPushGuardInput {
  projectId: number;
  repositoryId: string;
  defaultBranch: string;
  commands: ReadonlyArray<{ ref: string; oldId: string; newId: string }>;
  userId?: string;
}

export type GitPushGuard = (
  input: GitPushGuardInput,
) => Promise<string | undefined>;

/**
 * Cross-package push guard registry (#E241, #Q5713): Build invokes registered
 * guards inside `GitHttpController.refusalOf` before accepting a push; Plan
 * registers the Quest Flow guard enforcing `q/<id>` / `e/<n>` branch ownership
 * (`in_progress` only, frozen while `review` or `landing`).
 */
export class GitPushGuardRegistry {
  protected guards: GitPushGuard[] = [];

  public register(guard: GitPushGuard): void {
    if (this.guards.includes(guard)) {
      throw new AlephaError("Git push guard already registered");
    }
    this.guards.push(guard);
  }

  public async check(input: GitPushGuardInput): Promise<string | undefined> {
    for (const guard of this.guards) {
      const refusal = await guard(input);
      if (refusal) return refusal;
    }
    return undefined;
  }
}
