/**
 * How a pull request an agent job opened lands (#Q4690), per project:
 *
 * - `lore`: Lore rebase-merges it through its GitHub App once it is ready,
 *   every check is green and GitHub reports it mergeable, and starts a
 *   follow-up job to rebase it when it conflicts. The default, and stored
 *   as no value.
 * - `github`: GitHub's auto-merge lands it, which the job turns on; Lore
 *   merges nothing.
 * - `review`: nobody merges it: it waits for a person, listed under Needs
 *   you once its job ended.
 */
export const JOB_MERGE_POLICIES = ["lore", "github", "review"] as const;

export type JobMergePolicy = (typeof JOB_MERGE_POLICIES)[number];

export const JOB_MERGE_POLICY_DEFAULT: JobMergePolicy = "lore";
