import { type Infer, z } from "alepha";

/**
 * The answer of `GET /_auth/id-token/nonce`.
 */
export const idTokenNonceResponseSchema = z.object({
  /**
   * Sent back with the ID token, whose own `nonce` claim is its SHA-256, in
   * hexadecimal. Good for one sign-in, for ten minutes.
   */
  nonce: z.text(),
  /**
   * The providers whose ID tokens this realm takes.
   */
  providers: z.array(z.text()),
});

export type IdTokenNonceResponse = Infer<typeof idTokenNonceResponseSchema>;
