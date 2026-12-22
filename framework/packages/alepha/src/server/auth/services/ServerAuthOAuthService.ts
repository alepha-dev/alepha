import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  type IssuerPrimitive,
  SecurityError,
  type UserAccount,
} from "alepha/security";
import {
  BadRequestError,
  NotFoundError,
  type ServerRawRequest,
  type ServerReply,
  toWebRequest,
} from "alepha/server";
import type {
  AbstractCookiePrimitive,
  Cookies,
  CookieSetOptions,
} from "alepha/server/cookies";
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

import { alephaServerAuthRoutes } from "../constants/routes.ts";
import { IdentityLinkError } from "../errors/IdentityLinkError.ts";
import { safeRedirectPath } from "../helpers/safeRedirectPath.ts";
import type {
  AuthPrimitive,
  OAuthClientConfiguration,
  WithLinkFn,
} from "../primitives/$auth.ts";
import type { Tokens } from "../schemas/tokensSchema.ts";
import { BackchannelLogoutRegistry } from "./BackchannelLogoutRegistry.ts";
import { OAuthTokenNormalizer } from "./OAuthTokenNormalizer.ts";

// ---------------------------------------------------------------------------------------------------------------------

export interface AuthorizationCodeCookieValue {
  provider: string;
  realm?: string;
  codeVerifier?: string;
  redirectUri?: string;
  loginUri?: string;
  state?: string;
  nonce?: string;
  /**
   * The signed-in account the identity is added to. Absent for a sign-in.
   */
  linkUserId?: string;
}

export interface ServerAuthOAuthHost {
  authorizationCodeCookie: AbstractCookiePrimitive<any>;
  provider: (
    opts: string | { provider: string; realm?: string },
  ) => AuthPrimitive;
  findProvider: (
    opts: string | { provider: string; realm?: string },
  ) => AuthPrimitive | undefined;
  cookiesToTokens: (cookies: Cookies) => Promise<Tokens | undefined>;
  setTokens: (
    tokens: Tokens,
    cookies?: Cookies,
    options?: { keepSession?: boolean },
  ) => Promise<void>;
  deleteTokens: (cookies?: Cookies) => Promise<void>;
  establishSession: (
    user: UserAccount,
    issuer: IssuerPrimitive,
    providerName: string,
    cookies: Cookies,
    realm?: string,
  ) => Promise<void>;
  validateRedirectUri: (uri: string) => string;
  toWebRequest: (
    url: URL,
    raw?: ServerRawRequest,
  ) => Promise<Request | undefined>;
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * OAuth2 / OIDC authorization flow, callback handling (GET and form_post),
 * logout, token revocation, and back-channel logout for {@link ServerAuthProvider}.
 */
export class ServerAuthOAuthService {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly tokenNormalizer = $inject(OAuthTokenNormalizer);

