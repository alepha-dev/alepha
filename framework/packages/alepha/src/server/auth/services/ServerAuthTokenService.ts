import { $inject, Alepha } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider, type Duration } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  InvalidCredentialsError,
  type IssuerPrimitive,
  SecurityError,
  type UserAccount,
  type UserAccountToken,
} from "alepha/security";
import {
  type AbstractCookiePrimitive,
  CookieParser,
  type Cookies,
} from "alepha/server/cookies";
import { ServerLinksProvider } from "alepha/server/links";

import type {
  AccessToken,
  AuthPrimitive,
  WithSecondFactorFn,
} from "../primitives/$auth.ts";
import type { AuthenticationProvider } from "../schemas/authenticationProviderSchema.ts";
import type { sessionReferenceSchema } from "../schemas/sessionReferenceSchema.ts";
import type { Tokens, tokensSchema } from "../schemas/tokensSchema.ts";
import { BackchannelLogoutRegistry } from "./BackchannelLogoutRegistry.ts";
import { ServerAuthMfaService } from "./ServerAuthMfaService.ts";
import type { SessionStore } from "./SessionStore.ts";

// ---------------------------------------------------------------------------------------------------------------------

export interface ServerAuthTokenHost {
  getIdentities: () => AuthPrimitive[];
  getSessionStore: () => SessionStore | undefined;
  tokensCookie: AbstractCookiePrimitive<typeof tokensSchema>;
  sessionReferenceCookie: AbstractCookiePrimitive<
    typeof sessionReferenceSchema
  >;
  provider: (
    opts: string | { provider: string; realm?: string },
  ) => AuthPrimitive;
  findProvider: (
    opts: string | { provider: string; realm?: string },
  ) => AuthPrimitive | undefined;
  cookiesToTokens: (cookies: Cookies) => Promise<Tokens | undefined>;
  extractAccessToken: (tokens: Tokens) => string | undefined;
  refreshTokens: (tokens: Tokens) => Promise<Tokens | undefined>;
  tokenCookieTtl: (tokens: Tokens) => Duration | undefined;
  setTokens: (
    tokens: Tokens,
    cookies?: Cookies,
    options?: { keepSession?: boolean },
  ) => Promise<void>;
  deleteTokens: (cookies?: Cookies) => Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Password/token grant, refresh, userinfo, cookie-to-token conversion,
 * session persistence, and provider resolution for {@link ServerAuthProvider}.
 */
export class ServerAuthTokenService {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly cookieParser = $inject(CookieParser);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly serverLinksProvider = $inject(ServerLinksProvider);
  protected readonly cryptoProvider = $inject(CryptoProvider);
  protected readonly mfa = $inject(ServerAuthMfaService);

  /**
   * Handle `/_auth/userinfo`.
   */
  public async userinfo(
    host: ServerAuthTokenHost,
    ctx: {
      user?: UserAccountToken;
      headers: Record<string, string | string[] | undefined>;
      cookies: Cookies;
    },
  ) {
    let resolved = ctx.user;
    if (!resolved) {
      const tokens = await host.cookiesToTokens(ctx.cookies);
      const provider = tokens && host.findProvider(tokens);
      if (tokens && provider && !("issuer" in provider.options)) {
        resolved = await provider.user(tokens);
      }
    }

    const api = await this.serverLinksProvider.getUserApiLinks({
      authorization:
        typeof ctx.headers.authorization === "string"
          ? ctx.headers.authorization
          : undefined,
      user: resolved,
    });

    return {
      api,
      user: resolved,
    };
  }

  /**
   * Handle `POST /_auth/refresh`.
   */
  public async refresh(
    host: ServerAuthTokenHost,
    ctx: {
      query: { provider: string; realm?: string };
      body: { refresh_token: string; access_token?: string };
      cookies: Cookies;
    },
  ) {
    const provider = host.provider({
      provider: ctx.query.provider,
      realm: ctx.query.realm,
    });

    const session = await host.cookiesToTokens(ctx.cookies);
    const previous =
      session && host.findProvider(session) === provider ? session : undefined;
    const result = await provider.refresh(
      ctx.body.refresh_token,
      ctx.body.access_token,
    );
    const tokens = {
      provider: ctx.query.provider,
      realm: ctx.query.realm,
      ...result,
      refresh_token: result.refresh_token ?? ctx.body.refresh_token,
      id_token:
        (result as { id_token?: string }).id_token ?? previous?.id_token,
    };

    await host.setTokens(tokens, ctx.cookies, { keepSession: true });

    return tokens;
  }

