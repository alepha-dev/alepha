import { type Infer, z } from "alepha";

/**
 * What a session that writes left unpushed on a host (#Q6492), as its last
 * job there said: one entry per worktree, since a session moved to another
 * host or agent leaves its own behind.
 */
export const chatKeptWorkSchema = z.object({
  hostId: z.uuid(),
  workspace: z.text({ maxLength: 64 }),
  /** The end of that job: the host's `runners:workspaceTtl` counts from it. */
  endedAt: z.datetime(),
  /**
   * Both absent when the host kept the worktree for another reason: a rebase
   * under way, a state it could not read.
   */
  commits: z.integer().optional(),
  changes: z.integer().optional(),
  /**
   * The host lost the job, restarted under it, and never read the worktree:
   * it is there, and may hold nothing unpushed.
   */
  unread: z.boolean().optional(),
});

export type ChatKeptWork = Infer<typeof chatKeptWorkSchema>;
