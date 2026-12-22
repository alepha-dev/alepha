import type { CodeCommitType } from "../../../../../../api/schemas/codeCommitTypeSchema.ts";

/**
 * The hue each kind of change is drawn in (`--fi-*`).
 */
export const COMMIT_TYPES: Record<CodeCommitType, string> = {
  feat: "green",
  fix: "amber",
  docs: "blue",
  style: "violet",
  refactor: "cyan",
  perf: "orange",
  test: "green",
  build: "slate",
  ci: "slate",
  chore: "slate",
  revert: "red",
};

export interface CommitSubject {
  type?: CodeCommitType;
  scope?: string;
  /**
   * What is left once the type, the scope and the quest references at the
   * end are said elsewhere on the row.
   */
  text: string;
}

export const isCommitType = (value: string): value is CodeCommitType =>
  Object.hasOwn(COMMIT_TYPES, value);

/**
 * A commit subject read as `type(scope): text (#Q12, #E3)`. A subject with
 * no known type is its own text, and one with nothing but references keeps
 * them, so a row is never blank.
 */
export const commitSubject = (subject: string): CommitSubject => {
  const match = /^([a-z]+)(?:\(([^)]*)\))?!?:\s*(.+)$/i.exec(subject);
  const type = match?.[1]?.toLowerCase();
  const known = type !== undefined && isCommitType(type);
  const rest = (known ? match![3]! : subject).trim();
  const text = rest.replace(/\s*\((?:#[A-Z]?\d+(?:,\s*)?)+\)\s*$/i, "").trim();
  return {
    ...(known ? { type } : {}),
    ...(known && match![2] ? { scope: match![2] } : {}),
    text: text || rest,
  };
};
