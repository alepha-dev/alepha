import { type Infer, z } from "alepha";

/**
 * A client the application declares as its own in
 * `oauthOptions.firstPartyClients`: a public one, bound by PKCE.
 */
export const oauthFirstPartyClientSchema = z.object({
  clientId: z.text({ maxLength: 512 }),
  /**
   * What the consent screen calls it, e.g. "Notes for iPhone and Android".
   */
  clientName: z.text({ maxLength: 200 }),
  /**
   * Where the code may be delivered: https, http to the loopback, or a
   * private-use scheme such as `com.example.notes://auth/callback`.
   */
  redirectUris: z.array(z.text({ maxLength: 2048 })).min(1),
});

export type OAuthFirstPartyClient = Infer<typeof oauthFirstPartyClientSchema>;
