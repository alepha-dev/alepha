import { type Infer, z } from "alepha";

export const codePullRequestCreateSchema = z.object({
  title: z.text({ minLength: 1, maxLength: 500 }),
  body: z.text({ maxLength: 65_536 }).optional(),
  headRef: z.text({ minLength: 1, maxLength: 255 }),
  baseRef: z.text({ minLength: 1, maxLength: 255 }).optional(),
  draft: z.boolean().optional(),
});

export type CodePullRequestCreate = Infer<typeof codePullRequestCreateSchema>;
