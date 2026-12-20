/**
 * Whether Lore lands a project's landing branches on its own (#Q4690,
 * narrowed to two by #Q5781 when pull requests went, #E246).
 *
 * - `lore`: the landing job runs once the five-minute wait runs out. The
 *   default, and stored as no value.
 * - `review`: no landing job starts on its own: a person lands with Land now.
 */
export const JOB_MERGE_POLICIES = ["lore", "review"] as const;

export type JobMergePolicy = (typeof JOB_MERGE_POLICIES)[number];

export const JOB_MERGE_POLICY_DEFAULT: JobMergePolicy = "lore";
