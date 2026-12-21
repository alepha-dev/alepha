import { type Infer, z } from "alepha";

/**
 * A Lore item named by reference (#E249), drawn live: its title and status
 * are read when the card is shown, never copied into it. `id` is the
 * item's number for a quest, an epic or a folio (`12` for `#Q12`), the
 * job's id for a job.
 */
export const cardRefBlockSchema = z.object({
  type: z.literal("ref"),
  kind: z.enum(["quest", "epic", "folio", "job"]),
  id: z.text({ maxLength: 64 }),
});

export type CardRefBlock = Infer<typeof cardRefBlockSchema>;
