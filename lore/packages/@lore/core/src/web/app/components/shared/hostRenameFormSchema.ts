import { z } from "alepha";

/**
 * A host's slug and display name (#Q4677): the two fields of the console's
 * Rename dialog. The slug is normalised and checked by the server, which
 * answers a slug already taken in the home project.
 */
export const hostRenameFormSchema = z.object({
  slug: z.text({ maxLength: 64 }),
  label: z.text({ maxLength: 100 }).optional(),
});
