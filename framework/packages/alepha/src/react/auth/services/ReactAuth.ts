import { $hook, $inject, Alepha, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { ReactBrowserProvider, Redirection } from "alepha/react/router";
import {
  type AuthenticationOptionsJson,
  authenticationOptionsJsonSchema,
  currentUserAtom,
  type UserAccountToken,
} from "alepha/security";
import { HttpClient } from "alepha/server";
import {
  alephaServerAuthRoutes,
  type CodeSignInResponse,
  codeSignInResponseSchema,
  mfaResendResponseSchema,
  type SignInStartResponse,
  signInStartResponseSchema,
  type TokenResponse,
  type Tokens,
  tokenResponseSchema,
  userinfoResponseSchema,
} from "alepha/server/auth";
import { LinkProvider } from "alepha/server/links";

import { PasskeyClient } from "./PasskeyClient.ts";
import { ReactAuthTransport } from "./ReactAuthTransport.ts";

/**
 * Browser, SSR friendly, service to handle authentication.
 */
export class ReactAuth {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly httpClient = $inject(HttpClient);
  protected readonly linkProvider = $inject(LinkProvider);
  protected readonly transport = $inject(ReactAuthTransport);
  protected readonly passkeys = $inject(PasskeyClient);

  protected readonly onBeginTransition = $hook({
    on: "react:transition:begin",
    handler: async (event) => {
      if (this.alepha.isBrowser()) {
        Object.defineProperty(event.state, "user", {
          get: () => this.user,
        });
      }
    },
  });

  protected readonly onFetchRequest = $hook({
    on: "client:request:before",
    handler: async ({ request }) => {
      if (this.alepha.isBrowser() && this.user && this.transport.cookies) {
        // ensure cookies are sent with requests and refresh-able. Never for a
        // transport without cookies: a cross-origin request asking for
        // credentials needs a CORS grant a Bearer API does not give.
        request.credentials ??= "include";
      }
    },
  });

  /**
   * Get the current authenticated user.
   *
   * Reads `currentUserAtom` from the store.
   */
  public get user(): UserAccountToken | undefined {
    return this.alepha.store.get(currentUserAtom) as
      | UserAccountToken
      | undefined;
  }

  public async ping() {
    const { data } = await this.httpClient.fetch(
      this.transport.url(alephaServerAuthRoutes.userinfo),
      {
        ...(await this.transport.request({ authenticated: true })),
        schema: { response: userinfoResponseSchema },
      },
    );

    this.alepha.store.set("alepha.server.request.apiLinks", data.api);
    this.alepha.store.set(currentUserAtom, data.user);

    return data.user;
  }

  public can(action: string): boolean {
    if (!this.user) {
      return false;
    }

    return this.linkProvider.can(action);
  }

  public async login(
    provider: string,
    options: {
      hostname?: string;
      username?: string;
      password?: string;
      redirect?: string;
      realm?: string;
      [extra: string]: any;
    },
  ): Promise<Tokens> {
    const realmParam = options.realm
      ? `&realm=${encodeURIComponent(options.realm)}`
      : "";
    const providerParam = encodeURIComponent(provider);

    if (options.username || options.password) {
      const { data } = await this.httpClient.fetch(
        `${this.authUrl(alephaServerAuthRoutes.token, options.hostname)}?provider=${providerParam}${realmParam}`,
        {
          method: "POST",
          ...(await this.transport.request({ authenticated: false })),
          body: JSON.stringify({
            username: options.username,
            password: options.password,
          }),
          schema: { response: tokenResponseSchema },
        },
      );

      await this.signedIn(data);

      return data;
    }

    if (!this.transport.cookies) {
      throw new AlephaError(
        `Sign-in with "${provider}" opens a browser and returns through a redirect, which this app's auth transport does not support yet. Sign in with a password.`,
      );
    }

    if (this.alepha.isBrowser()) {
      const browser = this.alepha.inject(ReactBrowserProvider);
      const redirect =
        options.redirect ||
        (browser.transitioning
          ? window.location.origin + browser.transitioning.to
          : window.location.href);

      const href = `${window.location.origin}${alephaServerAuthRoutes.login}?provider=${providerParam}${realmParam}&redirect_uri=${encodeURIComponent(redirect)}`;

      if (browser.transitioning) {
        throw new Redirection({ redirect: href });
      } else {
        window.location.href = href;
        return {} as Tokens;
      }
    }

    throw new Redirection({
      redirect: `${alephaServerAuthRoutes.login}?provider=${providerParam}${realmParam}&redirect_uri=${encodeURIComponent(options.redirect || "/")}`,
    });
  }

  /**
   * Finish a sign-in that was interrupted by a second-factor challenge.
   *
   * Takes the challenge that {@link ReactAuth.login} refused with, plus the
   * code the user produced, and mints the real session.
   */
  public async loginMfa(
    challenge: string,
    code: string,
    options: { hostname?: string } = {},
  ): Promise<Tokens> {
    const { data } = await this.httpClient.fetch(
      this.authUrl(alephaServerAuthRoutes.mfa, options.hostname),
      {
        method: "POST",
        ...(await this.transport.request({ authenticated: false })),
        body: JSON.stringify({ challenge, code }),
        schema: { response: tokenResponseSchema },
      },
    );

    await this.signedIn(data);

    return data;
  }

  /**
   * Sign in with a passkey: the options from `/_auth/passkey/options`, the
   * browser's ceremony through {@link PasskeyClient}, then
   * `/_auth/passkey/verify`, and the session is set exactly as a password
   * login sets it.
   *
   * With `challenge` (the `data.challenge` of an `MfaRequiredError`), the
   * passkey clears that pending second factor instead. `mediation` and
   * `signal` run it as browser autofill (`"conditional"`).
   *
   * Resolves `undefined` when the user dismissed the prompt: a quiet
   * outcome, not an error. A refusal by the server rejects, as a wrong
   * password does.
   */
  public async loginPasskey(
    options: {
      challenge?: string;
      mediation?: CredentialMediationRequirement;
      signal?: AbortSignal;
      realm?: string;
      hostname?: string;
    } = {},
  ): Promise<Tokens | undefined> {
    const query = options.realm
      ? `?realm=${encodeURIComponent(options.realm)}`
      : "";
    const begun = await this.httpClient.fetch(
      this.authUrl(
        `${alephaServerAuthRoutes.passkeyOptions}${query}`,
        options.hostname,
      ),
      {
        method: "POST",
        ...(await this.transport.request({ authenticated: false })),
        body: JSON.stringify(
          options.challenge ? { challenge: options.challenge } : {},
        ),
        schema: { response: authenticationOptionsJsonSchema },
      },
    );

    const ceremony = await this.passkeys.get(
      begun.data as AuthenticationOptionsJson,
      { mediation: options.mediation, signal: options.signal },
    );
    if (!ceremony.ok) {
      if (ceremony.reason === "cancelled") {
        return undefined;
      }
      throw (
        ceremony.error ??
        new AlephaError("This browser cannot sign in with a passkey")
      );
    }

    const transport = await this.transport.request({ authenticated: false });
    const { data } = await this.httpClient.fetch(
      this.authUrl(
        `${alephaServerAuthRoutes.passkeyVerify}${query}`,
        options.hostname,
      ),
      {
        method: "POST",
        ...transport,
        // Outside a browser nothing keeps the challenge cookie between the
        // two calls, so it is handed back by hand. A browser sends it itself.
        ...(this.alepha.isBrowser()
          ? {}
          : {
              headers: {
                ...(transport as { headers?: Record<string, string> }).headers,
                cookie: begun.headers
                  .getSetCookie()
                  .map((it) => it.split(";")[0])
                  .join("; "),
              },
            }),
        body: JSON.stringify({
          credential: ceremony.value,
          ...(options.challenge ? { challenge: options.challenge } : {}),
        }),
        schema: { response: tokenResponseSchema },
      },
    );

    await this.signedIn(data);
    return data;
  }

  /**
   * The first step of the email-first sign-in page: the identifier typed
   * (an email, or a username or phone number where the realm's login takes
   * them), answered with what comes next. When it is the code, the server
   * sent it by this same call and holds the attempt in an `httpOnly`
   * cookie, as {@link sendSignInCode} does. The captcha token is checked
   * only when a code is sent.
   */
  public async startSignIn(
    identifier: string,
    options: { captchaToken?: string; realm?: string; hostname?: string } = {},
  ): Promise<SignInStartResponse> {
    const { data } = await this.httpClient.fetch(
      this.authUrl(
        `${alephaServerAuthRoutes.start}${this.realmQuery(options.realm)}`,
        options.hostname,
      ),
      {
        method: "POST",
        ...(await this.transport.request({ authenticated: false })),
        body: JSON.stringify({
          identifier,
          captchaToken: options.captchaToken,
        }),
        schema: { response: signInStartResponseSchema },
      },
    );
    return data;
  }

  /**
   * Start a sign-in by email code: the server mails a code to `email` (or,
   * for an address it would not let in, a mail saying so) and answers the
   * same either way, with how long the code lives and when another may be
   * asked for. The attempt is held in an `httpOnly` cookie, so the browser
   * must keep cookies between this call and {@link loginCode}.
   */
  public async sendSignInCode(
    email: string,
    options: { captchaToken?: string; realm?: string; hostname?: string } = {},
  ): Promise<CodeSignInResponse> {
    const { data } = await this.httpClient.fetch(
      this.authUrl(
        `${alephaServerAuthRoutes.code}${this.realmQuery(options.realm)}`,
        options.hostname,
      ),
      {
        method: "POST",
        ...(await this.transport.request({ authenticated: false })),
        body: JSON.stringify({ email, captchaToken: options.captchaToken }),
        schema: { response: codeSignInResponseSchema },
      },
    );
    return data;
  }

  /**
   * Send the code of a started sign-in again: no captcha, the same answer
   * as {@link sendSignInCode}.
   */
  public async resendSignInCode(
    options: { realm?: string; hostname?: string } = {},
  ): Promise<CodeSignInResponse> {
    const { data } = await this.httpClient.fetch(
      this.authUrl(
        `${alephaServerAuthRoutes.codeResend}${this.realmQuery(options.realm)}`,
        options.hostname,
      ),
      {
        method: "POST",
        ...(await this.transport.request({ authenticated: false })),
        schema: { response: codeSignInResponseSchema },
      },
    );
    return data;
  }

  /**
   * Finish a sign-in by email code with the code the person typed, and set
   * the session exactly as a password login sets it. Rejects with an
   * `MfaRequiredError` when the account owes a TOTP, as `login` does.
   */
  public async loginCode(
    code: string,
    options: { realm?: string; hostname?: string } = {},
  ): Promise<Tokens> {
    const { data } = await this.httpClient.fetch(
      this.authUrl(
        `${alephaServerAuthRoutes.codeVerify}${this.realmQuery(options.realm)}`,
        options.hostname,
      ),
      {
        method: "POST",
        ...(await this.transport.request({ authenticated: false })),
        body: JSON.stringify({ code }),
        schema: { response: tokenResponseSchema },
      },
    );
    await this.signedIn(data);
    return data;
  }

  /**
   * Finish a sign-up by email code on a realm that asks for more than the
   * email: {@link loginCode} rejected with a `ProfileRequiredError` naming
   * the fields, and this sends them (or nothing, to skip optional names).
   * The account is created and the session set as {@link loginCode} sets
   * it. Rejects with a 409 for a taken username, a 400 for one the realm
   * refuses, and a 401 once the proof of the code has expired.
   */
  public async completeCodeSignUp(
    profile: { username?: string; firstName?: string; lastName?: string },
    options: { realm?: string; hostname?: string } = {},
  ): Promise<Tokens> {
    const { data } = await this.httpClient.fetch(
      this.authUrl(
        `${alephaServerAuthRoutes.codeComplete}${this.realmQuery(options.realm)}`,
        options.hostname,
      ),
      {
        method: "POST",
        ...(await this.transport.request({ authenticated: false })),
        body: JSON.stringify(profile),
        schema: { response: tokenResponseSchema },
      },
    );
    await this.signedIn(data);
    return data;
  }

  /**
   * `?realm=<name>` for a named realm, nothing otherwise.
   */
  protected realmQuery(realm?: string): string {
    return realm ? `?realm=${encodeURIComponent(realm)}` : "";
  }

  /**
   * Ask for another copy of an out-of-band code. A no-op for TOTP, whose
   * code never left the user's device in the first place.
   */
  public async resendMfaCode(
    challenge: string,
    options: { hostname?: string } = {},
  ): Promise<{ sentTo?: string }> {
    const { data } = await this.httpClient.fetch(
      this.authUrl(alephaServerAuthRoutes.mfaResend, options.hostname),
      {
        method: "POST",
        ...(await this.transport.request({ authenticated: false })),
        body: JSON.stringify({ challenge }),
        schema: {
          response: mfaResendResponseSchema,
        },
      },
    );

    return data;
  }

  /**
   * The URL of an auth route: under an explicit `hostname` when the caller
   * names one, else wherever the transport says.
   */
  protected authUrl(path: string, hostname?: string): string {
    return hostname ? `${hostname}${path}` : this.transport.url(path);
  }

  /**
   * A sign-in succeeded: hand the tokens to the transport first, then expose
   * the user. A cookie session is complete as the response says. A token
   * session is validated through `userinfo`, which is also the only answer
   * that carries the user's `sessionId`.
   */
  protected async signedIn(data: TokenResponse): Promise<void> {
    await this.transport.signedIn(data);

    if (this.transport.cookies) {
      this.alepha.store.set("alepha.server.request.apiLinks", data.api);
      this.alepha.store.set(currentUserAtom, data.user);
      return;
    }

    await this.ping();
  }

  public async logout(): Promise<void> {
    await this.alepha.events.emit("react:auth:logout:before", {});
    if (await this.transport.signOut()) {
      return;
    }

    const form = document.createElement("form");
    form.method = "POST";
    form.action = `${alephaServerAuthRoutes.logout}?post_logout_redirect_uri=${encodeURIComponent(window.location.origin)}`;
    form.style.display = "none";
    document.body.appendChild(form);
    form.submit();
  }
}
