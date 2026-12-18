import { type Infer, z } from "alepha";

export const CODE_PULL_REQUEST_REVIEW_STATES = [
  "approved",
  "changes_requested",
  "commented",
] as const;

export const codeReviewStateSchema = z.enum(CODE_PULL_REQUEST_REVIEW_STATES);

export type CodeReviewState = Infer<typeof codeReviewStateSchema>;
