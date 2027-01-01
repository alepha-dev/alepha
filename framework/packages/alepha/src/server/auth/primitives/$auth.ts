import type { PrimitiveSide } from "alepha";
import {
  $inject,
  AlephaError,
  type Async,
  createPrimitive,
  Primitive,
} from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { KIND } from "alepha/internal";
import {
  type AccessTokenResponse,
  type AuthenticationOptionsJson,
  type AuthenticationResponseJson,
  type IssuerPrimitive,
  SecurityError,
  SecurityProvider,
  type UserAccount,
} from "alepha/security";
import { UnauthorizedError } from "alepha/server";
import {
  allowInsecureRequests,
  Configuration,
  discovery,
  genericGrantRequest,
  refreshTokenGrant,
  tokenRevocation,
} from "openid-client";

import type { OAuth2Profile } from "../providers/ServerAuthProvider.ts";
import type { SecondFactorMethod } from "../schemas/secondFactorMethodSchema.ts";
import type { Tokens } from "../schemas/tokensSchema.ts";
import { BackchannelLogoutRegistry } from "../services/BackchannelLogoutRegistry.ts";
import { IdTokenRegistry } from "../services/IdTokenRegistry.ts";
import { OAuthTokenNormalizer } from "../services/OAuthTokenNormalizer.ts";

/**
 * Creates an authentication provider primitive for handling user login flows.
 *
 * Supports multiple authentication strategies: credentials (username/password), OAuth2,
 * and OIDC (OpenID Connect). Handles token management, user profile retrieval, and
 * integration with both external identity providers (Auth0, Keycloak) and internal realms.
 *
 * **Authentication Types**: Credentials, OAuth2 (Google, GitHub), OIDC, External providers
 *
 * @example
 * ```ts
 * class AuthProviders {
 *   // Internal credentials-based auth
 *   credentials = $auth({
 *     realm: this.userRealm,
 *     credentials: {
 *       account: async ({ username, password }) => {
 *         return await this.validateUser(username, password);
 *       }
 *     }
 *   });
 *
 *   // External OIDC provider: no user table, the provider's tokens are the
 *   // session. The callback is served at `/oauth/callback`.
 *   keycloak = $auth({
 *     oidc: {
 *       issuer: "https://auth.example.com/realms/acme",
 *       clientId: "my-app",
 *       clientSecret: "secret",
 *     }
 *   });
 *
 *   // Verifies the provider's tokens, from its discovery.
 *   keycloakIssuer = $issuer({ oidc: () => this.keycloak });
 * }
 * ```
 */
export const $auth = (options: AuthPrimitiveOptions): AuthPrimitive => {
  return createPrimitive(AuthPrimitive, options);
};

// ---------------------------------------------------------------------------------------------------------------------

export type AuthPrimitiveOptions = {
  /**
   * Name of the identity provider.
   * If not provided, it will be derived from the property key.
   */
  name?: string;

  /**
   * If true, auth provider will be skipped.
   */
  disabled?: boolean;
} & (AuthExternal | AuthInternal);

/**
 * When you let an external service handle authentication. (e.g. Keycloak, Auth0, etc.)
 */
export type AuthExternal = {
  /**
   * Only OIDC is supported for external authentication.
   */
  oidc: OidcOptions;

  /**
   * For anonymous access, this will expect a service account access token.
   *
   * ```ts
   * class App {
   *   anonymous = $serviceAccount(...);
   *   auth = $auth({
   *     // ... config ...
   *     fallback: () => this.anonymous,
   *   })
   * }
   * ```
   */
  fallback?: () => Async<AccessToken>;
};

/**
 * When using your own authentication system, e.g. using a database to store user accounts.
 * This is usually used with a custom login form.
 *
 * This relies on the `issuer`, which is used to create/verify the access token.
 */
