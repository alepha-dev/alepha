import { type Infer, z } from "alepha";

/**
 * One input of a `field` or `form` block (#E249): a line of text, a longer
 * text or a number, named by `name` in what is posted.
 */
export const cardFieldSchema = z.object({
  name: z.text({ maxLength: 40 }),
  label: z.text({ maxLength: 80 }),
  input: z.enum(["text", "textarea", "number"]).optional(),
  placeholder: z.text({ maxLength: 120 }).optional(),
  required: z.boolean().optional(),
});

export type CardField = Infer<typeof cardFieldSchema>;
