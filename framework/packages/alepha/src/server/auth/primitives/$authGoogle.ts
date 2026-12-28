import { $context, AlephaError, z } from "alepha";
import type { IssuerPrimitive } from "alepha/security";

import { clientIdList } from "../helpers/clientIdList.ts";
import {
  $auth,
  type LinkAccountFn,
  type OidcOptions,
  type WithLinkFn,
} from "./$auth.ts";

/**
 * Already configured Google authentication primitive.
 *
 * Uses OpenID Connect (OIDC) to authenticate users via their Google accounts.
 * Upon successful authentication, it links the Google account to a user session.
 *
 * Environment Variables:
 * - `GOOGLE_CLIENT_ID`: The client ID obtained from the Google Developer Console.
 * - `GOOGLE_CLIENT_SECRET`: The client secret obtained from the Google Developer Console.
 * - `GOOGLE_NATIVE_CLIENT_IDS`: The client IDs of your own iOS and Android apps
 *   that sign in with the phone's sheet, separated by commas.
 */
export const $authGoogle = (
  realm: IssuerPrimitive & WithLinkFn,
  options: Partial<OidcOptions> = {},
) => {
  const { alepha } = $context();

  const env = alepha.parseEnv(
    z.object({
      GOOGLE_CLIENT_ID: z
        .text({
          // Public: it travels in the authorize URL the browser is sent to.
          secret: false,
          description:
            "The OAuth 2.0 client ID obtained from the Google Developer Console.",
        })
        .optional(),
      GOOGLE_CLIENT_SECRET: z
        .text({
          description:
            "The OAuth 2.0 client secret obtained from the Google Developer Console.",
        })
        .optional(),
      GOOGLE_NATIVE_CLIENT_IDS: z
        .text({
          secret: false,
          size: "long",
          description:
            "The client IDs of the iOS and Android apps that sign in with the phone's own sheet, separated by commas.",
        })
        .optional(),
    }),
  );

  const disabled = !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET;

  const name = "google";

  const account: LinkAccountFn | undefined =
    options.account ?? (realm.link ? realm.link(name) : undefined);

  if (!account) {
    throw new AlephaError(
      "Authentication requires a link function in the realm primitive.",
    );
  }

  return $auth({
    issuer: realm,
    name,
    oidc: {
      issuer: "https://accounts.google.com",
      clientId: env.GOOGLE_CLIENT_ID!,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      nativeClientIds: clientIdList(env.GOOGLE_NATIVE_CLIENT_IDS),
      ...options,
      account,
    },
    disabled,
  });
};
