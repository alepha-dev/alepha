import { type Infer, z } from "alepha";

export const CODE_PULL_REQUEST_STATES = [
  "open",
  "draft",
  "merged",
  "closed",
] as const;

export const codePullRequestStateSchema = z.enum(CODE_PULL_REQUEST_STATES);

export type CodePullRequestState = Infer<typeof codePullRequestStateSchema>;
