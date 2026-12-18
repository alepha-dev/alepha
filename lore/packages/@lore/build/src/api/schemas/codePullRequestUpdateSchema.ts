import { type Infer, z } from "alepha";

export const codePullRequestUpdateSchema = z.object({
  title: z.text({ minLength: 1, maxLength: 500 }).optional(),
  body: z.text({ maxLength: 65_536 }).optional(),
  baseRef: z.text({ minLength: 1, maxLength: 255 }).optional(),
});

export type CodePullRequestUpdate = Infer<typeof codePullRequestUpdateSchema>;
