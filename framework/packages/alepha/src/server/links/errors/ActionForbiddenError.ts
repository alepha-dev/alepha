import { z } from "alepha";
import { ForbiddenError } from "alepha/server";

/**
 * The action exists on the server, but the caller is not permitted to invoke it.
 */
export const ActionForbiddenError = ForbiddenError.extend({
  name: "ACTION_FORBIDDEN",
  schema: z.object({ action: z.string() }),
  message: ({ action }) => `Action ${action} is not allowed for this user.`,
});

export type ActionForbiddenError = InstanceType<typeof ActionForbiddenError>;
