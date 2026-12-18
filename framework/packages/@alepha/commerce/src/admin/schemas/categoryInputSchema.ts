import { z } from "alepha";

export const categoryInputSchema = z.object({
  name: z.text({ minLength: 1, maxLength: 200 }),
  slug: z.text({ minLength: 1, maxLength: 200 }),
  parentId: z.uuid().optional(),
  description: z.text({ maxLength: 4000 }).optional(),
  position: z.integer().optional(),
  published: z.boolean().optional(),
});
