import { $hook, $inject, Alepha, z } from "alepha";
import type { Duration } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  authenticationOptionsJsonSchema,
  authenticationResponseJsonSchema,
  type IssuerPrimitive,
  type UserAccount,
} from "alepha/security";
import {
  $route,
  RequestOriginPolicy,
  type ServerRawRequest,
  ServerSiteGateProvider,
} from "alepha/server";
import {
  $cookie,
  type Cookies,
  ServerCookiesProvider,
} from "alepha/server/cookies";

import { serverAuthOptions } from "../atoms/serverAuthOptions.ts";
import { alephaServerAuthRoutes } from "../constants/routes.ts";
import {
  $auth,
  type AccessToken,
  type AuthPrimitive,
} from "../primitives/$auth.ts";
import type { AuthenticationProvider } from "../schemas/authenticationProviderSchema.ts";
import { codeSignInResponseSchema } from "../schemas/codeSignInResponseSchema.ts";
import { idTokenNonceResponseSchema } from "../schemas/idTokenNonceResponseSchema.ts";
import { mfaResendResponseSchema } from "../schemas/mfaResendResponseSchema.ts";
import type { SecondFactorMethod } from "../schemas/secondFactorMethodSchema.ts";
import { sessionReferenceSchema } from "../schemas/sessionReferenceSchema.ts";
import { signInStartResponseSchema } from "../schemas/signInStartResponseSchema.ts";
import { tokenResponseSchema } from "../schemas/tokenResponseSchema.ts";
import { type Tokens, tokensSchema } from "../schemas/tokensSchema.ts";
import { userinfoResponseSchema } from "../schemas/userinfoResponseSchema.ts";
import {
  type ServerAuthEmailCodeHost,
  ServerAuthEmailCodeService,
} from "../services/ServerAuthEmailCodeService.ts";
import {
  type ServerAuthIdTokenHost,
  ServerAuthIdTokenService,
} from "../services/ServerAuthIdTokenService.ts";
import {
  type ServerAuthMfaHost,
  ServerAuthMfaService,
} from "../services/ServerAuthMfaService.ts";
import {
  type ServerAuthOAuthHost,
  ServerAuthOAuthService,
} from "../services/ServerAuthOAuthService.ts";
import {
  type ServerAuthPasskeyHost,
  ServerAuthPasskeyService,
} from "../services/ServerAuthPasskeyService.ts";
import {
  type ServerAuthTokenHost,
  ServerAuthTokenService,
} from "../services/ServerAuthTokenService.ts";
import { SessionStore } from "../services/SessionStore.ts";

export class ServerAuthProvider {
  public static readonly id: string = "alepha.server.ServerAuthProvider";

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly serverCookiesProvider = $inject(ServerCookiesProvider);
  protected readonly siteGate = $inject(ServerSiteGateProvider);
  protected readonly originPolicy = $inject(RequestOriginPolicy);
  protected readonly oauthService = $inject(ServerAuthOAuthService);
  protected readonly tokenService = $inject(ServerAuthTokenService);
  protected readonly mfaService = $inject(ServerAuthMfaService);
  protected readonly passkeyService = $inject(ServerAuthPasskeyService);
  protected readonly emailCodeService = $inject(ServerAuthEmailCodeService);
  protected readonly idTokenService = $inject(ServerAuthIdTokenService);

  public get identities(): Array<AuthPrimitive> {
    return this.alepha
      .primitives($auth)
      .filter((auth) => !auth.options.disabled);
  }

  protected readonly authorizationCode = $cookie({
    name: "authorizationCode",
    ttl: [15, "minutes"],
    httpOnly: true,
    browserPrefix: "__Host-Http-",
    encrypt: true,
    schema: z.object({
      provider: z.text(),
      realm: z.text().optional(),
      codeVerifier: z.text({ size: "long" }).optional(),
      redirectUri: z.text({ size: "long" }).optional(),
      loginUri: z.text({ size: "long" }).optional(),
      state: z.text().optional(),
      nonce: z.text().optional(),
      linkUserId: z.text().optional(),
    }),
  });