  /**
   * Handle `POST /_auth/token` (password grant).
   */
  public async passwordToken(
    host: ServerAuthTokenHost,
    ctx: {
      query: { provider: string; realm?: string };
      body: { username: string; password: string };
      cookies: Cookies;
      url: URL;
    },
  ) {
    const provider = host.provider({
      provider: ctx.query.provider,
      realm: ctx.query.realm,
    });

    const issuer = provider.issuer;
    if (!issuer) {
      throw new SecurityError(
        `Auth provider '${ctx.query.provider}' does not support password grant`,
      );
    }

    const credentials =
      "credentials" in provider.options && provider.options.credentials;

    if (!credentials) {
      throw new SecurityError(
        `Auth provider '${ctx.query.provider}' does not support password grant`,
      );
    }

    let user: UserAccount | undefined;
    try {
      user = await credentials.account(ctx.body);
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

    const methods = await this.mfa.secondFactorMethods(issuer, user);
    if (methods.length > 0) {
      throw await this.mfa.challengeSecondFactor({
        issuer,
        user,
        methods,
        provider: ctx.query.provider,
        realm: ctx.query.realm,
        url: ctx.url,
      });
    }

    const trustDays = await (
      issuer as IssuerPrimitive & WithSecondFactorFn
    ).deviceTrust?.(user);
    if (
      trustDays &&
      !this.mfa.isTrustedDevice(ctx.cookies, user.id, ctx.query.realm)
    ) {
      throw await this.mfa.challengeSecondFactor({
        issuer,
        user,
        methods: ["emailCode"],
        provider: ctx.query.provider,
        realm: ctx.query.realm,
        deviceTrust: trustDays,
      });
    }

    const tokens = {
      provider: ctx.query.provider,
      realm: ctx.query.realm,
      ...(await issuer.createToken(user)),
    };

    await host.setTokens(tokens, ctx.cookies);

    const api = await this.serverLinksProvider.getUserApiLinks({
      user,
    });

    return {
      ...tokens,
      user,
      api,
    };
  }

  /**
   * Establish a local session for an already-resolved user.
   */
  public async establishSession(
    host: Pick<ServerAuthTokenHost, "setTokens">,
    user: UserAccount,
    issuer: IssuerPrimitive,
    providerName: string,
    cookies: Cookies,
    realm?: string,
  ): Promise<void> {
    const tokens = await issuer.createToken(user);
    await host.setTokens(
      {
        ...tokens,
        issued_at: this.dateTimeProvider.now().unix(),
        provider: providerName,
        realm,
      },
      cookies,
    );
  }

  public getAuthenticationProviders(
    identities: AuthPrimitive[],
    filters: { realmName?: string } = {},
  ): AuthenticationProvider[] {
    const providers: AuthenticationProvider[] = [];

    for (const identity of identities) {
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

  public provider(
    identities: AuthPrimitive[],
    opts: string | { provider: string; realm?: string },
  ): AuthPrimitive {
    const identity = this.findProvider(identities, opts);

    if (!identity) {
      const name = typeof opts === "string" ? opts : opts.provider;
      const realmName = typeof opts === "string" ? undefined : opts.realm;
      const realmInfo = realmName ? ` for realm '${realmName}'` : "";
      throw new SecurityError(`Auth provider '${name}'${realmInfo} not found`);
    }

    return identity;
  }

  public findProvider(
    identities: AuthPrimitive[],
    opts: string | { provider: string; realm?: string },
  ): AuthPrimitive | undefined {
    const name = typeof opts === "string" ? opts : opts.provider;
    const realmName = typeof opts === "string" ? undefined : opts.realm;

    return identities.find((identity) => {
      if (identity.name !== name) {
        return false;
      }

      if (realmName && identity.issuer?.name !== realmName) {
        return false;
      }

      return true;
    });
  }

  public async resolveAccessToken(
    token: AccessToken | undefined,
  ): Promise<string | undefined> {
    if (!token) {
      return undefined;
    }

    return typeof token === "string" ? token : await token.token();
  }

  public async accessTokenFromCookieHeader(
    host: Pick<ServerAuthTokenHost, "cookiesToTokens" | "extractAccessToken">,
    cookieHeader: string,
  ): Promise<string | undefined> {
    const cookies: Cookies = {
      req: this.cookieParser.parseRequestCookies(cookieHeader),
      res: {},
    };
    const tokens = await host.cookiesToTokens(cookies);
    if (!tokens) return undefined;
    return host.extractAccessToken(tokens);
  }

  public async cookiesToTokens(
    host: ServerAuthTokenHost,
    cookies: Cookies,
  ): Promise<Tokens | undefined> {
    const tokens = await this.getTokens(host, cookies);
    if (!tokens) {
      this.log.trace("No tokens found in cookies");
      return;
    }

    this.log.trace("Tokens found in cookies", {
      expires_in: tokens.expires_in,
      issued_at: tokens.issued_at,
    });

    const provider = host.findProvider(tokens);
    if (!provider) {
      this.log.info("Signing out a session whose auth provider is gone", {
        provider: tokens.provider,
        realm: tokens.realm,
      });
      await host.deleteTokens(cookies);
      return;
    }

    if (
      provider.backchannelLogout &&
      (await this.alepha.inject(BackchannelLogoutRegistry).isLoggedOut(tokens))
    ) {
      this.log.info("Signing out a session the identity provider ended", {
        provider: tokens.provider,
      });
      await host.deleteTokens(cookies);
      return;
    }

    const refreshedTokens = await host.refreshTokens(tokens);
    if (!refreshedTokens) {
      await host.deleteTokens(cookies);
      return;
    }

    if (refreshedTokens.access_token !== tokens.access_token) {
      await host.setTokens(refreshedTokens, cookies, { keepSession: true });
    }

    return refreshedTokens;
  }

  public async getTokens(
    host: Pick<
      ServerAuthTokenHost,
      "getSessionStore" | "tokensCookie" | "sessionReferenceCookie"
    >,
    cookies?: Cookies,
  ): Promise<Tokens | undefined> {
    const store = host.getSessionStore();
    if (!store) {
      return host.tokensCookie.get({ cookies });
    }

    const reference = host.sessionReferenceCookie.get({ cookies });
    if (!reference) {
      return undefined;
    }

    const tokens = await store.get(reference.id);
    if (!tokens) {
      this.log.debug("Signing out a session the store no longer holds", {
        provider: reference.provider,
      });
      host.sessionReferenceCookie.del({ cookies });
      return undefined;
    }
    return tokens;
  }

  public async deleteTokens(
    host: Pick<
      ServerAuthTokenHost,
      "getSessionStore" | "tokensCookie" | "sessionReferenceCookie"
    >,
    cookies?: Cookies,
  ): Promise<void> {
    const store = host.getSessionStore();
    if (!store) {
      host.tokensCookie.del({ cookies });
      return;
    }

    const reference = host.sessionReferenceCookie.get({ cookies });
    if (reference) {
      await store.delete(reference.id);
    }
    host.sessionReferenceCookie.del({ cookies });
  }

  public tokenCookieTtl(tokens: Tokens): Duration | undefined {
    const exp =
      tokens.refresh_token_expires_in ||
      (tokens.refresh_token ? undefined : tokens.expires_in);

    return exp ? this.dateTimeProvider.duration(exp, "seconds") : undefined;
  }

  public async setTokens(
    host: Pick<
      ServerAuthTokenHost,
      | "getSessionStore"
      | "tokensCookie"
      | "sessionReferenceCookie"
      | "tokenCookieTtl"
    >,
    tokens: Tokens,
    cookies?: Cookies,
    options: { keepSession?: boolean } = {},
  ): Promise<void> {
    const ttl = host.tokenCookieTtl(tokens);
    const store = host.getSessionStore();
    if (!store) {
      host.tokensCookie.set(tokens, { cookies, ttl });
      return;
    }

    const previous = host.sessionReferenceCookie.get({ cookies });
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
    host.sessionReferenceCookie.set(
      { provider: tokens.provider, realm: tokens.realm, id },
      { cookies, ttl },
    );
  }

  public extractAccessToken(
    host: Pick<ServerAuthTokenHost, "provider">,
    tokens: Tokens,
  ) {
    const idp = host.provider(tokens);

    if (
      "oidc" in idp.options &&
      !("issuer" in idp.options) &&
      idp.options.oidc?.useIdToken
    ) {
      return tokens.id_token;
    }

    return tokens.access_token;
  }

  public async refreshTokens(
    host: Pick<ServerAuthTokenHost, "provider">,
    tokens: Tokens,
  ): Promise<Tokens | undefined> {
    if (tokens.expires_in && tokens.issued_at) {
      const gracePeriodSec = 10;
      const expiresAt = tokens.issued_at + (tokens.expires_in - gracePeriodSec);

      if (expiresAt < this.dateTimeProvider.now().unix()) {
        this.log.trace("Tokens are expired");

        if (tokens.refresh_token) {
          this.log.trace("Trying to refresh tokens using refresh token");
          try {
            const provider = host.provider(tokens);
            const result = await provider.refresh(
              tokens.refresh_token,
              tokens.access_token,
            );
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

        return;
      }
    }

    if (!tokens.issued_at && tokens.access_token) {
      return;
    }

    return tokens;
  }
}
