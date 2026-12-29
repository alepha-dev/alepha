import { type Infer, z } from "alepha";

/**
 * A reporter the project trusts (#Q4725), as Quests > Feedback in the settings
 * lists it: who, since when, and the member who trusted them.
 */
export const trustedReporterResourceSchema = z.object({
  userId: z.uuid(),
  name: z.string().optional(),
  username: z.string().optional(),
  picture: z.string().optional(),
  trustedAt: z.datetime(),
  trustedBy: z
    .object({
      id: z.uuid(),
      name: z.string().optional(),
    })
    .optional(),
});

export type TrustedReporterResource = Infer<
  typeof trustedReporterResourceSchema
>;