  public readonly tokens = $cookie({
    name: "tokens",
    ttl: [30, "days"],
    httpOnly: true,
    browserPrefix: "__Host-Http-",
    compress: true,
    encrypt: true,
    schema: tokensSchema,
  });

  /**
   * The same cookie as {@link ServerAuthProvider.tokens}, as it reads with the
   * session store on: a reference to the store's entry, not the tokens.
   */
  protected readonly sessionReference = $cookie({
    name: "tokens",
    ttl: [30, "days"],
    httpOnly: true,
    encrypt: true,
    browserPrefix: "__Host-Http-",
    schema: sessionReferenceSchema,
  });

  protected readonly tokenHost: ServerAuthTokenHost = {
    getIdentities: () => this.identities,
    getSessionStore: () => this.sessionStore,
    tokensCookie: this.tokens,
    sessionReferenceCookie: this.sessionReference,
    provider: (opts) => this.provider(opts),
    findProvider: (opts) => this.findProvider(opts),
    cookiesToTokens: (cookies) => this.cookiesToTokens(cookies),
    extractAccessToken: (tokens) => this.extractAccessToken(tokens),
    refreshTokens: (tokens) => this.refreshTokens(tokens),
    tokenCookieTtl: (tokens) => this.tokenCookieTtl(tokens),
    setTokens: (tokens, cookies, options) =>
      this.setTokens(tokens, cookies, options),
    deleteTokens: (cookies) => this.deleteTokens(cookies),
  };

  protected readonly oauthHost: ServerAuthOAuthHost = {
    authorizationCodeCookie: this.authorizationCode,
    provider: (opts) => this.provider(opts),
    findProvider: (opts) => this.findProvider(opts),
    cookiesToTokens: (cookies) => this.cookiesToTokens(cookies),
    setTokens: (tokens, cookies, options) =>
      this.setTokens(tokens, cookies, options),
    deleteTokens: (cookies) => this.deleteTokens(cookies),
    establishSession: (user, issuer, providerName, cookies, realm) =>
      this.establishSession(user, issuer, providerName, cookies, realm),
    validateRedirectUri: (uri) => this.validateRedirectUri(uri),
    toWebRequest: (url, raw) => this.toWebRequest(url, raw),
  };

  protected readonly mfaHost: ServerAuthMfaHost = {
    provider: (opts) => this.provider(opts),
    setTokens: (tokens, cookies, options) =>
      this.setTokens(tokens, cookies, options),
  };

  protected readonly passkeyHost: ServerAuthPasskeyHost = {
    findProvider: (opts) => this.findProvider(opts),
    provider: (opts) => this.provider(opts),
    setTokens: (tokens, cookies, options) =>
      this.setTokens(tokens, cookies, options),
  };

  protected readonly emailCodeHost: ServerAuthEmailCodeHost = {
    findProvider: (opts) => this.findProvider(opts),
    setTokens: (tokens, cookies, options) =>
      this.setTokens(tokens, cookies, options),
  };

  protected readonly idTokenHost: ServerAuthIdTokenHost = {
    getIdentities: () => this.identities,
    findProvider: (opts) => this.findProvider(opts),
  };

  // --- Lifecycle hooks -------------------------------------------------------------------------------------------

  protected readonly configure = $hook({
    on: "configure",
    handler: async () => {
      // Registered only when on, before the container locks: its `$cache`
      // must not exist for an app that keeps the stateless default.
      if (this.alepha.store.get(serverAuthOptions)?.sessionStore) {
        this.alepha.inject(SessionStore);
      }

      for (const identity of this.identities) {
        await identity.prepare();
      }
    },
  });

  /**
   * The server-side session store, when `serverAuthOptions.sessionStore` is on.
   */
  protected get sessionStore(): SessionStore | undefined {
    return this.alepha.store.get(serverAuthOptions)?.sessionStore
      ? this.alepha.inject(SessionStore)
      : undefined;
  }

  /**
   * End a session kept in the session store, by the id its cookie names: it
   * signs out on its next request. A no-op with the store off, where a
   * session lives only in its cookie.
   */
  public async endSession(id: string): Promise<void> {
    await this.sessionStore?.delete(id);
  }

