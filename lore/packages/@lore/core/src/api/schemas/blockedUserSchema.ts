import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";

/**
 * A person the caller blocked, as their account settings list them: the
 * public card, never the email.
 */
export const blockedUserSchema = users.schema
  .pick({
    id: true,
    username: true,
    firstName: true,
    lastName: true,
    picture: true,
  })
  .extend({
    blockedAt: z.datetime(),
  });

export type BlockedUser = Infer<typeof blockedUserSchema>;