export type AuthInternal = {
  issuer: IssuerPrimitive;
} & (
  | {
      /**
       * The common username/password authentication.
       *
       * - The username and password are posted to `/_auth/token`, which answers
       *   with the issuer's tokens.
       *
       * This is usually used with a custom login form on your website or mobile app.
       */
      credentials: CredentialsOptions;
    }
  | {
      /**
       * OAuth2 authentication. Delegates authentication to an OAuth2 provider. (e.g. Google, GitHub, etc.)
       *
       * - It uses the OAuth2 Authorization Code flow to obtain an access token and user information.
       *
       * This is usually used with a login button that redirects to the OAuth2 provider.
       */
      oauth: OAuth2Options;
    }
  | {
      /**
       * Passkey (WebAuthn) sign-in, through `/_auth/passkey/options` and
       * `/_auth/passkey/verify`. The issuer fills {@link WithPasskeyFn}.
       *
       * Registered by `$realm` under the name `passkey`, so a session minted
       * by a passkey names a provider that exists. It has no button of its
       * own in `authenticationMethods`: the login page reads the realm's
       * `signIn` setting.
       */
      passkey: true;
    }
  | {
      /**
       * Sign-in by email code, through `/_auth/code`, `/_auth/code/verify`
       * and `/_auth/code/resend`. The issuer fills {@link WithCodeSignInFn}.
       *
       * Registered by `$realm` under the name `code`, so a session minted by
       * a code names a provider that exists. It has no button of its own in
       * `authenticationMethods`: the login page reads the realm's `signIn`
       * setting.
       */
      code: true;
    }
  | {
      /**
       * Sign-in of a test account, through `/_auth/test-account`.
       *
       * Registered by `$realm({ features: { testAccounts: true } })` under the
       * name `test-account`, so the session names a provider that exists. It
       * has no button of its own in `authenticationMethods`: the login page
       * reads the realm's `testAccounts`.
       */
      testAccount: true;
    }
  | {
      /**
       * Like OAuth2, but uses OIDC (OpenID Connect) for authentication and user information retrieval.
       * OIDC is an identity layer on top of OAuth2, providing user authentication and profile information.
       *
       * - It uses the OAuth2 Authorization Code flow to obtain an access token and user information.
       * - PKCE (Proof Key for Code Exchange) is recommended for security.
       *
       * This is usually used with a login button that redirects to the OIDC provider.
       */
      oidc: OidcOptions;
    }
);

export type CredentialsOptions = {
  account: CredentialsFn;
};

export type CredentialsFn = (
  credentials: Credentials,
) => Async<UserAccount | undefined>;

export interface Credentials {
  username: string;
  password: string;
}

export interface OidcOptions {
  /**
   * URL of the OIDC issuer.
   */
  issuer: string;

  /**
   * Client ID for the OIDC client.
   */
  clientId: string;

  /**
   * Client secret for the OIDC client.
   * Optional if PKCE (Proof Key for Code Exchange) is used.
   *
   * A function is called on every request that authenticates the client, for
   * a provider whose secret is a short-lived signed token. It is given the
   * client id the request is made for: `clientId`, or one of
   * `nativeClientIds`.
   */
  clientSecret?: string | ((clientId: string) => Async<string>);

  /**
   * The client ids this provider knows your native apps by. With at least
   * one, `/_auth/id-token` signs in with an ID token the phone's own sheet
   * gave the app, issued to one of them or to `clientId`, into the account and
   * session the browser flow gives. Only for a provider with an `issuer`.
   *
   * Each token is taken once, against a nonce kept in a `$cache`: with the
   * memory cache that holds for one process, two instances need `REDIS_URL`.
   */
  nativeClientIds?: string[];

  /**
   * Redirect URI for the OIDC client.
   * This is where the user will be redirected after authentication.
   */
  redirectUri?: string;

  /**
   * For external auth providers only.
   * Take the ID token instead of the access token for validation.
   */
  useIdToken?: boolean;

  /**
   * The provider's logout URL, used in place of the end-session endpoint its
   * discovery advertises. `post_logout_redirect_uri` and `id_token_hint` are
   * added to its query, beside any parameter it already has.
   */
  logoutUri?: string;

  /**
   * Optional scope for the OIDC client.
   * @default "openid profile email".
   */
  scope?: string;

  account?: LinkAccountFn;

