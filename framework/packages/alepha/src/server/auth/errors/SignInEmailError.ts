import { z } from "alepha";
import { BadRequestError } from "alepha/server";

/**
 * A sign-in code cannot be sent to the address the person typed:
 *
 * - `malformed`: it is not an email address.
 * - `unreachable`: the mail provider refuses it for good.
 *
 * It names no account: the provider's refusal is about the address, met by
 * the code as by the "no account here" mail. The sign-in page says `reason` in its own words.
 */
export const SignInEmailError = BadRequestError.extend({
  name: "SIGN_IN_EMAIL_REFUSED",
  schema: z.object({ reason: z.enum(["malformed", "unreachable"]) }),
  message: "No sign-in code can be sent to this address",
});

export type SignInEmailError = InstanceType<typeof SignInEmailError>;
