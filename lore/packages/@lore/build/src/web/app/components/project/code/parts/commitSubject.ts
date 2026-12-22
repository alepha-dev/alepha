/**
 * The kinds of change a Conventional Commit subject may claim, and the hue
 * each is drawn in (`--fi-*`). Any other word before a colon is prose.
 */
export const COMMIT_TYPES: Record<string, string> = {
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
  type?: string;
  scope?: string;
  /**
   * What is left once the type, the scope and the quest references at the
   * end are said elsewhere on the row.
   */
  text: string;
}

/**
 * A commit subject read as `type(scope): text (#Q12, #E3)`. A subject with
 * no known type is its own text, and one with nothing but references keeps
 * them, so a row is never blank.
 */
export const commitSubject = (subject: string): CommitSubject => {
  const match = /^([a-z]+)(?:\(([^)]*)\))?!?:\s*(.+)$/i.exec(subject);
  const type = match?.[1]?.toLowerCase();
  const known = type !== undefined && Object.hasOwn(COMMIT_TYPES, type);
  const rest = (known ? match![3]! : subject).trim();
  const text = rest.replace(/\s*\((?:#[A-Z]?\d+(?:,\s*)?)+\)\s*$/i, "").trim();
  return {
    ...(known ? { type } : {}),
    ...(known && match![2] ? { scope: match![2] } : {}),
    text: text || rest,
  };
};
