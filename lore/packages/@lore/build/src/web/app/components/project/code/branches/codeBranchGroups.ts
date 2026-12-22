import type { CodeBranch } from "../../../../../../api/schemas/codeBranchSchema.ts";

export type CodeBranchGroupKey =
  | "default"
  | "landing"
  | "epics"
  | "quests"
  | "runs"
  | "others";

export interface CodeBranchGroup {
  key: CodeBranchGroupKey;
  branches: CodeBranch[];
}

const ORDER: CodeBranchGroupKey[] = [
  "default",
  "landing",
  "epics",
  "quests",
  "runs",
  "others",
];

const OWNERS = { epic: "epics", quest: "quests", run: "runs" } as const;

/**
 * Where Lore's landing job stacks the branches it verifies.
 */
const LANDING = "lore/land";

const keyOf = (branch: CodeBranch): CodeBranchGroupKey =>
  branch.isDefault
    ? "default"
    : branch.name === LANDING
      ? "landing"
      : branch.owner
        ? OWNERS[branch.owner.kind]
        : "others";

/**
 * The branches by what they are for, the latest first in each group, and only
 * those `query` names by branch, title or number (`#Q12`, `#E3`).
 */
export const codeBranchGroups = (
  branches: CodeBranch[],
  query: string,
): CodeBranchGroup[] => {
  const words = query.trim().toLowerCase();
  const groups = new Map<CodeBranchGroupKey, CodeBranch[]>(
    ORDER.map((key) => [key, []]),
  );
  for (const branch of branches) {
    if (words && !named(branch).includes(words)) continue;
    groups.get(keyOf(branch))!.push(branch);
  }
  return ORDER.map((key) => ({
    key,
    branches: groups
      .get(key)!
      .sort(
        (a, b) => (b.commit?.committedAt ?? 0) - (a.commit?.committedAt ?? 0),
      ),
  })).filter((it) => it.branches.length > 0);
};

/**
 * The number a branch goes by: its epic's, or its quests'.
 */
export const codeBranchRefs = (branch: CodeBranch): string[] =>
  branch.owner?.kind === "epic" && branch.owner.number
    ? [`#E${branch.owner.number}`]
    : branch.owner?.kind === "quest" && branch.owner.number
      ? [`#Q${branch.owner.number}`]
      : branch.quests.map((it) => `#Q${it.number}`);

/**
 * What a branch is about: its quest or epic, or its last commit.
 */
export const codeBranchTitle = (branch: CodeBranch): string =>
  branch.owner?.title || branch.commit?.subject || "";

const named = (branch: CodeBranch): string =>
  [branch.name, codeBranchTitle(branch), ...codeBranchRefs(branch)]
    .join(" ")
    .toLowerCase();
