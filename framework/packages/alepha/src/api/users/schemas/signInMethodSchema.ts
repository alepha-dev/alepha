import { type Infer, z } from "alepha";

/**
 * A way a realm lets a person sign in, as listed in `settings.signIn`.
 *
 * - `"code"`: the person types their email and receives a one-time code by
 *   mail. Their first code creates their account, after a profile step when
 *   the realm asks for a username or names.
 * - `"password"`: the password, for an account that has one.
 * - `"passkey"`: a passkey (WebAuthn) added from the account page.
 *
 * The list is a set: its order changes nothing. With `"code"`, the sign-in
 * page asks for the address first and shows the method that account has
 * (the password when it holds one, else the code); without it, the page is
 * one screen with the identifier and the password. `["passkey"]` alone is
 * refused unless an OAuth provider can create the account.
 *
 * OAuth providers (`identities.google`, ...) are not in this list: they keep
 * their own buttons.
 */
export const signInMethodSchema = z.enum(["code", "password", "passkey"]);

export type SignInMethod = Infer<typeof signInMethodSchema>;
