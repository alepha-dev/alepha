import { type Infer, z } from "alepha";

import { codeReviewStateSchema } from "./codeReviewStateSchema.ts";

export const codePullRequestReviewCreateSchema = z.object({
  state: codeReviewStateSchema,
  body: z.text({ maxLength: 65_536 }).optional(),
});

export type CodePullRequestReviewCreate = Infer<
  typeof codePullRequestReviewCreateSchema
>;
