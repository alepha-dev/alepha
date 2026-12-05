import { type Infer, z } from "alepha";

/**
 * A way a realm lets a person sign in, as listed in `settings.signIn`.
 *
 * - `"code"`: the person types their email and receives a one-time code by
 *   mail. Their first code creates their account.
 * - `"password"`: the email (or username) and password form.
 * - `"passkey"`: a passkey (WebAuthn) added from the account page.
 *
 * OAuth providers (`identities.google`, ...) are not in this list: they keep
 * their own buttons.
 */
export const signInMethodSchema = z.enum(["code", "password", "passkey"]);

export type SignInMethod = Infer<typeof signInMethodSchema>;