  /**
   * OAuth2 response mode.
   * Apple requires "form_post" which sends the authorization code via POST body
   * instead of URL query parameters.
   */
  responseMode?: "query" | "fragment" | "form_post";

  /**
   * Hand the provider's refresh token to the `account` function, as
   * `revocationToken`, so that the account's link can be revoked at the
   * provider when it ends. `$realm` keeps it encrypted, and revokes it when
   * the identity is removed or the account deleted.
   */
  revokeOnUnlink?: boolean;

  /**
   * Accept OpenID Connect Back-Channel Logout 1.0 from this provider: it
   * posts a signed logout token to
   * `/oauth/backchannel-logout?provider=<name>` when a session ends there
   * (an administrator ended it, or the user signed out of another app of
   * the realm), and the session cookie it names is signed out on its next
   * request.
   *
   * Only for a provider with no `issuer`, whose cookie holds the provider's
   * own tokens. Turning it on declares a `$cache` (the denylist): with the
   * memory cache a logout reaches one process, two instances need
   * `REDIS_URL`. Off, the route answers 404 and nothing runs per request.
   */
  backchannelLogout?: boolean;

  /**
   * Additional parameters to include in the authorization URL.
   * Useful for provider-specific parameters.
   */
  authorizationParameters?: Record<string, string>;
}

export interface LinkAccountOptions {
  access_token: string;
  user: OAuth2Profile;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  /**
   * What revokes this link at the provider, for one that sets
   * `revokeOnUnlink`.
   */
  revocationToken?: string;
}

export type LinkAccountFn = (tokens: LinkAccountOptions) => Async<UserAccount>;

export interface OAuth2Options {
  /**
   * Client id issued by the OAuth2 provider.
   */
  clientId: string;

  /**
   * Client secret for the OAuth2 client, or a function called on every
   * request that authenticates it.
   */
  clientSecret: string | ((clientId: string) => Async<string>);

  /**
   * URL of the OAuth2 authorization endpoint.
   */
  authorization: string;

  /**
   * URL of the OAuth2 token endpoint.
   */
  token: string;

  /**
   * The provider's issuer identifier, as it sends it in the callback's `iss`
   * parameter (RFC 9207). A callback carrying an `iss` that differs from it is
   * refused, so a provider that sends one must name it here: GitHub sends
   * `https://github.com/login/oauth` (#Q3761).
   *
   * Defaults to the authorization URL, which matches no `iss` and is only
   * safe for a provider that sends none.
   */
  issuer?: string;

  /**
   * Function to retrieve user profile information from the OAuth2 tokens.
   */
  userinfo: (tokens: Tokens) => Async<OAuth2Profile>;

  account?: LinkAccountFn;

  /**
   * Redirect URI registered with the provider; defaults to the framework's
   * callback route.
   */
  redirectUri?: string;

  /**
   * Scopes requested from the provider, space-separated.
   */
  scope?: string;
}

// ---------------------------------------------------------------------------------------------------------------------

export class AuthPrimitive extends Primitive<AuthPrimitiveOptions> {
  /**
   * `boot` for the pure controller rule: read by ServerAuthProvider at boot.
   */
  public static override readonly side: PrimitiveSide = "boot";