  /**
   * Fill request headers with access token from cookies or fallback to provider's fallback function.
   */
  protected readonly onRequest = $hook({
    on: "server:request:before",
    // After the site gate, which takes its own Basic credential out of
    // `Authorization`: left there, it would hide the session cookie.
    after: [this.serverCookiesProvider, this.siteGate],
    handler: async ({ request }) => {
      const cookies = request.cookies;

      if (
        cookies &&
        !request.headers.authorization &&
        this.originPolicy.allowsCookieCredentials(request)
      ) {
        const tokens = await this.cookiesToTokens(cookies);
        if (tokens) {
          request.headers.authorization = `Bearer ${this.extractAccessToken(tokens)}`;
          this.log.trace("Access token set in request headers", {
            provider: tokens.provider,
          });
        }
      }

      if (!request.headers.authorization) {
        for (const provider of this.identities) {
          if ("fallback" in provider.options && provider.options.fallback) {
            const token = await this.resolveAccessToken(
              await provider.options.fallback(),
            );
            if (token) {
              request.headers.authorization = `Bearer ${token}`;
              break;
            }
          }
        }
      }
    },
  });

  // --- Token / userinfo routes -----------------------------------------------------------------------------------

  public readonly userinfo = $route({
    path: alephaServerAuthRoutes.userinfo,
    use: [],
    schema: {
      response: userinfoResponseSchema,
    },
    handler: ({ user, headers, cookies }) =>
      this.tokenService.userinfo(this.tokenHost, { user, headers, cookies }),
  });

