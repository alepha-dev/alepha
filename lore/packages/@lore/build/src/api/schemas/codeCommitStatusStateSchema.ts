import { type Infer, z } from "alepha";

export const CODE_COMMIT_STATUS_STATES = [
  "pending",
  "passing",
  "failing",
] as const;

export const codeCommitStatusStateSchema = z.enum(CODE_COMMIT_STATUS_STATES);

export type CodeCommitStatusState = Infer<typeof codeCommitStatusStateSchema>;