  protected readonly tokenNormalizer = $inject(OAuthTokenNormalizer);
  protected readonly securityProvider = $inject(SecurityProvider);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);

  protected oauthConfig?: OAuthClientConfiguration;
  protected oauthInitializer?: () => Promise<OAuthClientConfiguration>;

  public get oauth(): OAuthClientConfiguration | undefined {
    return this.oauthConfig;
  }

  /**
   * Get the OAuth2/OIDC configuration, initializing lazily if needed (serverless mode).
   */
  public async getOAuth(): Promise<OAuthClientConfiguration | undefined> {
    if (this.oauthConfig) {
      return this.oauthConfig;
    }

    if (this.oauthInitializer) {
      this.oauthConfig = await this.oauthInitializer();
      this.oauthInitializer = undefined;
      return this.oauthConfig;
    }

    return undefined;
  }

  public get name() {
    return this.options.name ?? this.config.propertyKey;
  }

  /**
   * Whether this provider accepts back-channel logout: opted in, and with
   * no `issuer`, so its cookie holds the provider's own session.
   */
  public get backchannelLogout(): boolean {
    return (
      "oidc" in this.options &&
      !("issuer" in this.options) &&
      this.options.oidc.backchannelLogout === true
    );
  }

  /**
   * The native apps whose ID tokens this provider takes: `nativeClientIds`,
   * for a provider that opens this app's own sessions.
   */
  public get nativeClientIds(): string[] {
    return "oidc" in this.options && "issuer" in this.options
      ? (this.options.oidc.nativeClientIds ?? [])
      : [];
  }

  protected onInit() {
    // The denylist and its `$cache` exist only for an app that opts in.
    if (this.backchannelLogout) {
      this.alepha.inject(BackchannelLogoutRegistry);
    }
    if (!this.options.disabled && this.nativeClientIds.length > 0) {
      this.alepha.inject(IdTokenRegistry);
    }
  }

  public get issuer(): IssuerPrimitive | undefined {
    if ("issuer" in this.options) {
      return this.options.issuer;
    }
    return undefined;
  }

  /**
   * The client id this app is registered under at the provider. What a
   * federated `$issuer({ oidc: () => this.provider })` expects in a token's
   * `aud`, or else its `azp`.
   */
  public get clientId(): string {
    if ("oidc" in this.options) {
      return this.options.oidc.clientId;
    }
    if ("oauth" in this.options) {
      return this.options.oauth.clientId;
    }
    throw new AlephaError(
      `Auth provider '${this.name}' is not an OAuth2 or OIDC client`,
    );
  }

  public get scope(): string | undefined {
    if ("oauth" in this.options) {
      return this.options.oauth.scope;
    }
    if ("oidc" in this.options) {
      return this.options.oidc.scope || "openid profile email";
    }
    throw new AlephaError(
      "No OAuth2 or OIDC configuration available for the auth provider",
    );
  }

  public get redirect_uri() {
    if ("oauth" in this.options) {
      return this.options.oauth.redirectUri;
    }
    if ("oidc" in this.options) {
      return this.options.oidc.redirectUri;
    }
    throw new AlephaError(
      "No OAuth2 or OIDC configuration available for the auth provider",
    );
  }

  /**
   * Refreshes the access token using the refresh token.
   * Can be used on oauth2, oidc or credentials auth providers.
   *
   * A refresh token that is expired, revoked or unknown is an
   * `UnauthorizedError` (401): the client signs in again. Every other
   * failure (the database, the upstream provider) propagates as it is, so an
   * outage is not mistaken for a dead session.
   */
  public async refresh(
    refreshToken: string,
    accessToken?: string,
  ): Promise<AccessTokenResponse> {
    if ("issuer" in this.options) {
      const result = await this.options.issuer.refreshToken(
        refreshToken,
        accessToken,
      );
      return result.tokens;
    }

    const oauth = await this.getOAuth();
    if (oauth) {
      try {
        return {
          ...this.tokenNormalizer.normalize(
            await refreshTokenGrant(oauth as Configuration, refreshToken),
          ),
          issued_at: this.dateTimeProvider.now().unix(),
        };
      } catch (error) {
        // RFC 6749 §5.2: `invalid_grant` is the provider's answer for a
        // refresh token that is expired, revoked or was never issued.
        if ((error as { error?: unknown })?.error === "invalid_grant") {
          throw new UnauthorizedError(
            "The refresh token is expired or revoked",
            { cause: error },
          );
        }
        throw error;
      }
    }

    throw new AlephaError(
      "No issuer or OAuth2 configuration available for refreshing the access token",
    );
  }

  /**
   * Extracts user information from the access token.
   * This is used to create a user account from the access token.
   *
   * `externalProfile` carries extra profile fields that cannot be derived from the
   * ID token or userinfo endpoint, e.g. Apple's `user` form field that is only
   * delivered once, on first authorization. ID token / userinfo fields take
   * precedence; externalProfile only fills gaps.
   *
   * `account` replaces the provider's own `account` function: linking an
   * identity to a known account reads the same profile and signs nobody in.
   */
  public async user(
    tokens: Tokens,
    externalProfile?: Record<string, unknown>,
    account?: LinkAccountFn,
  ): Promise<UserAccount> {
    try {
      if ("oauth" in this.options) {
        const profile = {
          ...externalProfile,
          ...(await this.options.oauth.userinfo(tokens)),
        } as OAuth2Profile;

        const link = account ?? this.options.oauth.account;
        if (link) {
          return link({
            ...tokens,
            user: profile,
          });
        }

        return this.securityProvider.createUserFromPayload(profile);
      }

      if ("oidc" in this.options) {
        const payload = {
          ...externalProfile,
          ...this.getUserFromIdToken(tokens.id_token || ""),
        } as OAuth2Profile;

        const link = account ?? this.options.oidc.account;
        if (link) {
          return link({
            ...tokens,
            user: payload,
            revocationToken: this.options.oidc.revokeOnUnlink
              ? tokens.refresh_token
              : undefined,
          });
        }

        return this.securityProvider.createUserFromPayload(payload);
      }
    } catch (error) {
      throw new SecurityError(
        "Failed to extract user from identity provider tokens",
        {
          cause: error,
        },
      );
    }

    throw new AlephaError(
      "This authentication does not support user extraction from tokens",
    );
  }

  /**
   * Revoke a refresh token at the provider (RFC 7009). `false` when the
   * provider advertises no revocation endpoint. Throws when it refuses or
   * does not answer.
   */
  public async revoke(refreshToken: string): Promise<boolean> {
    // One from `exchangeNativeCode` names the client it was issued to, the
    // only one that may revoke it.
    const native = this.nativeClientIds.find((it) =>
      refreshToken.startsWith(`native:${it}:`),
    );
    const oauth = native
      ? await this.discoverOidc(native)
      : await this.getOAuth();
    if (!oauth?.serverMetadata().revocation_endpoint) {
      return false;
    }
    await tokenRevocation(
      oauth as Configuration,
      native ? refreshToken.slice(`native:${native}:`.length) : refreshToken,
      { token_type_hint: "refresh_token" },
    );
    return true;
  }

  /**
   * Trade the authorization code a native sheet gave beside its ID token for
   * what {@link revoke} takes. `undefined` when this provider keeps nothing to
   * revoke, or has no secret of its own for that client.
   */
  public async exchangeNativeCode(
    clientId: string,
    code: string,
  ): Promise<string | undefined> {
    if (
      !("oidc" in this.options) ||
      !this.options.oidc.revokeOnUnlink ||
      typeof this.options.oidc.clientSecret !== "function" ||
      !this.nativeClientIds.includes(clientId)
    ) {
      return undefined;
    }
    // No redirect URI: no redirect brought this code.
    const tokens = await genericGrantRequest(
      (await this.discoverOidc(clientId)) as Configuration,
      "authorization_code",
      { code },
    );
    return tokens.refresh_token
      ? `native:${clientId}:${tokens.refresh_token}`
      : undefined;
  }

  // Security note: No JWT signature verification here is intentional and safe.
  // The id_token is received via authorizationCodeGrant() which fetches it over a
  // back-channel TLS connection directly from the IdP's token endpoint. TLS authenticates
  // the channel. openid-client/oauth4webapi validates claims (issuer, audience, nonce,
  // expiry) during the grant. Per OIDC spec, cryptographic signature verification is
  // not required for back-channel token responses, only for implicit/hybrid flows.
  // See: openid-client index.d.ts enableNonRepudiationChecks() docs.
  protected getUserFromIdToken(idToken: string): OAuth2Profile {
    try {
      return JSON.parse(
        Buffer.from(idToken.split(".")[1], "base64").toString("utf8"),
      ) as OAuth2Profile;
    } catch (error) {
      throw new AlephaError("Failed to parse ID Token payload", {
        cause: error,
      });
    }
  }

  /**
   * The client metadata and authentication for this secret. One given as a
   * function is sent as `client_secret_post`, made for that very request.
   */
  protected clientCredentials(
    secret: string | ((clientId: string) => Async<string>) | undefined,
  ): [
    metadata: { client_secret?: string },
    authentication: ClientSecretAuth | undefined,
  ] {
    if (typeof secret !== "function") {
      return [{ client_secret: secret }, undefined];
    }
    return [
      {},
      async (_server, client, body) => {
        body.set("client_id", client.client_id);
        body.set("client_secret", await secret(client.client_id));
      },
    ];
  }

  /**
   * The provider's configuration for one of this app's client ids.
   */
  protected async discoverOidc(
    clientId: string,
  ): Promise<OAuthClientConfiguration> {
    if (!("oidc" in this.options)) {
      throw new AlephaError(`Auth provider '${this.name}' is not OIDC`);
    }
    const { oidc } = this.options;
    const execute: Array<(config: Configuration) => void> = [];
    // Only relax TLS for local/dev issuers. Applying it unconditionally
    // disabled HTTPS enforcement on the OIDC discovery + token exchange
    // for every deployment, including production.
    const issuerUrl = new URL(oidc.issuer);
    const isLocalIssuer =
      issuerUrl.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(
        issuerUrl.hostname,
      );
    if (isLocalIssuer || !this.alepha.isProduction()) {
      execute.push(allowInsecureRequests);
    }

    return discovery(
      new URL(oidc.issuer),
      clientId,
      ...this.clientCredentials(oidc.clientSecret),
      { execute },
    );
  }

  public async prepare() {
    if ("oidc" in this.options) {
      const { clientId } = this.options.oidc;

      // OIDC discovery is always lazy (resolved on first auth-flow use by
      // `getOAuth()`). It must never be a hard boot dependency:
      // a relying party has to boot even when its IdP is briefly unreachable
      // (cross-service start order, deploys), and deferring also avoids the
      // serverless cold-start fetch.
      this.oauthInitializer = () => this.discoverOidc(clientId);
    }

    if ("oauth" in this.options) {
      const { oauth } = this.options;

      this.oauthConfig = new Configuration(
        {
          authorization_endpoint: oauth.authorization,
          token_endpoint: oauth.token,
          // A pseudo-issuer unless the provider names its own: see `issuer`.
          issuer: oauth.issuer ?? oauth.authorization,
          // we don't need all of these endpoints
          jwks_uri: undefined,
          end_session_endpoint: undefined,
        },
        oauth.clientId,
        ...this.clientCredentials(oauth.clientSecret),
      );
      // Plain http only for a local token endpoint, or outside production:
      // the same rule as the `oidc` branch's discovery.
      const tokenUrl = new URL(oauth.token);
      const isLocalToken =
        tokenUrl.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(
          tokenUrl.hostname,
        );
      if (isLocalToken || !this.alepha.isProduction()) {
        allowInsecureRequests(this.oauthConfig as Configuration);
      }
    }
  }
}

