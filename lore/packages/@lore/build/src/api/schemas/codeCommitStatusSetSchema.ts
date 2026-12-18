import { type Infer, z } from "alepha";

import { codeCommitStatusStateSchema } from "./codeCommitStatusStateSchema.ts";

export const codeCommitStatusSetSchema = z.object({
  context: z.text({ minLength: 1, maxLength: 200 }),
  state: codeCommitStatusStateSchema,
  description: z.text({ maxLength: 500 }).optional(),
  targetUrl: z.text({ maxLength: 500 }).optional(),
});

export type CodeCommitStatusSet = Infer<typeof codeCommitStatusSetSchema>;
