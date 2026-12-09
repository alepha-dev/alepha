import { z } from "alepha";

/**
 * A member as `project_info` lists them (#E196): the handle a quest is
 * assigned by, and whether one can be.
 */
export const projectInfoMemberSchema = z.object({
  /**
   * The handle `quest_assign` and `quest_create`'s `assignee` take.
   */
  username: z.string().optional(),
  id: z.uuid(),
  name: z.string().optional(),
  /**
   * Their rank's name in this project.
   */
  rank: z.string().optional(),
  /**
   * Whether a quest can be assigned to them (their rank grants
   * `quest:update`).
   */
  assignable: z.boolean(),
  /**
   * Only for a caller holding `member:read`.
   */
  email: z.string().optional(),
});
