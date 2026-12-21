import { $hook, $inject, Alepha, AlephaError } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { ReactAuth, ReactAuthTransport } from "alepha/react/auth";
import { HttpClient } from "alepha/server";

import { CapacitorConfigProvider } from "../providers/CapacitorConfigProvider.ts";
import { DeepLinkProvider } from "../providers/DeepLinkProvider.ts";
import { SystemBrowserProvider } from "../providers/SystemBrowserProvider.ts";
import { TokenStorageProvider } from "../providers/TokenStorageProvider.ts";
import { oauthTokenResponseSchema } from "../schemas/oauthTokenResponseSchema.ts";
import {
  type PendingBrowserSignIn,
  pendingBrowserSignInSchema,
} from "../schemas/pendingBrowserSignInSchema.ts";

export interface NativeBrowserSignInOptions {
  /**
   * The app's own client id, as the server declares it in
   * `oauthOptions.firstPartyClients`.
   */
  clientId: string;
  /**
   * The path shown once signed in. `/` by default.
   */
  redirect?: string;
  /**
   * The auth provider the session is refreshed through: any one of the realm
   * that issues Alepha sessions. `credentials` by default.
   */
  provider?: string;
  realm?: string;
}

/**
 * Sign in to a native app through the phone's own browser (RFC 8252).
 *
 * The website's sign-in page works there as it does on the web, whatever it
 * offers: a captcha, Google, a passkey. None of them works inside a WebView.
 *
 * 1. {@link signIn} opens the API's `/oauth/authorize` with a fresh PKCE
 *    challenge and state, both kept in secure storage: Android may end the
 *    app while the browser is in front.
 * 2. The user signs in there and answers the consent screen.
 * 3. The browser comes back on `<scheme>://auth/callback`. A callback nobody
 *    asked for, a late one or one with another state is refused. The code is
 *    exchanged for an ordinary session, which `NativeSession` keeps,
 *    refreshes and signs out like one opened with a password.
 *
 * Another app of the phone may claim the same scheme, so it may receive the
 * code: without the verifier, which never leaves this app, it can do nothing
 * with it.
 *
 * `capacitor:auth:browserReturned` says how it ended.
 */
export class NativeBrowserSignIn {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly http = $inject(HttpClient);
  protected readonly config = $inject(CapacitorConfigProvider);
  protected readonly links = $inject(DeepLinkProvider);
  protected readonly browser = $inject(SystemBrowserProvider);
  protected readonly storage = $inject(TokenStorageProvider);

  /**
   * How long a sign-in may take in the browser before its callback is late.
   */
  public pendingLifetime = 30 * 60_000;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      if (this.config.isShell()) {
        this.links.authCallback = (url) => this.complete(url);
      }
    },
  });

  /**
   * Open the browser on the sign-in page. Resolves once it is open; the
   * session comes with the callback. Starting again forgets the sign-in that
   * was under way.
   */
  public async signIn(options: NativeBrowserSignInOptions): Promise<void> {
    const { apiUrl, scheme } = this.shell();
    const pending: PendingBrowserSignIn = {
      clientId: options.clientId,
      redirectUri: `${scheme}://auth/callback`,
      verifier: this.secret(),
      state: this.secret(),
      provider: options.provider ?? "credentials",
      realm: options.realm,
      redirect: options.redirect ?? "/",
      startedAt: this.dateTime.nowMillis(),
    };
    await this.storage.set(this.key(), JSON.stringify(pending));

    const url = new URL(`${apiUrl}/oauth/authorize`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", pending.clientId);
    url.searchParams.set("redirect_uri", pending.redirectUri);
    url.searchParams.set(
      "code_challenge",
      await this.challenge(pending.verifier),
    );
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", pending.state);
    await this.browser.open(url.toString());
  }

  /**
   * The browser came back. Resolves with the path to show, or with nothing
   * when the user refused.
   */
  protected async complete(url: URL): Promise<string | undefined> {
    const pending = await this.pending();
    if (!pending) {
      throw new AlephaError("A sign-in returned that this app did not start.");
    }
    if (url.searchParams.get("state") !== pending.state) {
      // The sign-in under way stays: anything on the phone can open this
      // link, and must not be able to cancel it.
      throw new AlephaError("A sign-in returned with another state.");
    }
    await this.storage.remove(this.key());
    await this.browser.close();

    const refusal = url.searchParams.get("error");
    if (refusal === "access_denied") {
      await this.returned("cancelled");
      return undefined;
    }
    try {
      const code = url.searchParams.get("code");
      if (refusal || !code) {
        throw new AlephaError(
          `The sign-in was refused: ${refusal ?? "no code"}`,
        );
      }
      await this.exchange(pending, code);
    } catch (error) {
      await this.returned("failed");
      throw error;
    }
    await this.returned("signedIn");
    return pending.redirect;
  }

  /**
   * Trade the code for a session, keep it, and read who it belongs to.
   */
  protected async exchange(
    pending: PendingBrowserSignIn,
    code: string,
  ): Promise<void> {
    const { data } = await this.http.fetch(
      `${this.shell().apiUrl}/oauth/token`,
      {
        method: "POST",
        credentials: "omit",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: pending.clientId,
          redirect_uri: pending.redirectUri,
          code_verifier: pending.verifier,
        }).toString(),
        schema: { response: oauthTokenResponseSchema },
      },
    );
    await this.alepha.inject(ReactAuthTransport).signedIn({
      ...data,
      provider: pending.provider,
      realm: pending.realm,
      issued_at: this.dateTime.now().unix(),
    });
    await this.alepha.inject(ReactAuth).ping();
  }

  /**
   * The sign-in under way, if one is and it is not too old.
   */
  protected async pending(): Promise<PendingBrowserSignIn | undefined> {
    const raw = await this.storage.get(this.key());
    if (!raw) {
      return undefined;
    }
    try {
      const pending = pendingBrowserSignInSchema.parse(JSON.parse(raw));
      const age = this.dateTime.nowMillis() - pending.startedAt;
      if (age <= this.pendingLifetime) {
        return pending;
      }
    } catch (error) {
      this.log.warn("The sign-in under way could not be read", error);
    }
    await this.storage.remove(this.key());
    return undefined;
  }

  protected async returned(
    outcome: "signedIn" | "cancelled" | "failed",
  ): Promise<void> {
    await this.alepha.events.emit("capacitor:auth:browserReturned", {
      outcome,
    });
  }

  protected shell(): { apiUrl: string; scheme: string; appId: string } {
    const config = this.config.get();
    if (!config?.apiUrl) {
      throw new AlephaError(
        "Signing in through the browser needs the shell's public config with an apiUrl: build the app with alepha capacitor.",
      );
    }
    return {
      apiUrl: config.apiUrl,
      scheme: config.scheme,
      appId: config.appId,
    };
  }

  protected key(): string {
    const { appId, apiUrl } = this.shell();
    return `alepha:sign-in:${appId}:${apiUrl}`;
  }

  /**
   * 64 hexadecimal characters: within the 43 to 128 a verifier may have.
   */
  protected secret(): string {
    return `${this.crypto.randomUUID()}${this.crypto.randomUUID()}`.replaceAll(
      "-",
      "",
    );
  }

  /**
   * The S256 challenge: the verifier's SHA-256, base64url without padding.
   */
  protected async challenge(verifier: string): Promise<string> {
    const hex = await this.crypto.hash(verifier, "sha256");
    const bytes = (hex.match(/../g) ?? []).map((it) => Number.parseInt(it, 16));
    return btoa(String.fromCharCode(...bytes))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
  }
}
