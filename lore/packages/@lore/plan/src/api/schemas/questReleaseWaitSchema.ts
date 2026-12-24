import { type Infer, z } from "alepha";

/**
 * What a quest nobody started waits for (#Q6321): the release it ships in,
 * its own or its epic's, depends on another one that is not published, so it
 * cannot be accepted yet. Both are named by tag, or by reference for a
 * release that has none.
 */
export const questReleaseWaitSchema = z.object({
  /**
   * The release the quest ships in.
   */
  release: z.string(),
  /**
   * The release to publish first.
   */
  predecessor: z.string(),
});

export type QuestReleaseWait = Infer<typeof questReleaseWaitSchema>;
