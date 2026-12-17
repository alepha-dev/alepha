import { z } from "alepha";
import { UnauthorizedError } from "alepha/server";

/**
 * The action was not present in the caller's registry view.
 */
export const ActionNotFoundError = UnauthorizedError.extend({
  name: "ACTION_NOT_FOUND",
  schema: z.object({ action: z.string() }),
  message: ({ action }) => `Action ${action} not found.`,
});

export type ActionNotFoundError = InstanceType<typeof ActionNotFoundError>;
