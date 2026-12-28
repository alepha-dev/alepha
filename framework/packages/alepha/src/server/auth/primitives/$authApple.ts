import { $context, AlephaError, z } from "alepha";
import type { IssuerPrimitive } from "alepha/security";

import { signAppleClientSecret } from "../helpers/appleClientSecret.ts";
import { clientIdList } from "../helpers/clientIdList.ts";
import type { OAuth2Profile } from "../providers/ServerAuthProvider.ts";
import {
  $auth,
  type LinkAccountFn,
  type LinkAccountOptions,
  type OidcOptions,
  type WithLinkFn,
} from "./$auth.ts";

/**
 * Already configured Apple authentication primitive.
 *
 * Uses OpenID Connect (OIDC) to authenticate users via their Apple accounts.
 * Upon successful authentication, it links the Apple account to a user session.
 *
 * Apple-specific behavior:
 * - `response_mode=form_post` (required by Apple when requesting `email`/`name`).
 * - Scope: `name email` (Apple does not support the standard `profile` scope).
 * - The user's name is only provided on the first authorization, as a `user`
 *   form field on the POST callback. The framework extracts it and injects
 *   `given_name` / `family_name` / `name` into the profile before linking.
 *   Subsequent logins only return `sub` and `email` in the ID token.
 * - `email_verified` and `is_private_email` are normalized from Apple's
 *   string ("true"/"false") representation to booleans.
 *
 * - The refresh token is kept, encrypted, with the account's identity and
 *   revoked at Apple when the identity is removed or the account deleted, as
 *   Apple asks of an app that offers account deletion.
 *
 * Client secret:
 * Apple's client secret is an ES256 JWT signed with your Apple private key,
 * which Apple accepts for up to 6 months. Give the key itself
 * (`APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`) and a secret is
 * signed for each request, so there is none to rotate. A secret signed ahead
 * of time still works, as `APPLE_CLIENT_SECRET`: sign-in stops the day it
 * expires. The key wins when both are set.
 *
 * Apple redirects to an https domain only, never to localhost.
 *
 * See: https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret
 *
 * Environment Variables:
 * - `APPLE_CLIENT_ID`: The Service ID obtained from the Apple Developer Console.
 * - `APPLE_TEAM_ID`: The 10-character ID of your Apple Developer team.
 * - `APPLE_KEY_ID`: The 10-character ID of the "Sign in with Apple" key.
 * - `APPLE_PRIVATE_KEY`: The contents of that key's `.p8` file. Line breaks may
 *   be written as `\n`.
 * - `APPLE_CLIENT_SECRET`: Instead of the three above, a signed ES256 JWT.
 * - `APPLE_NATIVE_CLIENT_IDS`: The bundle identifiers of your own apps that
 *   sign in with the iPhone's sheet, separated by commas. The App ID needs the
 *   "Sign in with Apple" capability, and the Services ID must be grouped with
 *   it, or Apple gives the same person two accounts.
 */
export const $authApple = (
  realm: IssuerPrimitive & WithLinkFn,
  options: Partial<OidcOptions> = {},
) => {
  const { alepha } = $context();

  const env = alepha.parseEnv(
    z.object({
      APPLE_CLIENT_ID: z
        .text({
          // Public: it travels in the authorize URL the browser is sent to.
          secret: false,
          description:
            "The Service ID obtained from the Apple Developer Console.",
        })
        .optional(),
      APPLE_TEAM_ID: z
        .text({
          secret: false,
          description: "The 10-character ID of your Apple Developer team.",
        })
        .optional(),
      APPLE_KEY_ID: z
        .text({
          secret: false,
          description: 'The 10-character ID of the "Sign in with Apple" key.',
        })
        .optional(),
      APPLE_PRIVATE_KEY: z
        .text({
          size: "long",
          description:
            "The contents of the key's .p8 file. Line breaks may be written as \\n.",
        })
        .optional(),
      APPLE_CLIENT_SECRET: z
        .text({
          size: "long",
          description:
            "Instead of the team, key ID and private key: an ES256 JWT signed ahead of time, valid for 6 months at most.",
        })
        .optional(),
      APPLE_NATIVE_CLIENT_IDS: z
        .text({
          secret: false,
          size: "long",
          description:
            "The bundle identifiers of the apps that sign in with the iPhone's own sheet, separated by commas.",
        })
        .optional(),
    }),
  );

  const clientSecret = appleClientSecret(env);
  const disabled = !env.APPLE_CLIENT_ID || !clientSecret;

  const name = "apple";

  const userAccount: LinkAccountFn | undefined =
    options.account ?? (realm.link ? realm.link(name) : undefined);

  if (!userAccount) {
    throw new AlephaError(
      "Authentication requires a link function in the realm primitive.",
    );
  }

  const account: LinkAccountFn = async (opts) => {
    return userAccount(normalizeApplePayload(opts));
  };

  return $auth({
    issuer: realm,
    name,
    oidc: {
      issuer: "https://appleid.apple.com",
      clientId: env.APPLE_CLIENT_ID!,
      clientSecret,
      scope: "name email",
      responseMode: "form_post",
      revokeOnUnlink: true,
      nativeClientIds: clientIdList(env.APPLE_NATIVE_CLIENT_IDS),
      ...options,
      account,
    },
    disabled,
  });
};

/**
 * A secret signed for each request when the whole key is there, else the one
 * signed ahead of time.
 */
const appleClientSecret = (env: {
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  APPLE_CLIENT_SECRET?: string;
}): OidcOptions["clientSecret"] => {
  const {
    APPLE_CLIENT_ID: serviceId,
    APPLE_TEAM_ID: teamId,
    APPLE_KEY_ID: keyId,
    APPLE_PRIVATE_KEY: privateKey,
  } = env;

  if (serviceId && teamId && keyId && privateKey) {
    const privateKeyPem = privateKey.replaceAll("\\n", "\n");
    // For one of the native clients, Apple wants its own id as the subject.
    return (clientId) =>
      signAppleClientSecret({
        privateKeyPem,
        teamId,
        serviceId: clientId,
        keyId,
      });
  }

  return env.APPLE_CLIENT_SECRET;
};

/**
 * Normalize Apple-specific profile quirks before handing off to the
 * user-provided link function.
 *
 * Why: Apple's ID token non-conformities: `email_verified` and
 * `is_private_email` are delivered as the strings "true"/"false" rather than
 * booleans. Normalize so downstream code can rely on standard OIDC shapes.
 */
const normalizeApplePayload = (
  opts: LinkAccountOptions,
): LinkAccountOptions => {
  const user: OAuth2Profile = { ...opts.user };

  for (const key of ["email_verified", "is_private_email"] as const) {
    const raw = user[key] as unknown;
    if (typeof raw === "string") {
      user[key] = raw === "true";
    }
  }

  return { ...opts, user };
};
