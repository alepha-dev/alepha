import { type Infer, z } from "alepha";

/**
 * The mark of a message Lore posted to wake an Agents session (#Q5803): the
 * wake it fired, a timer or an event, the note the bot left for itself and,
 * for an event, what happened. The page draws such a message as a compact
 * "Woken" row, never as something the member typed.
 */
export const chatMessageWakeSchema = z.object({
  wakeId: z.uuid(),
  kind: z.enum(["timer", "event"]),
  note: z.text({ maxLength: 500 }),
  event: z.text({ maxLength: 500 }).optional(),
});

export type ChatMessageWake = Infer<typeof chatMessageWakeSchema>;