$auth[KIND] = AuthPrimitive;

// ---------------------------------------------------------------------------------------------------------------------

export type AccessToken = string | { token: () => Async<string> };

export interface WithLinkFn {
  link?: (name: string) => (opts: LinkAccountOptions) => Async<UserAccount>;

  /**
   * Add the provider's identity to this account, whatever its email says.
   * Refused when it already belongs to another account.
   */
  linkTo?: (
    name: string,
    userId: string,
  ) => (opts: LinkAccountOptions) => Async<UserAccount>;
}

export interface WithLoginFn {
  login?: (
    provider: string,
  ) => (creds: Credentials) => Async<UserAccount | undefined>;
}

/**
 * What a passkey ceremony is run for.
 */
export interface PasskeySignInContext {
  /**
   * The request URL: the relying party defaults to its host.
   */
  url: URL;
  /**
   * Bind the ceremony to one user: their credentials only, as when a
   * passkey clears a pending second factor.
   */
  userId?: string;
  /**
   * Refuse an assertion without the user-verified flag.
   */
  requireUserVerification?: boolean;
  /**
   * The ceremony clears a pending second factor rather than signing in:
   * the second-factor budget applies, not the login one.
   */
  secondFactor?: boolean;
}

/**
 * The seam through which an issuer signs users in with a passkey, filled by
 * `$realm` like {@link WithLoginFn}: `alepha/server/auth` holds the routes,
 * the challenge cookie and the session, and never imports the users module.
 *
 * Every refusal of {@link verifyPasskey} throws; the route answers all of
 * them with one `InvalidPasskeyError`.
 */
