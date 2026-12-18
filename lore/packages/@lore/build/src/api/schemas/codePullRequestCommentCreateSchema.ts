import { type Infer, z } from "alepha";

import { codeDiffSideSchema } from "./codeDiffSideSchema.ts";

export const codePullRequestCommentCreateSchema = z.object({
  body: z.text({ minLength: 1, maxLength: 65_536 }),
  parentId: z.uuid().optional(),
  path: z.text({ maxLength: 1024 }).optional(),
  side: codeDiffSideSchema.optional(),
  line: z.integer().min(1).optional(),
  commitSha: z.text({ minLength: 40, maxLength: 40 }).optional(),
});

export type CodePullRequestCommentCreate = Infer<
  typeof codePullRequestCommentCreateSchema
>;
