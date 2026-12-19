import { AlephaError } from "alepha";

/**
 * Canonical Quest Flow branch target parsed from a Git branch name (#E241, #Q5713):
 * - `q/<id>` → Loose Quest `#Q<id>`
 * - `e/<n>` → Epic `#E<n>`
 */
export type QuestFlowBranchTarget =
  | { kind: "quest"; number: number; branch: string }
  | { kind: "epic"; number: number; branch: string };

const QUEST_BRANCH = /^q\/([1-9]\d{0,8})$/;
const EPIC_BRANCH = /^e\/([1-9]\d{0,8})$/;

/**
 * Parse a Quest Flow branch name (`q/<id>` or `e/<n>`, with or without
 * `refs/heads/` prefix), or `undefined` when it is not a Quest Flow branch.
 */
export const parseQuestFlowBranch = (
  refOrBranch: string,
): QuestFlowBranchTarget | undefined => {
  const branch = refOrBranch.startsWith("refs/heads/")
    ? refOrBranch.slice("refs/heads/".length)
    : refOrBranch;
  const q = QUEST_BRANCH.exec(branch);
  if (q) return { kind: "quest", number: Number(q[1]), branch };
  const e = EPIC_BRANCH.exec(branch);
  if (e) return { kind: "epic", number: Number(e[1]), branch };
  return undefined;
};

/**
 * Canonical Quest Flow branch name for a loose quest (`q/<shortId>`) or an
 * epic (`e/<epicNumber>`).
 */
export const questFlowBranchOf = (
  item: { kind: "quest"; shortId: number } | { kind: "epic"; number: number },
): string =>
  item.kind === "epic" ? `e/${item.number}` : `q/${item.shortId}`;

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