  /**
   * Validates that a redirect URI is a safe relative path, or, when
   * COOKIE_PARENT_DOMAIN is configured, an https URL whose host is the
   * parent domain or a subdomain of it.
   */
  public validateRedirectUri(uri: string): string {
    const relative = safeRedirectPath(uri, "");
    if (relative) {
      return relative;
    }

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

  /**
   * Path + query of a `Referer`, or `undefined` when it is absent or not a
   * parseable URL.
   */
  public refererPath(referer?: string): string | undefined {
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
   * Handle `GET /oauth/login`.
   */
  public async login(
    host: ServerAuthOAuthHost,
    ctx: {
      query: { provider: string; realm?: string; redirect_uri?: string };
      url: URL;
      reply: ServerReply;
      headers: Record<string, string | string[] | undefined>;
    },
  ): Promise<void> {
    const referer =
      typeof ctx.headers.referer === "string" ? ctx.headers.referer : undefined;

    const url = await this.authorize(host, {
      provider: ctx.query.provider,
      realm: ctx.query.realm,
      redirectUri: ctx.query.redirect_uri,
      loginUri: this.refererPath(referer),
      url: ctx.url,
    });

    ctx.reply.redirect(url, 302);
  }

  /**
   * Start an authorization at the provider: remember it in the encrypted
   * cookie the callback reads, and return the URL to send the browser to.
   *
   * With `linkUserId` the callback adds the identity to that account instead
   * of signing in. The caller has checked who asks.
   */
  public async authorize(
    host: ServerAuthOAuthHost,
    ctx: {
      provider: string;
      realm?: string;
      redirectUri?: string;
      loginUri?: string;
      linkUserId?: string;
      url: URL;
      cookies?: Cookies;
    },
  ): Promise<string> {
    const provider = host.provider({
      provider: ctx.provider,
      realm: ctx.realm,
    });
    const oauth = await provider.getOAuth();
    if (!oauth) {
      throw new SecurityError(
        `Auth provider '${ctx.provider}' does not support OAuth2`,
      );
    }

    const scope = provider.scope;
    let redirect_uri = provider.redirect_uri || alephaServerAuthRoutes.callback;
    if (redirect_uri.startsWith("/")) {
      redirect_uri = `${ctx.url.protocol}//${ctx.url.host}${redirect_uri}`;
    }

    const oidc = "oidc" in provider.options && provider.options.oidc;

    const pending = {
      redirectUri: host.validateRedirectUri(ctx.redirectUri ?? "/"),
      loginUri: ctx.loginUri,
      provider: ctx.provider,
      realm: ctx.realm,
      linkUserId: ctx.linkUserId,
    };
    const cookieOptions: CookieSetOptions = {
      cookies: ctx.cookies,
      // The provider answers with a cross-site POST, which carries no `lax`
      // cookie: the callback would find no sign-in under way.
      sameSite: oidc && oidc.responseMode === "form_post" ? "none" : undefined,
    };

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

      if (oidc && oidc.responseMode) {
        parameters.response_mode = oidc.responseMode;
      }

      if (oidc && oidc.authorizationParameters) {
        Object.assign(parameters, oidc.authorizationParameters);
      }

      host.authorizationCodeCookie.set(
        { ...pending, state, nonce: parameters.nonce },
        cookieOptions,
      );

      return buildAuthorizationUrl(
        oauth as Configuration,
        parameters,
      ).toString();
    }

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

    if (oidc && oidc.responseMode) {
      parameters.response_mode = oidc.responseMode;
    }

    if (oidc && oidc.authorizationParameters) {
      Object.assign(parameters, oidc.authorizationParameters);
    }

    host.authorizationCodeCookie.set(
      { ...pending, codeVerifier },
      cookieOptions,
    );

    return buildAuthorizationUrl(oauth as Configuration, parameters).toString();
  }

  /**
   * Build a web `Request` for a `form_post` callback, on either runtime.
   */
  public async toWebRequest(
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
   * Extracts provider-specific extra profile fields delivered via the
   * authorization callback form body (e.g. Apple Sign In's `user` field).
   *
   * The name only. The form comes through the browser unsigned, so an email in
   * it proves nothing, and the ID token carries the real one every time.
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
      return Object.keys(profile).length > 0 ? profile : undefined;
    } catch (e) {
      this.log.warn("Failed to parse form_post profile from callback body", e);
      return undefined;
    }
  }

  /**
   * Whether the user pressed Cancel at the provider: `access_denied`, or
   * Apple's `user_cancelled_authorize`. They go back where they came from
   * instead of on an error page.
   */
  protected async isCancelled(callback: URL | Request): Promise<boolean> {
    const error =
      callback instanceof URL
        ? callback.searchParams.get("error")
        : new URLSearchParams(await callback.clone().text()).get("error");
    return error === "access_denied" || error === "user_cancelled_authorize";
  }

  /**
   * Shared callback logic for both GET and POST OAuth2/OIDC callbacks.
   */
  public async handleCallback(
    host: ServerAuthOAuthHost,
    url: URL,
    reply: ServerReply,
    cookies: Cookies,
    raw?: ServerRawRequest,
  ): Promise<void> {
    const authorizationCode = host.authorizationCodeCookie.get({
      cookies,
    }) as AuthorizationCodeCookieValue | undefined;
    if (!authorizationCode) {
      throw new BadRequestError("Missing code verifier");
    }

    const provider = host.provider(authorizationCode);
    const oauth = await provider.getOAuth();
    if (!oauth) {
      throw new SecurityError(
        `Auth provider '${provider.name}' does not support OAuth2`,
      );
    }

    const redirectUri = authorizationCode.redirectUri ?? "/";
    const loginUri = authorizationCode.loginUri;

    let currentUrl: URL | Request = url;
    let externalProfile: Record<string, unknown> | undefined;
    const postRequest = await host.toWebRequest(url, raw);
    if (postRequest) {
      externalProfile = await this.extractFormPostProfile(postRequest.clone());
      // The redirect URI sent to the token endpoint is read from this URL, and
      // the runtime's own request says http behind a proxy that ends TLS.
      currentUrl =
        postRequest.url === url.href
          ? postRequest
          : new Request(url, {
              method: "POST",
              headers: postRequest.headers,
              body: await postRequest.text(),
            });
    }

    if (await this.isCancelled(currentUrl)) {
      host.authorizationCodeCookie.del({ cookies });
      reply.redirect(loginUri || redirectUri, 302);
      return;
    }

    const externalTokens = await authorizationCodeGrant(
      oauth as Configuration,
      currentUrl,
      {
        pkceCodeVerifier: authorizationCode.codeVerifier,
        expectedState: authorizationCode.state,
        expectedNonce: authorizationCode.nonce,
      },
    )
      .then((tokens) => ({
        issued_at: this.dateTimeProvider.now().unix(),
        provider: provider.name,
        realm: authorizationCode.realm,
        ...this.tokenNormalizer.normalize(tokens),
      }))
      .catch((e) => {
        this.log.warn("Failed to get access token", e);
        throw new SecurityError("Failed to get access token", {
          cause: e,
        });
      });

    host.authorizationCodeCookie.del({ cookies });

    const issuer = provider.issuer;

    if (!issuer) {
      await host.setTokens(externalTokens, cookies);
      reply.redirect(redirectUri, 302);
      return;
    }

    if (authorizationCode.linkUserId) {
      const target = new URL(redirectUri, url.origin);
      try {
        const linkTo = (issuer as IssuerPrimitive & WithLinkFn).linkTo;
        if (!linkTo) {
          throw new SecurityError("This realm links no identity to an account");
        }
        await provider.user(
          externalTokens,
          externalProfile,
          linkTo(provider.name, authorizationCode.linkUserId),
        );
      } catch (e) {
        this.log.warn("Linking an identity to an account failed", e);
        target.searchParams.set(
          "link_error",
          e instanceof IdentityLinkError ? e.data.reason : "failed",
        );
      }
      reply.redirect(
        redirectUri.startsWith("/")
          ? target.pathname + target.search
          : target.toString(),
        302,
      );
      return;
    }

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

    await host.establishSession(
      user,
      issuer,
      provider.name,
      cookies,
      authorizationCode.realm,
    );

    reply.redirect(redirectUri, 302);
  }

  /**
   * Handle `POST /_auth/logout`.
   */
  public async logout(
    host: ServerAuthOAuthHost,
    ctx: {
      query: { post_logout_redirect_uri?: string };
      reply: ServerReply;
      cookies: Cookies;
      url: URL;
    },
  ): Promise<void> {
    const redirect = host.validateRedirectUri(
      ctx.query.post_logout_redirect_uri ?? "/",
    );
    const tokens = await host.cookiesToTokens(ctx.cookies);

    await host.deleteTokens(ctx.cookies);

    if (!tokens) {
      ctx.reply.redirect(redirect, 302);
      return;
    }

    const provider = host.findProvider(tokens);
    if (!provider) {
      ctx.reply.redirect(redirect, 302);
      return;
    }

    if (provider.issuer && tokens.refresh_token) {
      const onDeleteSession = provider.issuer.options.settings?.onDeleteSession;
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
      ctx.reply.redirect(redirect, 302);
      return;
    }

    if (!provider.issuer) {
      await this.revokeTokens(oauth, tokens, provider.name);
    }

    const params = new URLSearchParams();
    const idToken = tokens?.id_token;

    params.set(
      "post_logout_redirect_uri",
      redirect.startsWith("/")
        ? `${ctx.url.protocol}//${ctx.url.host}${redirect}`
        : redirect,
    );
    if (idToken) {
      params.set("id_token_hint", idToken);
    }

    const customLogoutUri =
      "oidc" in provider.options ? provider.options.oidc?.logoutUri : undefined;

    if (customLogoutUri) {
      const target = new URL(customLogoutUri, ctx.url);
      for (const [name, value] of params) {
        target.searchParams.set(name, value);
      }
      ctx.reply.redirect(
        URL.canParse(customLogoutUri)
          ? target.toString()
          : target.pathname + target.search + target.hash,
        302,
      );
      return;
    }

    if (!oauth.serverMetadata().end_session_endpoint) {
      ctx.reply.redirect(redirect, 302);
      return;
    }

    ctx.reply.redirect(
      buildEndSessionUrl(oauth as Configuration, params).toString(),
      302,
    );
  }

  /**
   * Handle `POST /_auth/backchannel-logout`.
   */
  public async backchannelLogout(
    host: Pick<ServerAuthOAuthHost, "findProvider">,
    ctx: {
      query: { provider: string };
      body: { logout_token: string };
      reply: ServerReply;
    },
  ): Promise<string> {
    const provider = host.findProvider(ctx.query.provider);
    if (!provider?.backchannelLogout) {
      throw new NotFoundError();
    }

    ctx.reply.setHeader("cache-control", "no-store");

    const registry = this.alepha.inject(BackchannelLogoutRegistry);
    const ended = await registry.verify(provider, ctx.body.logout_token);
    if (!ended) {
      throw new BadRequestError("Invalid logout token");
    }

    await registry.record(provider.name, ended);
    ctx.reply.status = 200;
    return "";
  }

  /**
   * Revoke a session's tokens at the provider (RFC 7009), when discovery
   * advertises a revocation endpoint.
   */
  protected async revokeTokens(
    oauth: OAuthClientConfiguration,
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
      await tokenRevocation(oauth as Configuration, token, {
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
}
