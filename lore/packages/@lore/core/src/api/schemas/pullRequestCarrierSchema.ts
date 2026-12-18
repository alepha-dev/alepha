import { type Infer, z } from "alepha";

export const pullRequestCarrierSchema = z.object({
  url: z.string(),
  quests: z.array(
    z.object({
      number: z.integer(),
      title: z.string(),
      status: z.string(),
    }),
  ),
  epics: z.array(
    z.object({
      number: z.integer(),
      title: z.string(),
      status: z.string(),
    }),
  ),
});

export type PullRequestCarrierItem = Infer<typeof pullRequestCarrierSchema>;
