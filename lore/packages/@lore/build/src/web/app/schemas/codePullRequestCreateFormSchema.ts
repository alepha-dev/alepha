import { type Infer, z } from "alepha";

export const codePullRequestCreateFormSchema = z.object({
  headRef: z.text({ minLength: 1, maxLength: 255 }),
  baseRef: z.text({ minLength: 1, maxLength: 255 }),
  title: z.text({ minLength: 1, maxLength: 255 }),
  body: z.string().max(65_536).optional(),
  draft: z.boolean().optional(),
});

export type CodePullRequestCreateFormValues = Infer<
  typeof codePullRequestCreateFormSchema
>;
