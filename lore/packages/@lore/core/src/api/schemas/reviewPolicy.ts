/**
 * Quest Flow review policy (#E241, #Q5712), per project.
 *
 * Decides whether finishing `in_progress` transitions directly to `landing`
 * (Solo / AI Fast Lane) or pauses in `review` for human approval (Team /
 * Compliance Lane):
 *
 * - `none`: `in_progress -> landing` directly (default; stored as no value).
 * - `always`: `in_progress -> review` for every code quest/epic; a member
 *   approves (`review -> landing`) or requests changes (`review -> in_progress`).
 * - `risk`: `in_progress -> review` when the work carries high-risk markers
 *   (e.g. migrations, auth/security, or explicit risk tags); otherwise straight
 *   to `landing`.
 */
export const REVIEW_POLICIES = ["none", "always", "risk"] as const;

export type ReviewPolicy = (typeof REVIEW_POLICIES)[number];

export const REVIEW_POLICY_DEFAULT: ReviewPolicy = "none";
