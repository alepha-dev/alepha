import { $hook, $inject, Alepha, z } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider, type Duration } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  authenticationOptionsJsonSchema,
  type AuthenticationResponseJson,
  authenticationResponseJsonSchema,
  InvalidCredentialsError,
  type IssuerPrimitive,
  SecurityError,
  SecurityProvider,
  type UserAccount,
} from "alepha/security";
import {
  $route,
  BadRequestError,
  NotFoundError,
  RequestOriginPolicy,
  type ServerRawRequest,
  type ServerReply,
  toWebRequest,
} from "alepha/server";
import {
  $cookie,
  CookieParser,
  type Cookies,
  ServerCookiesProvider,
} from "alepha/server/cookies";
import { ServerLinksProvider } from "alepha/server/links";
import {
  authorizationCodeGrant,
  buildAuthorizationUrl,
  buildEndSessionUrl,
  calculatePKCECodeChallenge,
  type Configuration,
  randomPKCECodeVerifier,
  randomState,
  tokenRevocation,
} from "openid-client";

import { serverAuthOptions } from "../atoms/serverAuthOptions.ts";
import { alephaServerAuthRoutes } from "../constants/routes.ts";
import { InvalidPasskeyError } from "../errors/InvalidPasskeyError.ts";
import { MfaRequiredError } from "../errors/MfaRequiredError.ts";
import { ProfileRequiredError } from "../errors/ProfileRequiredError.ts";
import { safeRedirectPath } from "../helpers/safeRedirectPath.ts";
import {
  $auth,
  type AccessToken,
  type AuthPrimitive,
  type WithCodeSignInFn,
  type WithPasskeyFn,
  type WithSecondFactorFn,
} from "../primitives/$auth.ts";
import type { AuthenticationProvider } from "../schemas/authenticationProviderSchema.ts";
import { codeSignInResponseSchema } from "../schemas/codeSignInResponseSchema.ts";
import { mfaResendResponseSchema } from "../schemas/mfaResendResponseSchema.ts";
import type { SecondFactorMethod } from "../schemas/secondFactorMethodSchema.ts";
import { sessionReferenceSchema } from "../schemas/sessionReferenceSchema.ts";
import { signInStartResponseSchema } from "../schemas/signInStartResponseSchema.ts";
import { tokenResponseSchema } from "../schemas/tokenResponseSchema.ts";
import { type Tokens, tokensSchema } from "../schemas/tokensSchema.ts";
import { userinfoResponseSchema } from "../schemas/userinfoResponseSchema.ts";
import { BackchannelLogoutRegistry } from "../services/BackchannelLogoutRegistry.ts";
import { OAuthTokenNormalizer } from "../services/OAuthTokenNormalizer.ts";
import { SessionStore } from "../services/SessionStore.ts";

export class ServerAuthProvider {
  public static readonly id: string = "alepha.server.ServerAuthProvider";
  protected readonly tokenNormalizer = $inject(OAuthTokenNormalizer);
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly serverCookiesProvider = $inject(ServerCookiesProvider);
  protected readonly cookieParser = $inject(CookieParser);
  protected readonly originPolicy = $inject(RequestOriginPolicy);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly serverLinksProvider = $inject(ServerLinksProvider);
  protected readonly securityProvider = $inject(SecurityProvider);
  protected readonly cryptoProvider = $inject(CryptoProvider);

