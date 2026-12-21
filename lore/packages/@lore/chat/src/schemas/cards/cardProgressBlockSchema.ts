import { type Infer, z } from "alepha";

/**
 * A progress bar (#E249): `value` out of `max` (100 when absent).
 */
export const cardProgressBlockSchema = z.object({
  type: z.literal("progress"),
  label: z.text({ maxLength: 80 }),
  value: z.number().min(0),
  max: z.number().positive().optional(),
});

export type CardProgressBlock = Infer<typeof cardProgressBlockSchema>;
