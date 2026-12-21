import { type Infer, z } from "alepha";

/**
 * A change to a file, as a unified diff (#E249).
 */
export const cardDiffBlockSchema = z.object({
  type: z.literal("diff"),
  path: z.text({ maxLength: 300 }).optional(),
  patch: z.text({ maxLength: 12000, trim: false }),
});

export type CardDiffBlock = Infer<typeof cardDiffBlockSchema>;