export interface WithPasskeyFn {
  /**
   * Assertion options for a sign-in, with a fresh challenge. With no
   * `userId`, `allowCredentials` is empty and the answer depends on no
   * account.
   */
  passkeyOptions?: (
    context: PasskeySignInContext,
  ) => Async<AuthenticationOptionsJson>;

  /**
   * Verify an assertion against the challenge the options carried, and
   * return the account it signs in, and whether the user was verified.
   */
  verifyPasskey?: (
    credential: AuthenticationResponseJson,
    context: PasskeySignInContext & { challenge: string },
  ) => Async<{ user: UserAccount; userVerified: boolean }>;

  /**
   * Whether this user holds a passkey that may clear a pending second
   * factor here. Asked only after the password checked out.
   */
  hasPasskey?: (user: UserAccount, context: { url: URL }) => Async<boolean>;
}

/**
 * What a sign-in by email code is run for.
 */
export interface CodeSignInContext {
  /**
   * The request URL.
   */
  url: URL;
  /**
   * The captcha token the send step carried, checked when the realm
   * requires a captcha.
   */
  captchaToken?: string;
  /**
   * A resend within a started attempt (the `codeSignIn` cookie is there):
   * no captcha is asked.
   */
  resend?: boolean;
  /**
   * The client that asked: an opaque id the attempt cookie carries, from the
   * network address of its first send, kept across the resends and the
   * sends of one browser for one address. The
   * cooldown, the daily cap and the wrong-guess budget of a code are
   * counted per address and client, so a stranger's sends and guesses never
   * spend the owner's own.
   */
  client?: string;
}

