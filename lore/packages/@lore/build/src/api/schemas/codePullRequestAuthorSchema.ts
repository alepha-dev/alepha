import { type Infer, z } from "alepha";

export const codePullRequestAuthorSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  username: z.string().optional(),
  picture: z.string().optional(),
});

export type CodePullRequestAuthor = Infer<typeof codePullRequestAuthorSchema>;
