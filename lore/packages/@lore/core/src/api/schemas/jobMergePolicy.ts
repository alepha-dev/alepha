/**
 * How a pull request an agent job opened lands (#Q4690), per project. No job
 * merges under any of them (#Q5102): Lore lands the ready job pull requests,
 * one alone or a batch stacked by the landing job (#Q5101).
 *
 * - `lore`: Lore rebase-merges through its GitHub App once green and
 *   mergeable, and turns on auto-merge when a merge queue refuses it. The
 *   default, and stored as no value.
 * - `github`: Lore turns on GitHub's auto-merge, and GitHub lands it.
 * - `review`: nobody merges it, and no landing job starts: it waits for a
 *   person, listed under Needs you once its job ended.
 */
export const JOB_MERGE_POLICIES = ["lore", "github", "review"] as const;

export type JobMergePolicy = (typeof JOB_MERGE_POLICIES)[number];

export const JOB_MERGE_POLICY_DEFAULT: JobMergePolicy = "lore";
