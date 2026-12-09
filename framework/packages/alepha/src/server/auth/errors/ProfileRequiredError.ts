import { UnauthorizedError } from "alepha/server";

import { profileRequiredSchema } from "../schemas/profileRequiredSchema.ts";

/**
 * Raised by `/_auth/code/verify` when the code proved an address with no
 * account, on a realm that asks for more before creating one (a username,
 * the names). The proof is held in the attempt cookie for a short while,
 * and `/_auth/code/complete` takes the fields and opens the session.
 *
 * A 401 carrying structured `data`, as `MfaRequiredError`: the verify route
 * keeps its token response, and a caller branches with
 * `error instanceof ProfileRequiredError`.
 */
export const ProfileRequiredError = UnauthorizedError.extend({
  name: "PROFILE_REQUIRED",
  schema: profileRequiredSchema,
  message: "The account needs a few more details before it is created",
});

export type ProfileRequiredError = InstanceType<typeof ProfileRequiredError>;
