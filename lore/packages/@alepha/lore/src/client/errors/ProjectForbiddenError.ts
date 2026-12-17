import { z } from "alepha";
import { ForbiddenError } from "alepha/server";

/**
 * A project-scoped permission refusal that already names the project and the
 * role the caller holds in it (for example a loan's borrower or a move's
 * target).
 */
export const ProjectForbiddenError = ForbiddenError.extend({
  name: "PROJECT_FORBIDDEN",
  schema: z.object({
    project: z.string(),
    role: z.string(),
  }),
});

export type ProjectForbiddenError = InstanceType<typeof ProjectForbiddenError>;
