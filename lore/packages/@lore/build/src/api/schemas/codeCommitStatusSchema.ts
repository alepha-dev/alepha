import { type Infer, z } from "alepha";

import { codeCommitStatusStateSchema } from "./codeCommitStatusStateSchema.ts";

export const codeCommitStatusSchema = z.object({
  id: z.uuid(),
  repositoryId: z.integer(),
  sha: z.string(),
  context: z.string(),
  state: codeCommitStatusStateSchema,
  description: z.string().optional(),
  targetUrl: z.string().optional(),
  createdBy: z.uuid().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CodeCommitStatus = Infer<typeof codeCommitStatusSchema>;
