import { type Infer, z } from "alepha";
import { authenticationResponseJsonSchema } from "alepha/security";

/**
 * What adding or removing a passkey carries to prove it is the account
 * holder asking, not a borrowed session: the current password when the
 * account has one, else a fresh user-verified assertion from one of its
 * passkeys (options from `POST /users/me/passkeys/proof/options`), else
 * nothing. `GET /users/me/passkeys` says which, in `proof`.
 *
 * `emailCode` stands in for the assertion when that list says so in
 * `emailCode`: a code sent by `POST /users/me/passkeys/proof/code`, for an
 * account whose passkey is lost. Adding and removing a passkey take it, the
 * other writes that carry this proof do not.
 */
export const passkeyProofSchema = z.object({
  currentPassword: z.text({ maxLength: 1024, trim: false }).optional(),
  assertion: authenticationResponseJsonSchema.optional(),
  emailCode: z.text({ maxLength: 16 }).optional(),
});

export type PasskeyProof = Infer<typeof passkeyProofSchema>;