  /**
   * Validates that a redirect URI is a safe relative path, or, when
   * COOKIE_PARENT_DOMAIN is configured, an https URL whose host is the
   * parent domain or a subdomain of it. Used by SaaS deployments where the
   * OAuth callback dispatches users back to their tenant subdomain.
   *
   * Prevents open redirect attacks by rejecting any other absolute URL.
   */
  protected validateRedirectUri(uri: string): string {
    // The relative rule (single leading slash, no `//host`, no backslash a
    // browser would normalise into one) lives in `safeRedirectPath`, which is
    // the one place it is written and specced. An empty fallback rather than
    // "/" so a rejected path falls through to the parent-domain branch below
    // instead of stopping short of it.
    const relative = safeRedirectPath(uri, "");
    if (relative) {
      return relative;
    }

    // A browser strips a control character from a Location before resolving
    // it, so the URL it follows is not the one checked below.
    if (/[\u0000-\u001f\u007f]/.test(uri)) {
      return "/";
    }

    const parent = this.alepha.env.COOKIE_PARENT_DOMAIN;
    if (typeof parent === "string" && parent) {
      try {
        const parsed = new URL(uri);
        const parentHost = parent.startsWith(".") ? parent.slice(1) : parent;
        if (parsed.protocol !== "https:") return "/";
        if (parsed.host === parentHost) return uri;
        if (parsed.host.endsWith(`.${parentHost}`)) return uri;
      } catch {
        // fall through
      }
    }
    return "/";
  }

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
    }),
  });

  public readonly tokens = $cookie({
    name: "tokens",
    ttl: [30, "days"],
    httpOnly: true,
    // RFC 10017 section 6.1.3.2: `__Host-Http-`, so no sibling subdomain
    // and no script can plant a session of its own under this name. Over
    // https only; plain http keeps the bare name (see `browserPrefix`).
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
   * The server-side session store, when `serverAuthOptions.sessionStore` is
   * on.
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
    after: this.serverCookiesProvider,
    handler: async ({ request }) => {
      const cookies = request.cookies;

      // [feature] forward cookies to request headers
      //
      // Only when the request carries no `Authorization` of its own. The
      // cookie used to overwrite it, so a client deliberately acting as
      // another principal - an API key, a service account, a test - was
      // silently demoted to whatever browser session was in the cookie jar,
      // with nothing anywhere saying so. The provider fallback below has
      // always had this rule; the cookie is the same kind of default and
      // now follows it.
      //
      // And only when the request comes from the app's own origin, for a
      // method that writes (see `RequestOriginPolicy.allowsCookieCredentials`).
      // The browser attaches the cookie whatever page sent the request, and
      // `SameSite=Lax` lets a sibling subdomain through. A refused request
      // stays anonymous, so `$secure` answers 401, never 403.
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

      // [feature] support for auth providers with fallback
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

  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Get user information.
   */
  public readonly userinfo = $route({
    path: alephaServerAuthRoutes.userinfo,
    use: [],
    schema: {
      response: userinfoResponseSchema,
    },
    handler: async ({ user, headers, cookies }) => {
      // Prefer the REQUEST's resolved user (the currentUserAtom): global
      // `server:request:before` hooks may have rewritten it, e.g. per-org role
      // resolution on a multi-tenant relying party. Re-deriving from the raw
      // tokens here would silently drop those roles, so the token path is
      // only a FALLBACK for sessions whose resolvers don't populate the atom
      // (plain external OAuth2/OIDC providers without an internal issuer).
      let resolved = user;
      if (!resolved) {
        // `cookiesToTokens`, never a bare read of the cookie: the user below
        // is built from tokens nothing else verifies, so the session has to
        // pass every check the request hook makes (provider still there, not
        // ended by a back-channel logout, not expired past its refresh). The
        // hook skips the cookie on a request with its own `Authorization`.
        const tokens = await this.cookiesToTokens(cookies);
        const provider = tokens && this.findProvider(tokens);
        if (tokens && provider && !("issuer" in provider.options)) {
          resolved = await provider.user(tokens);
        }
      }

      const api = await this.serverLinksProvider.getUserApiLinks({
        authorization: headers.authorization,
        user: resolved,
      });

      return {
        api,
        user: resolved,
      };
    },
  });

  /**
   * Refresh a token for internal providers.
   */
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
        refresh_token: z.text({
          size: "rich",
        }),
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
    handler: async ({ query, body, cookies }) => {
      const provider = this.provider({
        provider: query.provider,
        realm: query.realm,
      });

      // Only a session that passes the request hook's gate, and that this
      // provider minted, lends its `id_token` to the answer: the cookie is
      // not tied to the refresh token in the body, and a request with its
      // own `Authorization` reaches this route with the cookie unchecked.
      const session = await this.cookiesToTokens(cookies);
      const previous =
        session && this.findProvider(session) === provider
          ? session
          : undefined;
      const result = await provider.refresh(
        body.refresh_token,
        body.access_token,
      );
      // RFC 6749 section 6 lets a provider omit `refresh_token` on refresh
      // (Google does), and `id_token` too. Dropped, the next expiry found no
      // refresh token and the session died.
      const tokens = {
        provider: query.provider,
        realm: query.realm,
        ...result,
        refresh_token: result.refresh_token ?? body.refresh_token,
        // Not in `AccessTokenResponse`, but an OIDC provider's refresh
        // answer carries it when it re-issues one.
        id_token:
          (result as { id_token?: string }).id_token ?? previous?.id_token,
      };

      // for web applications, we store tokens in cookies
      await this.setTokens(tokens, cookies, { keepSession: true });

      return tokens;
    },
  });

  /**
   * Login for local password-based authentication.
   */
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
    handler: async ({ query, body, cookies, url }) => {
      const provider = this.provider({
        provider: query.provider,
        realm: query.realm,
      });

      const issuer = provider.issuer;
      if (!issuer) {
        throw new SecurityError(
          `Auth provider '${query.provider}' does not support password grant`,
        );
      }

      const credentials =
        "credentials" in provider.options && provider.options.credentials;

      if (!credentials) {
        throw new SecurityError(
          `Auth provider '${query.provider}' does not support password grant`,
        );
      }

      let user: UserAccount | undefined;
      try {
        user = await credentials.account(body);
      } catch (e) {
        if (e instanceof InvalidCredentialsError) {
          throw e;
        }
        this.log.error("Failed to authenticate user", e);
        throw new InvalidCredentialsError();
      }

      if (!user) {
        throw new InvalidCredentialsError();
      }

      // The password checked out. Before minting anything, ask the issuer
      // whether it wants a second factor. An issuer that does not fill the
      // seam answers with an empty list and nothing here changes.
      const methods = await this.secondFactorMethods(issuer, user);
      if (methods.length > 0) {
        throw await this.challengeSecondFactor({
          issuer,
          user,
          methods,
          provider: query.provider,
          realm: query.realm,
          url,
        });
      }

      // No second factor owed: a realm with device trust still asks an
      // email code of a device this account has not confirmed.
      const trustDays = await (
        issuer as IssuerPrimitive & WithSecondFactorFn
      ).deviceTrust?.(user);
      if (trustDays && !this.isTrustedDevice(cookies, user.id, query.realm)) {
        throw await this.challengeSecondFactor({
          issuer,
          user,
          methods: ["emailCode"],
          provider: query.provider,
          realm: query.realm,
          deviceTrust: trustDays,
        });
      }

      const tokens = {
        provider: query.provider,
        realm: query.realm,
        ...(await issuer.createToken(user)),
      };

      // for web applications, we store tokens in cookies
      await this.setTokens(tokens, cookies);

      const api = await this.serverLinksProvider.getUserApiLinks({
        user,
      });

      // mobile apps require this
      return {
        ...tokens,
        user,
        api,
      };
    },
  });

  /**
   * Clear a second-factor challenge and mint the session it was standing in
   * for.
   *
   * Separate from `/_auth/token` so the token route keeps its exact response
   * contract: this one answers with the same `tokenResponseSchema` any
   * successful login does, so a client only has to branch once.
   */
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
    handler: async ({ body, cookies }) => {
      const challenge = await this.readChallenge(body.challenge);
      if (!challenge) {
        // Same error an expired or forged challenge gets: a caller must not
        // be able to tell which of the two it hit.
        throw new InvalidCredentialsError();
      }

      const provider = this.provider({
        provider: challenge.provider,
        realm: challenge.realm,
      });
      const issuer = provider.issuer as
        | (IssuerPrimitive & WithSecondFactorFn)
        | undefined;

      if (!issuer?.verifySecondFactor) {
        throw new SecurityError(
          `Auth provider '${challenge.provider}' cannot verify a second factor`,
        );
      }

      const method = challenge.methods[0]!;
      const passed = await issuer.verifySecondFactor(
        challenge.user,
        method,
        body.code,
      );

      if (!passed) {
        throw new InvalidCredentialsError();
      }

      if (challenge.deviceTrust) {
        this.trustDevice(
          cookies,
          challenge.user.id,
          challenge.realm,
          challenge.deviceTrust,
        );
      }

      const tokens = {
        provider: challenge.provider,
        realm: challenge.realm,
        ...(await issuer.createToken(challenge.user)),
      };

      await this.setTokens(tokens, cookies);

      const api = await this.serverLinksProvider.getUserApiLinks({
        user: challenge.user,
      });

      return {
        ...tokens,
        user: challenge.user,
        api,
      };
    },
  });

  /**
   * Send an out-of-band code again, for the user who did not get the first
   * one. A no-op for TOTP, whose code is generated on the user's device.
   */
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
    handler: async ({ body }) => {
      const challenge = await this.readChallenge(body.challenge);
      if (!challenge) {
        throw new InvalidCredentialsError();
      }

      const provider = this.provider({
        provider: challenge.provider,
        realm: challenge.realm,
      });
      const issuer = provider.issuer as
        | (IssuerPrimitive & WithSecondFactorFn)
        | undefined;

      const started = await issuer?.startSecondFactor?.(
        challenge.user,
        challenge.methods[0]!,
      );

      return { sentTo: started?.sentTo };
    },
  });

  /**
   * The challenge of a passkey sign-in, held by the browser between the
   * options and the verify: signed, encrypted, `httpOnly`, five minutes.
   * Nothing is stored server side, so it works on Workers with no KV.
   */
  protected readonly passkeyChallenge = $cookie({
    name: "passkeySignIn",
    ttl: [5, "minutes"],
    httpOnly: true,
    sign: true,
    encrypt: true,
    browserPrefix: "__Host-Http-",
    schema: z.object({
      challenge: z.text({ trim: false }),
      ceremony: z.literal("get"),
      realm: z.text().optional(),
      userId: z.text().optional(),
    }),
  });

  /**
   * Start a passkey sign-in: assertion options for the browser, and the
   * challenge cookie.
   *
   * The body takes no identifier and `allowCredentials` is empty
   * (discoverable credentials): the authenticator offers the accounts it
   * holds for this relying party, and the answer depends on no account, so
   * there is nothing to enumerate.
   */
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
    handler: async ({ query, body, url, cookies }) => {
      // Pending mode: the same signed token `/_auth/mfa` takes, not a
      // parallel one. It names the user, the provider and the realm.
      const pending = body.challenge
        ? await this.readChallenge(body.challenge)
        : undefined;
      if (body.challenge && !pending) {
        throw new InvalidPasskeyError();
      }
      const realm = pending ? pending.realm : query.realm;
      const issuer = this.passkeyIssuer(realm);
      let options;
      try {
        options = await issuer.passkeyOptions!({
          url,
          userId: pending?.sub,
          requireUserVerification: pending ? true : undefined,
        });
      } catch (error) {
        this.log.debug("Passkey options refused", error);
        throw new InvalidPasskeyError();
      }
      this.passkeyChallenge.set(
        {
          challenge: options.challenge,
          ceremony: "get",
          realm,
          userId: pending?.sub,
        },
        { cookies },
      );
      return options;
    },
  });

  /**
   * Finish a passkey sign-in: verify the assertion and mint a session, with
   * the same token response as `/_auth/token`.
   *
   * A user-verified assertion is possession plus biometrics or PIN, and
   * satisfies the realm's second factor by itself. One that is not goes
   * through the same gate a password does, and `/_auth/mfa` finishes it.
   */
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
    handler: async ({ query, body, url, cookies }) => {
      const stored = this.passkeyChallenge.get({ cookies });
      if (stored) {
        this.passkeyChallenge.del({ cookies });
      }
      if (!stored) {
        this.log.debug("Passkey sign-in without its challenge");
        throw new InvalidPasskeyError();
      }
      if (stored.userId) {
        return this.clearSecondFactorWithPasskey(
          { ...stored, userId: stored.userId },
          body,
          url,
          cookies,
        );
      }
      if ((stored.realm ?? undefined) !== (query.realm ?? undefined)) {
        throw new InvalidPasskeyError();
      }
      const issuer = this.passkeyIssuer(query.realm);

      let result: { user: UserAccount; userVerified: boolean };
      try {
        result = await issuer.verifyPasskey!(body.credential, {
          url,
          challenge: stored.challenge,
        });
      } catch (error) {
        // The reason is the server's: the log and the audit have it.
        this.log.debug("Passkey sign-in refused", error);
        throw new InvalidPasskeyError();
      }

      const provider = "passkey";
      if (!result.userVerified) {
        const methods = await this.secondFactorMethods(issuer, result.user);
        if (methods.length > 0) {
          throw await this.challengeSecondFactor({
            issuer,
            user: result.user,
            methods,
            provider,
            realm: query.realm,
            url,
          });
        }
      }

      const tokens = {
        provider,
        realm: query.realm,
        ...(await issuer.createToken(result.user)),
      };
      await this.setTokens(tokens, cookies);
      const api = await this.serverLinksProvider.getUserApiLinks({
        user: result.user,
      });
      return { ...tokens, user: result.user, api };
    },
  });

  /**
   * Pending mode of `/_auth/passkey/verify`: a passkey clears the second
   * factor a password login raised. The challenge token must still verify,
   * name the user the options were bound to, and the assertion must come
   * from that user's own passkey with the user-verified flag set. Success
   * mints exactly as `/_auth/mfa` does, with the challenge's provider and
   * realm.
   */
  protected async clearSecondFactorWithPasskey(
    stored: { challenge: string; userId: string; realm?: string },
    body: {
      credential: AuthenticationResponseJson;
      challenge?: string;
    },
    url: URL,
    cookies: Cookies,
  ) {
    const pending = body.challenge
      ? await this.readChallenge(body.challenge)
      : undefined;
    if (
      !pending ||
      pending.sub !== stored.userId ||
      (pending.realm ?? undefined) !== (stored.realm ?? undefined)
    ) {
      throw new InvalidPasskeyError();
    }
    const issuer = this.passkeyIssuer(pending.realm);
    try {
      await issuer.verifyPasskey!(body.credential, {
        url,
        challenge: stored.challenge,
        userId: stored.userId,
        requireUserVerification: true,
        secondFactor: true,
      });
    } catch (error) {
      this.log.debug("Passkey second factor refused", error);
      throw new InvalidPasskeyError();
    }

    const provider = this.provider({
      provider: pending.provider,
      realm: pending.realm,
    });
    const tokens = {
      provider: pending.provider,
      realm: pending.realm,
      ...(await provider.issuer!.createToken(pending.user)),
    };
    await this.setTokens(tokens, cookies);
    const api = await this.serverLinksProvider.getUserApiLinks({
      user: pending.user,
    });
    return { ...tokens, user: pending.user, api };
  }

  /**
   * A started sign-in by email code, held by the browser between the send
   * and the verify: signed, encrypted, `httpOnly`, living as long as the
   * code. It is what "a started attempt" means: verify reads the address
   * from it, so a code cannot be checked against another address, and a
   * resend needs it, and no captcha. Nothing is stored server side.
   *
   * `client` names who started it (the keyed network address of its first
   * send, kept while the attempt is for the same address): the code it was
   * sent is counted against this address and client only. Absent on a
   * cookie set before it existed.
   */
  protected readonly codeAttempt = $cookie({
    name: "codeSignIn",
    ttl: [5, "minutes"],
    httpOnly: true,
    sign: true,
    encrypt: true,
    browserPrefix: "__Host-Http-",
    schema: z.object({
      email: z.text(),
      realm: z.text().optional(),
      client: z.text().optional(),
      /**
       * Set once the code proved an address with no account, on a realm
       * that asks for more before creating one: when, in unix seconds.
       * `/_auth/code/complete` takes it for {@link codeProofLifetime}.
       */
      provenAt: z.number().optional(),
    }),
  });

  /**
   * How long a code's proof of an address waits for the profile step of a
   * sign-up, in seconds.
   */
  protected readonly codeProofLifetime = 600;

  /**
   * The first step of the email-first sign-in page: the identifier typed
   * (an email, or a username or phone number when the realm's login takes
   * them) and the answer of what comes next. When the code comes next it
   * is sent by this same call, as `/_auth/code` sends it, and the attempt
   * cookie is set for the account's address. The answer tells whether an
   * account has a password: every call is counted per network address by
   * the realm. 404 when the realm signs in by neither code nor password.
   */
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
    handler: async ({ query, body, url, cookies, ip }) => {
      const identifier = body.identifier.trim();
      const issuer = this.codeIssuer(query.realm);
      if (!issuer.startSignIn) {
        throw new NotFoundError("Sign-in is not available");
      }
      // The same rule as `/_auth/code`: the same browser asking again for
      // the same address stays the same client. A username names its
      // address only once looked up, so it is the client of the network
      // address it comes from, which a first send would be anyway.
      const previous = this.codeAttempt.get({ cookies });
      const client =
        previous?.client &&
        previous.email === identifier.toLowerCase() &&
        (previous.realm ?? undefined) === (query.realm ?? undefined)
          ? previous.client
          : await this.codeClient(ip);
      const started = await issuer.startSignIn(identifier, {
        url,
        captchaToken: body.captchaToken,
        client,
      });
      if (
        started.next === "code" &&
        started.email &&
        started.codeExpiration !== undefined &&
        started.cooldown !== undefined
      ) {
        this.setCodeAttempt(
          { email: started.email, realm: query.realm, client },
          {
            codeExpiration: started.codeExpiration,
            cooldown: started.cooldown,
          },
          cookies,
        );
      }
      // The unmasked address stays on the server.
      return {
        next: started.next,
        others: started.others,
        sentTo: started.sentTo,
        codeExpiration: started.codeExpiration,
        cooldown: started.cooldown,
      };
    },
  });

  /**
   * Start a sign-in by email code: a code to this address, or the mail
   * saying there is no account here, and the same answer whichever it was.
   * 404 when the realm does not sign in by code.
   */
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
    handler: async ({ query, body, url, cookies, ip }) => {
      const email = body.email.trim().toLowerCase();
      const issuer = this.codeIssuer(query.realm);
      // The same browser asking again for the same address stays the same
      // client, wherever it asks from now. A send with no attempt is the
      // client of the address it comes from, so dropping the cookie does
      // not buy a new cooldown and daily cap.
      const previous = this.codeAttempt.get({ cookies });
      const client =
        previous?.client &&
        previous.email === email &&
        (previous.realm ?? undefined) === (query.realm ?? undefined)
          ? previous.client
          : await this.codeClient(ip);
      const started = await issuer.startCodeSignIn!(email, {
        url,
        captchaToken: body.captchaToken,
        client,
      });
      this.setCodeAttempt(
        { email, realm: query.realm, client },
        started,
        cookies,
      );
      return started;
    },
  });

  /**
   * Send the code again, within a started attempt: no captcha, the same
   * limits and the same answer as `/_auth/code`.
   */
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
    handler: async ({ query, url, cookies }) => {
      const attempt = this.codeAttempt.get({ cookies });
      if (
        !attempt ||
        (attempt.realm ?? undefined) !== (query.realm ?? undefined)
      ) {
        throw new BadRequestError("Ask for a sign-in code first");
      }
      const issuer = this.codeIssuer(query.realm);
      const started = await issuer.startCodeSignIn!(attempt.email, {
        url,
        resend: true,
        client: attempt.client,
      });
      this.setCodeAttempt(attempt, started, cookies);
      return started;
    },
  });

  /**
   * Finish a sign-in by email code: the code is checked against the address
   * of the started attempt, and the session minted with the same token
   * response as `/_auth/token`, the provider named `code`. A TOTP the
   * account owes is challenged as after a password; an email-code second
   * factor never is, since it would ask the same mailbox twice.
   */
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
    handler: async ({ query, body, url, cookies }) => {
      const attempt = this.codeAttempt.get({ cookies });
      if (
        !attempt ||
        (attempt.realm ?? undefined) !== (query.realm ?? undefined)
      ) {
        this.log.debug("Code sign-in without a started attempt");
        throw new InvalidCredentialsError();
      }
      const issuer = this.codeIssuer(query.realm);

      // Kept on a wrong code, so the person can type it again: the
      // verification's own attempt budget bounds the guesses.
      const verified = await issuer.verifyCodeSignIn!(
        attempt.email,
        body.code,
        {
          url,
          client: attempt.client,
        },
      );
      if ("pending" in verified) {
        // The address is proven and the realm asks for more: the proof
        // waits in the attempt cookie for the profile step.
        this.codeAttempt.set(
          {
            email: attempt.email,
            realm: attempt.realm,
            client: attempt.client,
            provenAt: this.dateTimeProvider.now().unix(),
          },
          { cookies, ttl: [this.codeProofLifetime, "seconds"] },
        );
        throw new ProfileRequiredError({
          email: attempt.email,
          fields: verified.fields,
        });
      }
      const user = verified;
      this.codeAttempt.del({ cookies });

      const provider = "code";
      const methods = (await this.secondFactorMethods(issuer, user)).filter(
        (method) => method !== "emailCode",
      );
      if (methods.length > 0) {
        throw await this.challengeSecondFactor({
          issuer,
          user,
          methods,
          provider,
          realm: query.realm,
          url,
        });
      }

      const tokens = {
        provider,
        realm: query.realm,
        ...(await issuer.createToken(user)),
      };
      await this.setTokens(tokens, cookies);
      const api = await this.serverLinksProvider.getUserApiLinks({ user });
      return { ...tokens, user, api };
    },
  });

  /**
   * Finish a sign-up by email code whose code answered `PROFILE_REQUIRED`:
   * the fields the realm asked for (none, to skip a step whose fields are
   * all optional), the account created with its address verified, and the
   * session minted as `/_auth/code/verify` mints it. Refused once the proof
   * is older than {@link codeProofLifetime}, or without one.
   */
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
    handler: async ({ query, body, url, cookies }) => {
      const attempt = this.codeAttempt.get({ cookies });
      const now = this.dateTimeProvider.now().unix();
      if (
        !attempt?.provenAt ||
        now - attempt.provenAt > this.codeProofLifetime ||
        (attempt.realm ?? undefined) !== (query.realm ?? undefined)
      ) {
        this.log.debug("Code sign-up completed without a fresh proof");
        throw new InvalidCredentialsError();
      }
      const issuer = this.codeIssuer(query.realm);
      if (!issuer.completeCodeSignUp) {
        throw new NotFoundError("Sign-up by email code is not available");
      }
      const user = await issuer.completeCodeSignUp(attempt.email, body, {
        url,
      });
      this.codeAttempt.del({ cookies });

      // An account that appeared for the address since the code was proven
      // owes its second factor here, as on /_auth/code/verify: the code
      // stands for the email factor only.
      const provider = "code";
      const methods = (await this.secondFactorMethods(issuer, user)).filter(
        (method) => method !== "emailCode",
      );
      if (methods.length > 0) {
        throw await this.challengeSecondFactor({
          issuer,
          user,
          methods,
          provider,
          realm: query.realm,
          url,
        });
      }

      const tokens = {
        provider,
        realm: query.realm,
        ...(await issuer.createToken(user)),
      };
      await this.setTokens(tokens, cookies);
      const api = await this.serverLinksProvider.getUserApiLinks({ user });
      return { ...tokens, user, api };
    },
  });

  /**
   * The client a sign-in code is counted against when the browser started
   * no attempt: its network address, keyed with the app's secret so the
   * address itself is never stored (the client names a verification row).
   */
  protected async codeClient(ip: string | undefined): Promise<string> {
    const mac = await this.cryptoProvider.hmac(
      `code-client:${ip ?? "unknown"}`,
      this.securityProvider.secretKey,
    );
    return `ip-${mac.replace(/[^A-Za-z0-9]/g, "").slice(0, 24)}`;
  }

  /**
   * Set the attempt cookie for as long as the code it stands for may still
   * be typed, and at least until another may be asked for.
   */
  protected setCodeAttempt(
    attempt: { email: string; realm?: string; client?: string },
    started: { codeExpiration: number; cooldown: number },
    cookies: Cookies,
  ): void {
    this.codeAttempt.set(
      { email: attempt.email, realm: attempt.realm, client: attempt.client },
      {
        cookies,
        ttl: [
          Math.max(started.codeExpiration, started.cooldown + 60),
          "seconds",
        ],
      },
    );
  }

  /**
   * The issuer of the realm's `code` provider, when it signs in by email
   * code at all. Anything else is a 404: the route is not there.
   */
  protected codeIssuer(
    realm?: string,
  ): IssuerPrimitive & WithCodeSignInFn & WithSecondFactorFn {
    const provider = this.findProvider({ provider: "code", realm });
    const issuer = provider?.issuer as
      | (IssuerPrimitive & WithCodeSignInFn & WithSecondFactorFn)
      | undefined;
    if (!issuer?.startCodeSignIn || !issuer.verifyCodeSignIn) {
      throw new NotFoundError("Sign-in by email code is not available");
    }
    return issuer;
  }

  /**
   * The issuer of the realm's `passkey` provider, when it signs in with
   * passkeys at all. Anything else is the one generic refusal.
   */
  protected passkeyIssuer(
    realm?: string,
  ): IssuerPrimitive & WithPasskeyFn & WithSecondFactorFn {
    const provider = this.findProvider({ provider: "passkey", realm });
    const issuer = provider?.issuer as
      | (IssuerPrimitive & WithPasskeyFn & WithSecondFactorFn)
      | undefined;
    if (!issuer?.passkeyOptions || !issuer.verifyPasskey) {
      throw new InvalidPasskeyError();
    }
    return issuer;
  }

  /**
   * Ask the issuer which second factors this user owes, tolerating an issuer
   * that does not implement the seam at all.
   */
  protected async secondFactorMethods(
    issuer: IssuerPrimitive,
    user: UserAccount,
  ): Promise<SecondFactorMethod[]> {
    const withSecondFactor = issuer as IssuerPrimitive & WithSecondFactorFn;
    if (!withSecondFactor.secondFactor) {
      return [];
    }
    return (await withSecondFactor.secondFactor(user)) ?? [];
  }

  /**
   * Start the first applicable factor and build the error that carries the
   * challenge back to the caller.
   */
  protected async challengeSecondFactor(options: {
    issuer: IssuerPrimitive;
    user: UserAccount;
    methods: SecondFactorMethod[];
    provider: string;
    realm?: string;
    url?: URL;
    /**
     * Set when the step confirms a new device rather than a second factor:
     * how long, in days, the device is trusted once the code passes.
     */
    deviceTrust?: number;
  }): Promise<MfaRequiredError> {
    const withSecondFactor = options.issuer as IssuerPrimitive &
      WithSecondFactorFn &
      WithPasskeyFn;

    // Asked here, after the first factor passed: the flag says something
    // about the account, so nobody without the password may see it.
    const passkey =
      options.url && withSecondFactor.hasPasskey
        ? await withSecondFactor.hasPasskey(options.user, { url: options.url })
        : false;

    const method = options.methods[0]!;
    const started = await withSecondFactor.startSecondFactor?.(
      options.user,
      method,
    );

    return new MfaRequiredError({
      challenge: await this.signChallenge({
        sub: options.user.id,
        user: options.user,
        provider: options.provider,
        realm: options.realm,
        methods: options.methods,
        ...(options.deviceTrust ? { deviceTrust: options.deviceTrust } : {}),
        exp:
          this.dateTimeProvider.now().unix() +
          ServerAuthProvider.MFA_CHALLENGE_TTL_SECONDS,
      }),
      methods: options.methods,
      passkey,
      ...(options.deviceTrust ? { deviceTrust: true } : {}),
      sentTo: started?.sentTo,
    });
  }

  /**
   * The devices that confirmed an account by email code (`deviceTrust`):
   * signed, `httpOnly`, one entry per account and realm, each with its own
   * expiry. The cookie lives as long as a browser keeps one; an entry only
   * as long as the realm's `deviceTrustDays` said when it was written.
   */
  protected readonly trustedDevices = $cookie({
    name: "deviceTrust",
    ttl: [400, "days"],
    httpOnly: true,
    sign: true,
    browserPrefix: "__Host-Http-",
    schema: z.object({
      devices: z.array(
        z.object({
          sub: z.text(),
          realm: z.text().optional(),
          /**
           * Expiry, in unix seconds.
           */
          exp: z.number(),
        }),
      ),
    }),
  });

  /**
   * At most this many accounts are remembered on one device: the oldest
   * entry goes first.
   */
  protected static readonly TRUSTED_DEVICES_MAX = 10;

  /**
   * Whether this device confirmed this account, in this realm, and the
   * confirmation still holds.
   */
  protected isTrustedDevice(
    cookies: Cookies | undefined,
    sub: string,
    realm?: string,
  ): boolean {
    const now = this.dateTimeProvider.now().unix();
    return (
      this.trustedDevices
        .get({ cookies })
        ?.devices.some(
          (it) => it.sub === sub && it.realm === realm && it.exp > now,
        ) ?? false
    );
  }

  /**
   * Remember that this device confirmed this account, for `days`.
   */
  protected trustDevice(
    cookies: Cookies | undefined,
    sub: string,
    realm: string | undefined,
    days: number,
  ): void {
    const now = this.dateTimeProvider.now().unix();
    const kept = (this.trustedDevices.get({ cookies })?.devices ?? []).filter(
      (it) => it.exp > now && !(it.sub === sub && it.realm === realm),
    );
    const devices = [
      ...kept,
      { sub, realm, exp: now + days * 24 * 60 * 60 },
    ].slice(-ServerAuthProvider.TRUSTED_DEVICES_MAX);
    this.trustedDevices.set({ devices }, { cookies });
  }

  /**
   * How long a challenge stays usable. Long enough to fetch a code out of an
   * email, short enough that a challenge left in a log is worthless.
   */
  protected static readonly MFA_CHALLENGE_TTL_SECONDS = 300;

  /**
   * Sign a challenge payload.
   *
   * Stateless on purpose: the alternative is a server-side store, which
   * would give `alepha/server/auth` a cache dependency it does not otherwise
   * have. Nothing is lost by it, because the challenge is only a proof that
   * the first factor passed, and the second factor is independently single
   * use (a TOTP step is burned when accepted, a recovery code is consumed,
   * an emailed code is marked verified).
   */
  protected async signChallenge(payload: MfaChallengePayload): Promise<string> {
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${encoded}.${await this.cryptoProvider.hmac(encoded, this.securityProvider.secretKey)}`;
  }

  /**
   * Verify and decode a challenge, or return undefined for anything that is
   * forged, malformed or expired.
   */
  protected async readChallenge(
    challenge: string,
  ): Promise<MfaChallengePayload | undefined> {
    const [encoded, signature] = challenge.split(".");
    if (!encoded || !signature) {
      return undefined;
    }

    const expected = await this.cryptoProvider.hmac(
      encoded,
      this.securityProvider.secretKey,
    );
    if (!this.cryptoProvider.equals(expected, signature)) {
      return undefined;
    }

    try {
      const payload = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8"),
      ) as MfaChallengePayload;

      if (payload.exp <= this.dateTimeProvider.now().unix()) {
        return undefined;
      }

      return payload;
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve an {@link AccessToken} to the string that goes in the header.
   *
   * The type admits `{ token: () => Async<string> }`, the form a
   * `$serviceAccount` has: interpolated directly it would read
   * `Bearer [object Object]`.
   */
  protected async resolveAccessToken(
    token: AccessToken | undefined,
  ): Promise<string | undefined> {
    if (!token) {
      return undefined;
    }

    return typeof token === "string" ? token : await token.token();
  }

  /**
   * Path + query of a `Referer`, or `undefined` when it is absent or not a
   * parseable URL.
   */
  protected refererPath(referer?: string): string | undefined {
    if (!referer) {
      return undefined;
    }

    try {
      const url = new URL(referer);
      return url.pathname + url.search;
    } catch {
      return undefined;
    }
  }

  /**
   * Oauth2/OIDC login route.
   */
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
    handler: async ({ query, url, reply, headers }) => {
      // A Referer is attacker- and browser-controlled and is not guaranteed to
      // be a URL: sandboxed origins legitimately send `null`. Parsing it
      // unguarded turned the whole login into a 500.
      const loginUri = this.refererPath(headers.referer);

      const provider = this.provider({
        provider: query.provider,
        realm: query.realm,
      });
      const oauth = await provider.getOAuth();
      if (!oauth) {
        throw new SecurityError(
          `Auth provider '${query.provider}' does not support OAuth2`,
        );
      }

      const scope = provider.scope;
      let redirect_uri =
        provider.redirect_uri || alephaServerAuthRoutes.callback;
      if (redirect_uri.startsWith("/")) {
        redirect_uri = `${url.protocol}//${url.host}${redirect_uri}`;
      }

      const oidc = "oidc" in provider.options && provider.options.oidc;

      if (!oauth.serverMetadata().supportsPKCE()) {
        const state = randomState();
        const parameters: Record<string, string> = {
          redirect_uri,
          state,
        };

        if (oidc) {
          parameters.nonce = randomState();
        }

        if (scope) {
          parameters.scope = scope;
        }

        // oidc is `false | OidcOptions`; optional chaining doesn't narrow `false`
        if (oidc && oidc.responseMode) {
          parameters.response_mode = oidc.responseMode;
        }

        // oidc is `false | OidcOptions`; optional chaining doesn't narrow `false`
        if (oidc && oidc.authorizationParameters) {
          Object.assign(parameters, oidc.authorizationParameters);
        }

        this.authorizationCode.set({
          state,
          nonce: parameters.nonce,
          redirectUri: this.validateRedirectUri(query.redirect_uri ?? "/"),
          loginUri,
          provider: query.provider,
          realm: query.realm,
        });

        reply.redirect(
          buildAuthorizationUrl(oauth, parameters).toString(),
          302,
        );
        return;
      }

      // Security note: No state or nonce in the PKCE path is intentional.
      // PKCE provides equivalent CSRF protection to state: the code_verifier is bound
      // to the session cookie, and the authorization code is bound to the code_challenge.
      // An attacker cannot forge the callback without the code_verifier. OAuth 2.1
      // (draft-ietf-oauth-v2-1) makes PKCE (RFC 7636) mandatory and state optional. For OIDC nonce: the id_token is received
      // over back-channel TLS from the token endpoint, making nonce replay irrelevant.
      // openid-client/oauth4webapi correctly validates that no state is in the response
      // when none was sent (expectNoState).
      const codeVerifier = randomPKCECodeVerifier();
      const codeChallenge = await calculatePKCECodeChallenge(codeVerifier);

      const parameters: Record<string, string> = {
        redirect_uri,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      };

      if (scope) {
        parameters.scope = scope;
      }

      // oidc is `false | OidcOptions`; optional chaining doesn't narrow `false`
      if (oidc && oidc.responseMode) {
        parameters.response_mode = oidc.responseMode;
      }

      // oidc is `false | OidcOptions`; optional chaining doesn't narrow `false`
      if (oidc && oidc.authorizationParameters) {
        Object.assign(parameters, oidc.authorizationParameters);
      }

      this.authorizationCode.set({
        codeVerifier,
        redirectUri: this.validateRedirectUri(query.redirect_uri ?? "/"),
        loginUri,
        provider: query.provider,
        realm: query.realm,
      });

      reply.redirect(buildAuthorizationUrl(oauth, parameters).toString(), 302);
    },
  });

  /**
   * Extracts provider-specific extra profile fields delivered via the
   * authorization callback form body rather than the ID token or userinfo
   * endpoint. Currently handles Apple Sign In's `user` field, which is sent
   * only on the user's first authorization and contains their name.
   */
  protected async extractFormPostProfile(
    req: Request,
  ): Promise<Record<string, unknown> | undefined> {
    try {
      const form = await req.formData();
      const userField = form.get("user");
      if (typeof userField !== "string") {
        return undefined;
      }
      const parsed = JSON.parse(userField) as {
        name?: { firstName?: string; lastName?: string };
        email?: string;
      };
      const profile: Record<string, unknown> = {};
      if (parsed.name?.firstName) {
        profile.given_name = parsed.name.firstName;
      }
      if (parsed.name?.lastName) {
        profile.family_name = parsed.name.lastName;
      }
      if (parsed.name?.firstName || parsed.name?.lastName) {
        profile.name = [parsed.name?.firstName, parsed.name?.lastName]
          .filter(Boolean)
          .join(" ");
      }
      if (parsed.email) {
        profile.email = parsed.email;
      }
      return Object.keys(profile).length > 0 ? profile : undefined;
    } catch (e) {
      this.log.warn("Failed to parse form_post profile from callback body", e);
      return undefined;
    }
  }

  /**
   * Build a web `Request` for a `form_post` callback, on either runtime.
   *
   * Web-request runtimes (workerd, Bun, Deno) hand us one already. The Node
   * adapter does not, it only carries an `IncomingMessage`, and the code
   * used to check `raw.web.req` alone, so on plain Node `currentUrl` stayed the
   * query URL, the authorization code was never read from the body, and Apple
   * Sign In failed outright. The conversion is the server's shared
   * `toWebRequest`, which the payments webhook route uses too.
   *
   * Returns `undefined` for anything that is not a POST: a normal
   * query-parameter callback keeps using the URL.
   */
  protected async toWebRequest(
    url: URL,
    raw?: ServerRawRequest,
  ): Promise<Request | undefined> {
    const method = raw?.web?.req.method ?? raw?.node?.req.method;
    if (method !== "POST") {
      return undefined;
    }
    return toWebRequest(url, raw);
  }

  /**
   * Shared callback logic for both GET and POST OAuth2/OIDC callbacks.
   * For form_post response mode (e.g. Apple Sign In), the raw Request object
   * is passed so openid-client can read the authorization code from the POST body.
   */
  protected async handleCallback(
    url: URL,
    reply: ServerReply,
    cookies: Cookies,
    raw?: ServerRawRequest,
  ) {
    const authorizationCode = this.authorizationCode.get({ cookies });
    if (!authorizationCode) {
      throw new BadRequestError("Missing code verifier");
    }

    const provider = this.provider(authorizationCode);
    const oauth = await provider.getOAuth();
    if (!oauth) {
      throw new SecurityError(
        `Auth provider '${provider.name}' does not support OAuth2`,
      );
    }

    const redirectUri = authorizationCode.redirectUri ?? "/";
    const loginUri = authorizationCode.loginUri;

    // For form_post response mode (e.g. Apple), pass a web Request so
    // openid-client can read the authorization code from the POST body.
    // Clone first so we can also extract provider-specific fields (e.g. Apple's
    // `user` form field, only sent once on first authorization) without
    // consuming the body that openid-client needs to read.
    let currentUrl: URL | Request = url;
    let externalProfile: Record<string, unknown> | undefined;
    const postRequest = await this.toWebRequest(url, raw);
    if (postRequest) {
      currentUrl = postRequest;
      externalProfile = await this.extractFormPostProfile(postRequest.clone());
    }

    const externalTokens = await authorizationCodeGrant(oauth, currentUrl, {
      pkceCodeVerifier: authorizationCode.codeVerifier,
      expectedState: authorizationCode.state,
      expectedNonce: authorizationCode.nonce,
    })
      .then((tokens) => ({
        issued_at: this.dateTimeProvider.now().unix(),
        provider: provider.name,
        realm: authorizationCode.realm,
        ...this.tokenNormalizer.normalize(tokens),
      }))
      .catch((e) => {
        // A replayed or stale callback is the usual cause, and it answers
        // a refusal: a warning, not an error.
        this.log.warn("Failed to get access token", e);
        throw new SecurityError("Failed to get access token", {
          cause: e,
        });
      });

    this.authorizationCode.del({ cookies });

    const issuer = provider.issuer;

    // external, full OIDC System (e.g. Keycloak, Auth0)
    if (!issuer) {
      await this.setTokens(externalTokens, cookies);
      reply.redirect(redirectUri, 302);
      return;
    }

    // internal, we need to create our own tokens

    let user: UserAccount;
    try {
      user = await provider.user(externalTokens, externalProfile);
    } catch (e) {
      this.log.warn("OAuth2 account linking failed", e);
      const errorTarget = loginUri || redirectUri;
      const errorUrl = new URL(errorTarget, url.origin);
      errorUrl.searchParams.set(
        "error",
        e instanceof BadRequestError ? e.message : "Authentication failed",
      );
      reply.redirect(errorUrl.pathname + errorUrl.search, 302);
      return;
    }

    await this.establishSession(
      user,
      issuer,
      provider.name,
      cookies,
      authorizationCode.realm,
    );

    reply.redirect(redirectUri, 302);
  }

  /**
   * Establish a local session for an already-resolved user: mint realm tokens
   * and write the `tokens` cookie. Used by the OAuth callback and by federated
   * (broker) login. `issuer` is the realm issuer (provider.issuer / realm).
   *
   * `realm` is written into the cookie so the refresh path resolves the same
   * provider the login did: every realm registers a provider under the same
   * name, and a lookup by name alone lands on the first one.
   */
  public async establishSession(
    user: UserAccount,
    issuer: IssuerPrimitive,
    providerName: string,
    cookies: Cookies,
    realm?: string,
  ): Promise<void> {
    const tokens = await issuer.createToken(user);
    await this.setTokens(
      {
        ...tokens,
        issued_at: this.dateTimeProvider.now().unix(),
        provider: providerName,
        realm,
      },
      cookies,
    );
  }

  /**
   * Callback for OAuth2/OIDC providers.
   * It handles the authorization code flow and retrieves the access token.
   */
  public readonly callback = $route({
    path: alephaServerAuthRoutes.callback,
    handler: async ({ url, reply, cookies }) => {
      await this.handleCallback(url, reply, cookies);
    },
  });

  /**
   * POST callback for OAuth2/OIDC providers using form_post response mode.
   * Apple Sign In sends the authorization code via POST body instead of URL query parameters.
   */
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
    handler: async ({ url, reply, cookies, raw }) => {
      await this.handleCallback(url, reply, cookies, raw);
    },
  });

  /**
   * Logout route for OAuth2/OIDC providers.
   */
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
    handler: async ({ query, reply, cookies, url }) => {
      const redirect = this.validateRedirectUri(
        query.post_logout_redirect_uri ?? "/",
      );
      // `cookiesToTokens`, never a bare read of the cookie: what follows
      // sends the session's `id_token` to the browser and its refresh token
      // to the provider, so the session has to pass the request hook's
      // gate. The hook skips the cookie on a request with its own
      // `Authorization`, and on one posted from another origin. A session
      // that does not pass ends here, locally.
      const tokens = await this.cookiesToTokens(cookies);

      await this.deleteTokens(cookies);

      if (!tokens) {
        reply.redirect(redirect, 302);
        return;
      }

      // A cookie whose provider is gone (see `findProvider`) has no session
      // or IdP to end: deleting it is the whole logout.
      const provider = this.findProvider(tokens);
      if (!provider) {
        reply.redirect(redirect, 302);
        return;
      }

      // for internal providers, we can delete the session - if available
      if (provider.issuer && tokens.refresh_token) {
        const onDeleteSession =
          provider.issuer.options.settings?.onDeleteSession;
        if (onDeleteSession) {
          try {
            await onDeleteSession(tokens.refresh_token);
          } catch (e) {
            this.log.error("Failed to delete session", e);
          }
        }
      }

      const oauth = await provider.getOAuth();
      if (!oauth) {
        reply.redirect(redirect, 302);
        return;
      }

      // Before any redirect, in every branch below: the end-session redirect
      // ends the IdP session only if the browser completes it, and a custom
      // `logoutUri` or an IdP with no end-session endpoint may not end it at
      // all. Revoking the refresh token (RFC 7009) does not depend on either.
      if (!provider.issuer) {
        await this.revokeTokens(oauth, tokens, provider.name);
      }

      const params = new URLSearchParams();
      const idToken = tokens?.id_token;

      // The provider redirects the browser itself, so it needs an absolute
      // URL (OpenID Connect RP-Initiated Logout 1.0, section 2): a relative
      // one resolves against the provider's origin, and Keycloak refuses it
      // as unregistered. The same rule as `redirect_uri` on login.
      params.set(
        "post_logout_redirect_uri",
        redirect.startsWith("/")
          ? `${url.protocol}//${url.host}${redirect}`
          : redirect,
      );
      if (idToken) {
        params.set("id_token_hint", idToken);
      }

      const customLogoutUri =
        "oidc" in provider.options
          ? provider.options.oidc?.logoutUri
          : undefined;

      if (customLogoutUri) {
        // A `logoutUri` may carry a query of its own, and may be a path.
        const target = new URL(customLogoutUri, url);
        for (const [name, value] of params) {
          target.searchParams.set(name, value);
        }
        reply.redirect(
          URL.canParse(customLogoutUri)
            ? target.toString()
            : target.pathname + target.search + target.hash,
          302,
        );
        return;
      }

      if (!oauth.serverMetadata().end_session_endpoint) {
        reply.redirect(redirect, 302);
        return;
      }

      reply.redirect(buildEndSessionUrl(oauth, params).toString(), 302);
    },
  });

  /**
   * OpenID Connect Back-Channel Logout 1.0: the identity provider posts a
   * logout token here when a session ends on its side. The provider is named
   * in the URL, as on `/oauth/login`, so routing needs no discovery.
   *
   * 404 for a provider that did not opt in (`oidc.backchannelLogout`).
   */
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
    handler: async ({ query, body, reply }) => {
      const provider = this.findProvider(query.provider);
      if (!provider?.backchannelLogout) {
        throw new NotFoundError();
      }

      reply.setHeader("cache-control", "no-store");

      const registry = this.alepha.inject(BackchannelLogoutRegistry);
      const ended = await registry.verify(provider, body.logout_token);
      if (!ended) {
        throw new BadRequestError("Invalid logout token");
      }

      await registry.record(provider.name, ended);
      reply.status = 200;
      return "";
    },
  });

  /**
   * Revoke a session's tokens at the provider (RFC 7009), when discovery
   * advertises a revocation endpoint: the refresh token, else the access
   * token. A failure is logged and never blocks the logout.
   */
  protected async revokeTokens(
    oauth: Configuration,
    tokens: Tokens,
    provider: string,
  ): Promise<void> {
    if (!oauth.serverMetadata().revocation_endpoint) {
      return;
    }
    const token = tokens.refresh_token ?? tokens.access_token;
    if (!token) {
      return;
    }
    try {
      await tokenRevocation(oauth, token, {
        token_type_hint: tokens.refresh_token
          ? "refresh_token"
          : "access_token",
      });
    } catch (e) {
      this.log.warn("Failed to revoke the session's tokens", {
        provider,
        error: e,
      });
    }
  }

  // -------------------------------------------------------------------------------------------------------------------

  public getAuthenticationProviders(
    filters: { realmName?: string } = {},
  ): AuthenticationProvider[] {
    const providers: AuthenticationProvider[] = [];

    for (const identity of this.identities) {
      if (filters.realmName) {
        const issuer = identity.issuer;
        if (!issuer || issuer.name !== filters.realmName) {
          continue;
        }
      }

      const type =
        "oidc" in identity.options
          ? "OIDC"
          : "oauth" in identity.options
            ? "OAUTH2"
            : "credentials" in identity.options
              ? "CREDENTIALS"
              : undefined;

      if (!type) {
        continue;
      }

      providers.push({
        name: identity.name,
        type,
      });
    }

    return providers;
  }

  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Find an auth provider by name and optionally by realm.
   * When realm is specified, it filters providers by both name and realm.
   * This enables multi-realm setups where multiple providers share the same name (e.g., "credentials").
   */
  protected provider(
    opts: string | { provider: string; realm?: string },
  ): AuthPrimitive {
    const identity = this.findProvider(opts);

    if (!identity) {
      const name = typeof opts === "string" ? opts : opts.provider;
      const realmName = typeof opts === "string" ? undefined : opts.realm;
      const realmInfo = realmName ? ` for realm '${realmName}'` : "";
      throw new SecurityError(`Auth provider '${name}'${realmInfo} not found`);
    }

    return identity;
  }

  /**
   * {@link provider} without the throw, for the paths that read a `tokens`
   * cookie. A cookie outlives the code that minted it by up to 30 days, so
   * the provider or realm it names can be gone by the time it comes back:
   * the default realm was renamed from `default` to `users` (#Q2264), and a
   * browser still holding a `realm: "default"` cookie used to fail EVERY
   * request, logout included, until its access token expired. Such a cookie
   * can never verify or refresh, so its holder is a signed-out visitor.
   */
  protected findProvider(
    opts: string | { provider: string; realm?: string },
  ): AuthPrimitive | undefined {
    const name = typeof opts === "string" ? opts : opts.provider;
    const realmName = typeof opts === "string" ? undefined : opts.realm;

    return this.identities.find((identity) => {
      if (identity.name !== name) {
        return false;
      }

      // If realm filter is specified, match against provider's issuer
      if (realmName && identity.issuer?.name !== realmName) {
        return false;
      }

      return true;
    });
  }

  /**
   * Resolve a bearer access token from a raw `Cookie` request header: the WebSocket upgrade
   * path.
   *
   * Browsers cannot attach an `Authorization` header to a WebSocket handshake, so for a web
   * client the encrypted `tokens` cookie is the ONLY auth channel a socket upgrade carries.
   * Ordinary HTTP requests get the cookie-to-authorization conversion from this provider's
   * `server:request:before` hook, but an upgrade never runs the server pipeline, so
   * `WebSocketServerProvider.resolveUserId` calls this directly. Refresh side effects (an
   * updated or deleted cookie) cannot reach the client here (there is no HTTP response to
   * carry a `Set-Cookie`), which is acceptable: the next ordinary HTTP request performs the
   * same refresh and persists it.
   */
  public async accessTokenFromCookieHeader(
    cookieHeader: string,
  ): Promise<string | undefined> {
    const cookies: Cookies = {
      req: this.cookieParser.parseRequestCookies(cookieHeader),
      res: {},
    };
    const tokens = await this.cookiesToTokens(cookies);
    if (!tokens) return undefined;
    return this.extractAccessToken(tokens);
  }

  /**
   * Convert cookies to tokens.
   * If the tokens are expired, try to refresh them using the refresh token.
   */
  protected async cookiesToTokens(
    cookies: Cookies,
  ): Promise<Tokens | undefined> {
    const tokens = await this.getTokens(cookies);
    if (!tokens) {
      // no cookie, no tokens
      this.log.trace("No tokens found in cookies");
      return;
    }

    this.log.trace("Tokens found in cookies", {
      expires_in: tokens.expires_in,
      issued_at: tokens.issued_at,
    });

    // Minted by a provider or realm this app no longer has (see
    // `findProvider`): drop the cookie and carry on anonymous, rather than
    // failing the request in `extractAccessToken` below.
    const provider = this.findProvider(tokens);
    if (!provider) {
      this.log.info("Signing out a session whose auth provider is gone", {
        provider: tokens.provider,
        realm: tokens.realm,
      });
      await this.deleteTokens(cookies);
      return;
    }

    // Ended by the identity provider (back-channel logout): before the
    // refresh, so a refresh token the provider has not revoked cannot bring
    // the session back.
    if (
      provider.backchannelLogout &&
      (await this.alepha.inject(BackchannelLogoutRegistry).isLoggedOut(tokens))
    ) {
      this.log.info("Signing out a session the identity provider ended", {
        provider: tokens.provider,
      });
      await this.deleteTokens(cookies);
      return;
    }

    // check if tokens are expired
    const refreshedTokens = await this.refreshTokens(tokens);
    if (!refreshedTokens) {
      await this.deleteTokens(cookies);
      // 08/25: exception here will go to Server error handler, not the React one
      // better to remove cookie & session and let the page handle 401 Unauthorized
      //throw new SessionExpiredError("Session expired. Please login again.");
      return;
    }

    // Non-constant-time comparison is fine here: this determines whether to update
    // the cookie, not whether to grant access. No authentication decision is made.
    if (refreshedTokens.access_token !== tokens.access_token) {
      await this.setTokens(refreshedTokens, cookies, { keepSession: true });
    }

    return refreshedTokens;
  }

  /**
   * The session's tokens: from the cookie, or, with the session store on,
   * from the store entry the cookie names. A missing entry (ended, evicted,
   * a memory cache restarted) is a signed-out visitor: the cookie is deleted.
   *
   * Every read of the session goes through here, and every write through
   * {@link ServerAuthProvider.setTokens}.
   */
  protected async getTokens(cookies?: Cookies): Promise<Tokens | undefined> {
    const store = this.sessionStore;
    if (!store) {
      return this.tokens.get({ cookies });
    }

    const reference = this.sessionReference.get({ cookies });
    if (!reference) {
      return undefined;
    }

    const tokens = await store.get(reference.id);
    if (!tokens) {
      this.log.debug("Signing out a session the store no longer holds", {
        provider: reference.provider,
      });
      this.sessionReference.del({ cookies });
      return undefined;
    }
    return tokens;
  }

  /**
   * Delete the session: its cookie, and its store entry when the store is
   * on.
   */
  protected async deleteTokens(cookies?: Cookies): Promise<void> {
    const store = this.sessionStore;
    if (!store) {
      this.tokens.del({ cookies });
      return;
    }

    const reference = this.sessionReference.get({ cookies });
    if (reference) {
      await store.delete(reference.id);
    }
    this.sessionReference.del({ cookies });
  }

  /**
   * How long the token cookie should live.
   *
   * The cookie carries the *refresh* token, so its lifetime is the refresh
   * token's, not the access token's. Falling back to `expires_in` truncated
   * the session to the access-token lifetime: Google reports only
   * `expires_in` (3600) alongside a long-lived refresh token, so users were
   * signed out after an hour despite a refresh token that was still good.
   *
   * When no refresh expiry is reported, `undefined` lets the `$cookie`
   * default apply. `expires_in` is only right when there is no refresh token
   * at all: then the session really does end with the access token.
   */
  protected tokenCookieTtl(tokens: Tokens): Duration | undefined {
    const exp =
      tokens.refresh_token_expires_in ||
      (tokens.refresh_token ? undefined : tokens.expires_in);

    return exp ? this.dateTimeProvider.duration(exp, "seconds") : undefined;
  }

  /**
   * Write the session. With the session store on, the tokens go to the store
   * and the cookie gets `{ provider, realm, id }`; the entry's TTL is the
   * cookie's and moves with each refresh.
   *
   * `keepSession` (a refresh) keeps the entry's id; any other write is a new
   * sign-in, which gets a new id and ends the entry it replaces.
   */
  protected async setTokens(
    tokens: Tokens,
    cookies?: Cookies,
    options: { keepSession?: boolean } = {},
  ): Promise<void> {
    const ttl = this.tokenCookieTtl(tokens);
    const store = this.sessionStore;
    if (!store) {
      this.tokens.set(tokens, { cookies, ttl });
      return;
    }

    const previous = this.sessionReference.get({ cookies });
    let id = previous?.id;
    if (!id || !options.keepSession) {
      if (id) {
        await store.delete(id);
      }
      id = this.cryptoProvider.randomUUID();
    }

    await store.set(
      id,
      tokens,
      ttl ?? this.dateTimeProvider.duration(30, "days"),
    );
    this.sessionReference.set(
      { provider: tokens.provider, realm: tokens.realm, id },
      { cookies, ttl },
    );
  }

  protected extractAccessToken(tokens: Tokens) {
    const idp = this.provider(tokens);

    if (
      "oidc" in idp.options &&
      !("issuer" in idp.options) &&
      idp.options.oidc?.useIdToken
    ) {
      return tokens.id_token;
    }

    return tokens.access_token;
  }

  protected async refreshTokens(tokens: Tokens): Promise<Tokens | undefined> {
    // Note: concurrent requests refreshing with the same token is safe here because
    // Alepha does not rotate refresh tokens: the same token is reused across refreshes
    // (session-based: same UUID in the session row; token-based: same JWT).
    // If single-use rotation is ever added (e.g., for SPA/public clients per OAuth 2.1),
    // a reuse grace window (à la Auth0) should be implemented to avoid race conditions.

    if (tokens.expires_in && tokens.issued_at) {
      const gracePeriodSec = 10;
      const expiresAt = tokens.issued_at + (tokens.expires_in - gracePeriodSec);

      if (expiresAt < this.dateTimeProvider.now().unix()) {
        this.log.trace("Tokens are expired");

        // oh no, it is expired
        if (tokens.refresh_token) {
          this.log.trace("Trying to refresh tokens using refresh token");
          // but has refresh token!
          try {
            const provider = this.provider(tokens);
            const result = await provider.refresh(
              tokens.refresh_token,
              tokens.access_token,
            );
            // The realm rides along: the refreshed tokens are written back
            // to the cookie, and dropping it here would make only the first
            // refresh land on the right issuer.
            //
            // A provider may omit `refresh_token` (and `id_token`) on refresh
            // (RFC 6749 section 6; Google does): the previous ones stay, or
            // the second expiry finds nothing to refresh with.
            const newTokens = {
              ...result,
              refresh_token: result.refresh_token ?? tokens.refresh_token,
              id_token:
                (result as { id_token?: string }).id_token ?? tokens.id_token,
              provider: tokens.provider,
              realm: tokens.realm,
              issued_at: this.dateTimeProvider.now().unix(),
            };

            this.log.debug("Tokens refreshed successfully");

            return newTokens;
          } catch (e) {
            this.log.warn("Failed to refresh token", e);
          }
        }

        // session expired and no (valid) refresh token
        return;
      }
    }

    if (!tokens.issued_at && tokens.access_token) {
      return;
    }

    return tokens;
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
 *
 * The whole {@link UserAccount} is embedded rather than just an id so that
 * clearing the challenge needs no second lookup, and so `alepha/server/auth`
 * needs no way to load a user. The payload is signed, so none of it can be
 * altered; it is not encrypted, but it only ever describes the account of
 * the person who just typed that account's password.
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
