import { type Infer, z } from "alepha";

import { PROMPT_ARG_TYPES } from "../../../../../../api/schemas/promptValues.ts";

/**
 * The item a pinnable page or a row gives (#Q4284): its type, the value its
 * arg takes (an epic's or a quest's number, a release's tag), and its status, which decides
 * whether a prompt whose arg does not accept it is offered.
 */
export const pinnedPromptItemSchema = z.object({
  type: z.enum(PROMPT_ARG_TYPES),
  value: z.string(),
  status: z.string().optional(),
  /**
   * Why no prompt taking this item can run on it right now, shown beside
   * their disabled Run action (a release with unfinished quests, #Q6101). A
   * prompt with no arg of the item's type is not concerned.
   */
  blocked: z.string().optional(),
  /**
   * Prompt names that cannot run on this item right now, mapped to the
   * reason shown beside their disabled Run action (e.g. `work-epic` on a
   * dependency-blocked epic, #Q5411).
   */
  blockedPrompts: z.record(z.string(), z.string()).optional(),
});

export type PinnedPromptItem = Infer<typeof pinnedPromptItemSchema>;
