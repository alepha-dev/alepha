import { sigilViolation } from "@alepha/lore/sigil";
import { type Infer, z } from "alepha";

/**
 * Compact view of a `project_errors` group linked to a quest, shown in the
 * quest detail rail (#Q5385).
 */
export const questLinkedErrorSchema = z.object({
  id: z.integer(),
  name: z.string(),
  message: z.string(),
  count: z.int64(),
  origin: z.enum(["client", "server", "run"]),
  lastSeenAt: z.string(),
  violation: sigilViolation.optional(),
});

export type QuestLinkedError = Infer<typeof questLinkedErrorSchema>;