/**
 * The answer of a send step, the same whether or not the address has an
 * account.
 */
export interface CodeSignInStart {
  /**
   * The address the code went to, masked.
   */
  sentTo: string;
  /**
   * Seconds the code stays valid.
   */
  codeExpiration: number;
  /**
   * Seconds before another code may be sent.
   */
  cooldown: number;
}

/**
 * A sign-in method the person may switch to from the second step of the
 * email-first page.
 */
export type SignInStartMethod = "password" | "code" | "passkey";

/**
 * The answer of the first step of the email-first page (`/_auth/start`):
 * what comes next for this identifier, chosen from the realm and the
 * account.
 *
 * - `password`: the account has one and the realm takes it;
 * - `code`: anything else, and the code was sent by the same call (the
 *   {@link CodeSignInStart} fields are filled);
 * - `unknown`: a username or phone number naming no account. An unknown
 *   email is a `code`, since the code may create the account.
 */
export interface SignInStart extends Partial<CodeSignInStart> {
  next: "password" | "code" | "unknown";
  /**
   * The methods the person may switch to from the second step, `next`
   * itself left out.
   */
  others: SignInStartMethod[];
  /**
   * The address the code went to, unmasked, when `next` is `code`: the
   * account's own email when the identifier was a username or a phone
   * number. Held in the attempt cookie, never answered.
   */
  email?: string;
}

/**
 * The seam through which an issuer signs users in by a code sent to their
 * email, filled by `$realm` like {@link WithPasskeyFn}: `alepha/server/auth`
 * holds the routes, the attempt cookie and the session, and never imports
 * the users module.
 */
export interface WithCodeSignInFn {
  /**
   * Send a code to this address, or the mail saying there is no account
   * here, and answer the same either way. Throws `NotFoundError` when the
   * realm does not sign in by code.
   */
  startCodeSignIn?: (
    email: string,
    context: CodeSignInContext,
  ) => Async<CodeSignInStart>;

