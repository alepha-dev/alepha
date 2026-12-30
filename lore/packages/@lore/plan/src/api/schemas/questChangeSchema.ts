import { type Infer, z } from "alepha";

/**
 * One field an update changed, as the update's own answer tells it (#Q6591).
 * `from` and `to` are what a reader sees, a label rather than an id, and are
 * absent for a field with no value short enough to print. `added` and
 * `removed` count the lines of a text, or objectives.
 */
export const questChangeSchema = z.object({
  field: z.string(),
  from: z.string().optional(),
  to: z.string().optional(),
  added: z.integer().min(0).optional(),
  removed: z.integer().min(0).optional(),
});

export type QuestChange = Infer<typeof questChangeSchema>;