  public readonly refresh = $route({
    path: alephaServerAuthRoutes.refresh,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Auth refresh endpoint authenticates via refresh token in handler",
      },
    },
    schema: {
      query: z.object({
        provider: z.text(),
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        refresh_token: z.text({ size: "rich" }),
        access_token: z
          .text({
            size: "rich",
            description:
              "Required if provider has stateless refresh token on credentials mode",
          })
          .optional(),
      }),
      response: tokensSchema,
    },
    handler: ({ query, body, cookies }) =>
      this.tokenService.refresh(this.tokenHost, { query, body, cookies }),
  });

  public readonly token = $route({
    path: alephaServerAuthRoutes.token,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Auth login endpoint verifies credentials before issuing a session",
      },
    },
    schema: {
      query: z.object({
        provider: z.text(),
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        username: z.text(),
        password: z.text({ trim: false }),
      }),
      response: tokenResponseSchema,
    },
    handler: ({ query, body, cookies, url }) =>
      this.tokenService.passwordToken(this.tokenHost, {
        query,
        body,
        cookies,
        url,
      }),
  });

  // --- MFA routes ------------------------------------------------------------------------------------------------

  public readonly mfa = $route({
    path: alephaServerAuthRoutes.mfa,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "MFA completion authenticates via signed challenge token and code",
      },
    },
    schema: {
      body: z.object({
        challenge: z.text({ size: "rich" }),
        code: z.text(),
      }),
      response: tokenResponseSchema,
    },
    handler: ({ body, cookies }) =>
      this.mfaService.verifyMfa(this.mfaHost, body, cookies),
  });

  public readonly mfaResend = $route({
    path: alephaServerAuthRoutes.mfaResend,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason: "MFA resend authenticates via signed challenge token",
      },
    },
    schema: {
      body: z.object({
        challenge: z.text({ size: "rich" }),
      }),
      response: mfaResendResponseSchema,
    },
    handler: ({ body }) => this.mfaService.resendMfa(this.mfaHost, body),
  });

  // --- Passkey routes --------------------------------------------------------------------------------------------

  public readonly passkeyOptions = $route({
    path: alephaServerAuthRoutes.passkeyOptions,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason: "WebAuthn authentication challenge initiates before sign-in",
      },
    },
    schema: {
      query: z.object({
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        challenge: z
          .text({
            size: "rich",
            description:
              "The challenge of a pending second factor (the `data.challenge` of an `MfaRequiredError`): the options then list that user's passkeys and require user verification.",
          })
          .optional(),
      }),
      response: authenticationOptionsJsonSchema,
    },
    handler: ({ query, body, url, cookies }) =>
      this.passkeyService.passkeyOptions(this.passkeyHost, {
        query,
        body,
        url,
        cookies,
      }),
  });

  public readonly passkeyVerify = $route({
    path: alephaServerAuthRoutes.passkeyVerify,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "WebAuthn assertion endpoint authenticates via passkey signature",
      },
    },
    schema: {
      query: z.object({
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        credential: authenticationResponseJsonSchema,
        challenge: z
          .text({
            size: "rich",
            description:
              "The pending second factor's challenge, when the options were asked for one.",
          })
          .optional(),
      }),
      response: tokenResponseSchema,
    },
    handler: ({ query, body, url, cookies }) =>
      this.passkeyService.passkeyVerify(this.passkeyHost, {
        query,
        body,
        url,
        cookies,
      }),
  });

  // --- Email code & sign-in discovery routes ---------------------------------------------------------------------

  public readonly start = $route({
    path: alephaServerAuthRoutes.start,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason: "Identifier-first auth discovery initiates before sign-in",
      },
    },
    schema: {
      query: z.object({
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        identifier: z.text({
          description:
            "What the person typed: an email, or a username or phone number when the realm's login takes them.",
        }),
        captchaToken: z
          .text({
            size: "rich",
            description:
              "The captcha response, when the realm sets captchaRequired. Checked only when the call sends a code.",
          })
          .optional(),
      }),
      response: signInStartResponseSchema,
    },
    handler: ({ query, body, url, cookies, ip }) =>
      this.emailCodeService.start(this.emailCodeHost, {
        query,
        body,
        url,
        cookies,
        ip,
      }),
  });

  public readonly codeSend = $route({
    path: alephaServerAuthRoutes.code,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason: "Passwordless code request initiates before sign-in",
      },
    },
    schema: {
      query: z.object({
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        email: z.email(),
        captchaToken: z
          .text({
            size: "rich",
            description:
              "The captcha response, when the realm sets captchaRequired.",
          })
          .optional(),
      }),
      response: codeSignInResponseSchema,
    },
    handler: ({ query, body, url, cookies, ip }) =>
      this.emailCodeService.codeSend(this.emailCodeHost, {
        query,
        body,
        url,
        cookies,
        ip,
      }),
  });

  public readonly codeResend = $route({
    path: alephaServerAuthRoutes.codeResend,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Passwordless code resend authenticates via signed challenge token",
      },
    },
    schema: {
      query: z.object({
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      response: codeSignInResponseSchema,
    },
    handler: ({ query, url, cookies }) =>
      this.emailCodeService.codeResend(this.emailCodeHost, {
        query,
        url,
        cookies,
      }),
  });

  public readonly codeVerify = $route({
    path: alephaServerAuthRoutes.codeVerify,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Passwordless code verification authenticates via challenge and code",
      },
    },
    schema: {
      query: z.object({
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        code: z.text(),
      }),
      response: tokenResponseSchema,
    },
    handler: ({ query, body, url, cookies }) =>
      this.emailCodeService.codeVerify(this.emailCodeHost, {
        query,
        body,
        url,
        cookies,
      }),
  });

  public readonly codeComplete = $route({
    path: alephaServerAuthRoutes.codeComplete,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Passwordless signup completion authenticates via verified challenge",
      },
    },
    schema: {
      query: z.object({
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        username: z.text().optional(),
        firstName: z.text().optional(),
        lastName: z.text().optional(),
      }),
      response: tokenResponseSchema,
    },
    handler: ({ query, body, url, cookies }) =>
      this.emailCodeService.codeComplete(this.emailCodeHost, {
        query,
        body,
        url,
        cookies,
      }),
  });

  // --- Native ID token routes ------------------------------------------------------------------------------------

  public readonly idTokenNonce = $route({
    path: alephaServerAuthRoutes.idTokenNonce,
    schema: {
      query: z.object({
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      response: idTokenNonceResponseSchema,
    },
    handler: ({ query, reply }) =>
      this.idTokenService.nonce(this.idTokenHost, { query, reply }),
  });

  public readonly idToken = $route({
    path: alephaServerAuthRoutes.idToken,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Native sign-in authenticates via the provider-signed ID token and a one-time nonce",
      },
    },
    schema: {
      query: z.object({
        provider: z.text(),
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
      }),
      body: z.object({
        idToken: z.text({ size: "rich" }),
        nonce: z.text({
          description:
            "The nonce the sign-in was started with. The token's `nonce` claim is its SHA-256, in hexadecimal.",
        }),
        authorizationCode: z
          .text({
            size: "rich",
            description:
              "The code Apple gives beside the token, exchanged for what revokes the sign-in when the account is deleted.",
          })
          .optional(),
        givenName: z.text().optional(),
        familyName: z.text().optional(),
      }),
      response: tokenResponseSchema,
    },
    handler: ({ query, body }) =>
      this.idTokenService.signIn(this.idTokenHost, { query, body }),
  });

  // --- OAuth2 / OIDC routes --------------------------------------------------------------------------------------

  public readonly login = $route({
    path: alephaServerAuthRoutes.login,
    schema: {
      query: z.object({
        provider: z.text(),
        realm: z
          .text({ description: "Realm name for multi-realm setups" })
          .optional(),
        redirect_uri: z.text({ size: "rich" }).optional(),
      }),
    },
    handler: ({ query, url, reply, headers }) =>
      this.oauthService.login(this.oauthHost, { query, url, reply, headers }),
  });

  public readonly callback = $route({
    path: alephaServerAuthRoutes.callback,
    handler: ({ url, reply, cookies }) =>
      this.oauthService.handleCallback(this.oauthHost, url, reply, cookies),
  });

  public readonly callbackPost = $route({
    path: alephaServerAuthRoutes.callback,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "OAuth/OIDC form_post callback authenticates via state and provider token",
      },
    },
    handler: ({ url, reply, cookies, raw }) =>
      this.oauthService.handleCallback(
        this.oauthHost,
        url,
        reply,
        cookies,
        raw,
      ),
  });

  public readonly logout = $route({
    path: alephaServerAuthRoutes.logout,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason: "Session logout clears/revokes the caller's own session cookie",
      },
    },
    schema: {
      query: z.object({
        post_logout_redirect_uri: z.text().optional(),
      }),
    },
    handler: ({ query, reply, cookies, url }) =>
      this.oauthService.logout(this.oauthHost, { query, reply, cookies, url }),
  });

  public readonly backchannelLogout = $route({
    path: alephaServerAuthRoutes.backchannelLogout,
    method: "POST",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "OIDC backchannel logout authenticates via provider-signed logout_token JWT",
      },
    },
    schema: {
      query: z.object({ provider: z.text() }),
      body: z.object({ logout_token: z.text({ size: "rich" }) }),
    },
    handler: ({ query, body, reply }) =>
      this.oauthService.backchannelLogout(this.oauthHost, {
        query,
        body,
        reply,
      }),
  });

  // --- Public API ------------------------------------------------------------------------------------------------

  /**
   * Start adding a provider's identity to a signed-in account: returns the
   * provider URL to send the browser to, which must be the one this response's
   * cookie goes to. The callback comes back on `redirectUri`, with
   * `link_error` in its query when the identity was not added: the `reason`
   * of its `IdentityLinkError`, or `failed`.
   *
   * The caller has checked that `userId` is who asks, and proved it.
   */
  public async startLink(options: {
    provider: string;
    realm?: string;
    userId: string;
    redirectUri?: string;
    url: URL;
    cookies?: Cookies;
  }): Promise<string> {
    return this.oauthService.authorize(this.oauthHost, {
      provider: options.provider,
      realm: options.realm,
      redirectUri: options.redirectUri,
      loginUri: options.redirectUri
        ? this.validateRedirectUri(options.redirectUri)
        : undefined,
      linkUserId: options.userId,
      url: options.url,
      cookies: options.cookies,
    });
  }

  /**
   * The enabled provider of this name in this realm, if there is one.
   */
  public getProvider(name: string, realm?: string): AuthPrimitive | undefined {
    return this.findProvider({ provider: name, realm });
  }

  /**
   * Establish a local session for an already-resolved user: mint realm tokens
   * and write the `tokens` cookie. Used by the OAuth callback and by federated
   * (broker) login.
   */
  public async establishSession(
    user: UserAccount,
    issuer: IssuerPrimitive,
    providerName: string,
    cookies: Cookies,
    realm?: string,
  ): Promise<void> {
    return this.tokenService.establishSession(
      this.tokenHost,
      user,
      issuer,
      providerName,
      cookies,
      realm,
    );
  }

  public getAuthenticationProviders(
    filters: { realmName?: string } = {},
  ): AuthenticationProvider[] {
    return this.tokenService.getAuthenticationProviders(
      this.identities,
      filters,
    );
  }

  /**
   * Resolve a bearer access token from a raw `Cookie` request header: the
   * WebSocket upgrade path.
   */
  public async accessTokenFromCookieHeader(
    cookieHeader: string,
  ): Promise<string | undefined> {
    return this.tokenService.accessTokenFromCookieHeader(
      this.tokenHost,
      cookieHeader,
    );
  }

  // --- Protected subclass seams ----------------------------------------------------------------------------------

  protected validateRedirectUri(uri: string): string {
    return this.oauthService.validateRedirectUri(uri);
  }

  protected async toWebRequest(
    url: URL,
    raw?: ServerRawRequest,
  ): Promise<Request | undefined> {
    return this.oauthService.toWebRequest(url, raw);
  }

  protected provider(
    opts: string | { provider: string; realm?: string },
  ): AuthPrimitive {
    return this.tokenService.provider(this.identities, opts);
  }

  protected findProvider(
    opts: string | { provider: string; realm?: string },
  ): AuthPrimitive | undefined {
    return this.tokenService.findProvider(this.identities, opts);
  }

  protected async resolveAccessToken(
    token: AccessToken | undefined,
  ): Promise<string | undefined> {
    return this.tokenService.resolveAccessToken(token);
  }

  protected async cookiesToTokens(
    cookies: Cookies,
  ): Promise<Tokens | undefined> {
    return this.tokenService.cookiesToTokens(this.tokenHost, cookies);
  }

  protected async getTokens(cookies?: Cookies): Promise<Tokens | undefined> {
    return this.tokenService.getTokens(this.tokenHost, cookies);
  }

  protected async deleteTokens(cookies?: Cookies): Promise<void> {
    return this.tokenService.deleteTokens(this.tokenHost, cookies);
  }

  protected tokenCookieTtl(tokens: Tokens): Duration | undefined {
    return this.tokenService.tokenCookieTtl(tokens);
  }

  protected async setTokens(
    tokens: Tokens,
    cookies?: Cookies,
    options: { keepSession?: boolean } = {},
  ): Promise<void> {
    return this.tokenService.setTokens(
      this.tokenHost,
      tokens,
      cookies,
      options,
    );
  }

  protected extractAccessToken(tokens: Tokens) {
    return this.tokenService.extractAccessToken(this.tokenHost, tokens);
  }

  protected async refreshTokens(tokens: Tokens): Promise<Tokens | undefined> {
    return this.tokenService.refreshTokens(this.tokenHost, tokens);
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export interface OAuth2Profile {
  sub: string; // Subject - unique ID per user (required by OpenID)
  email?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  middle_name?: string;
  nickname?: string;
  preferred_username?: string;
  profile?: string;
  picture?: string;
  website?: string;
  email_verified?: boolean;
  gender?: string;
  birthdate?: string; // ISO 8601: YYYY-MM-DD
  zoneinfo?: string;
  locale?: string;
  phone_number?: string;
  phone_number_verified?: boolean;
  address?: {
    formatted?: string;
    street_address?: string;
    locality?: string;
    region?: string;
    postal_code?: string;
    country?: string;
  };
  updated_at?: number; // seconds since epoch
  // Allow additional fields (provider-specific)
  [key: string]: unknown;
}

/**
 * What a signed second-factor challenge carries.
 */
export interface MfaChallengePayload {
  sub: string;
  user: UserAccount;
  provider: string;
  realm?: string;
  methods: SecondFactorMethod[];
  /**
   * Set on a device-trust step: how long, in days, the device is trusted
   * once the code passes.
   */
  deviceTrust?: number;
  /**
   * Expiry, in seconds since the epoch.
   */
  exp: number;
}
