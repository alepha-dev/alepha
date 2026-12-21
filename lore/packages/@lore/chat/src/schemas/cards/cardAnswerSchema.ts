import { type Infer, z } from "alepha";

/**
 * How the mentioner answered a card's input (#E249), written once.
 * `value` is `{ posts }` for a button, `{ choice }` for a choice (the
 * labels taken), `{ values }` for a field or a form (by field name), or
 * `{ text }` for a typed reply that matched no button.
 *
 * `value` is a loose record: the ORM refuses a union in a column.
 */
export const cardAnswerSchema = z.object({
  at: z.datetime(),
  by: z.uuid(),
  byName: z.text({ maxLength: 200 }).optional(),
  value: z.record(z.text(), z.any()),
});

export type CardAnswer = Infer<typeof cardAnswerSchema>;