  /**
   * The first step of the email-first page: look the identifier up (an
   * email, or a username or phone number when the realm's login takes
   * them), answer what comes next, and send the code when the code comes
   * next. Throws `NotFoundError` when the realm signs in by neither code
   * nor password.
   */
  startSignIn?: (
    identifier: string,
    context: CodeSignInContext,
  ) => Async<SignInStart>;

  /**
   * Check the code sent to this address and return the account it signs in,
   * created when this is the address's first code. Every refusal throws
   * `InvalidCredentialsError`.
   */
  verifyCodeSignIn?: (
    email: string,
    code: string,
    context: { url: URL; client?: string },
  ) => Async<UserAccount | CodeSignUpPending>;

  /**
   * Create the account a {@link CodeSignUpPending} answer held back, with
   * the fields the person gave (none when every field was optional and the
   * step was skipped), and return it. The address was proven by the code.
   * A field the realm refuses throws a 400 (a 409 for a taken username);
   * anything else `InvalidCredentialsError`.
   */
  completeCodeSignUp?: (
    email: string,
    profile: CodeSignUpProfile,
    context: { url: URL },
  ) => Async<UserAccount>;
}

/**
 * The answer of a code that proved an address with no account, on a realm
 * that asks for more before creating one.
 */
export interface CodeSignUpPending {
  pending: true;
  /**
   * The fields to ask: `username` when the realm requires one, the names
   * when it requires or offers them.
   */
  fields: {
    username?: "required";
    firstNameLastName?: "required" | "optional";
  };
}

/**
 * What the profile step of a code sign-up sends.
 */
export interface CodeSignUpProfile {
  username?: string;
  firstName?: string;
  lastName?: string;
}

/**
 * The seam through which an issuer declares that a password is not enough.
 *
 * Filled in by `$realm`, exactly like {@link WithLoginFn} and
 * {@link WithLinkFn}. It exists so the login route can ask "does this user
 * owe a second factor" without `alepha/server/auth` importing
 * `alepha/api/users`, which would couple the two modules and break the
 * `alepha` barrel.
 *
 * An issuer that fills none of these has no second factor: the login route
 * mints the session as soon as the password checks out.
 */
export interface WithSecondFactorFn {
  /**
   * Which factors this user must clear. An empty list means the primary
   * credential was enough.
   */
  secondFactor?: (user: UserAccount) => Async<SecondFactorMethod[]>;

  /**
   * Begin a factor: a no-op for TOTP, and what sends the message for any
   * out-of-band method. The returned `sentTo` is a masked destination for
   * the UI to display, never the full address.
   */
  startSecondFactor?: (
    user: UserAccount,
    method: SecondFactorMethod,
  ) => Async<{ sentTo?: string }>;

  /**
   * Check a submitted code. Returns a plain boolean because every failure
   * has to look identical from the outside.
   */
  verifySecondFactor?: (
    user: UserAccount,
    method: SecondFactorMethod,
    code: string,
  ) => Async<boolean>;

  /**
   * Whether a password sign-in from a device this user has not confirmed
   * must clear an email code first (device trust), asked once the password
   * passed and no second factor is owed. Answers how long, in days, the
   * device stays trusted once confirmed, or `undefined` when nothing is
   * asked (the realm does not ask, or the account has no email).
   */
  deviceTrust?: (user: UserAccount) => Async<number | undefined>;
}

/**
 * The OAuth2/OIDC client configuration of an auth provider, as the public API
 * sees it.
 *
 * It is an `openid-client` `Configuration` at runtime. `openid-client` ships
 * inside `alepha`, so a published declaration cannot name it: the members are
 * typed by this instead, and the framework casts it back where it calls
 * openid-client.
 */
export interface OAuthClientConfiguration {
  serverMetadata(): {
    issuer: string;
    jwks_uri?: string;
    end_session_endpoint?: string;
    revocation_endpoint?: string;
    supportsPKCE(method?: string): boolean;
  };
}

/**
 * How a client secret made for each request is sent: an `openid-client`
 * `ClientAuth` at runtime, typed here for the same reason as
 * `OAuthClientConfiguration`.
 */
export type ClientSecretAuth = (
  server: unknown,
  client: { client_id: string },
  body: URLSearchParams,
) => Promise<void>;
