import { $inject, Alepha, AlephaError } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $logger } from "alepha/logger";
import { ReactAuth, ReactAuthTransport } from "alepha/react/auth";
import { ReactBrowserProvider } from "alepha/react/router";
import { HttpClient, HttpError } from "alepha/server";
import {
  alephaServerAuthRoutes,
  type IdTokenNonceResponse,
  idTokenNonceResponseSchema,
  tokenResponseSchema,
} from "alepha/server/auth";

import { CapacitorConfigProvider } from "../providers/CapacitorConfigProvider.ts";
import {
  type IdentitySheetName,
  IdentitySheetProvider,
} from "../providers/IdentitySheetProvider.ts";

export interface NativeSignInOptions {
  /**
   * The path shown once signed in. `/` by default.
   */
  redirect?: string;
  realm?: string;
}

/**
 * Sign in to a native app with an Apple or Google account of the phone,
 * without leaving the app.
 *
 * 1. The server gives a nonce, good for one sign-in.
 * 2. The phone's sheet ({@link IdentitySheetProvider}) answers an ID token
 *    that holds the nonce's SHA-256.
 * 3. The server checks the token against the provider's keys and answers an
 *    ordinary session, which `NativeSession` keeps, refreshes and signs out
 *    like one opened with a password. The account is the one the same
 *    provider gives in a browser.
 *
 * A sheet may be missing: an Android phone without Google services, a server
 * that does not take native tokens. {@link available} says which to offer, and
 * {@link NativeBrowserSignIn} is the way in that always works.
 */
export class NativeSignIn {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly http = $inject(HttpClient);
  protected readonly config = $inject(CapacitorConfigProvider);
  protected readonly sheets = $inject(IdentitySheetProvider);

  /**
   * The providers this phone has a sheet for and the server takes, in the
   * order to offer them. None when the server cannot be asked.
   */
  public async available(
    options: { realm?: string } = {},
  ): Promise<IdentitySheetName[]> {
    const names = await this.sheets.available();
    if (names.length === 0) {
      return [];
    }
    try {
      const accepted = (await this.nonce(options.realm))?.providers ?? [];
      return names.filter((name) => accepted.includes(name));
    } catch (error) {
      this.log.warn("Could not ask which native sign-ins are accepted", error);
      return [];
    }
  }

  /**
   * Show the sheet, open the session and go to `redirect`. Resolves with what
   * came of it: `"unavailable"` when the sheet cannot be shown or the server
   * takes no such token, so that the app falls back to the browser. Rejects
   * when the server refuses the person.
   */
  public async signIn(
    provider: IdentitySheetName,
    options: NativeSignInOptions = {},
  ): Promise<"signedIn" | "cancelled" | "unavailable"> {
    const issued = await this.nonce(options.realm);
    if (!issued?.providers.includes(provider)) {
      return "unavailable";
    }
    const answer = await this.sheets.show(
      provider,
      await this.crypto.hash(issued.nonce, "sha256"),
    );
    if (typeof answer === "string") {
      return answer;
    }

    const { data } = await this.http.fetch(
      this.url(alephaServerAuthRoutes.idToken, {
        provider,
        realm: options.realm,
      }),
      {
        method: "POST",
        credentials: "omit",
        body: JSON.stringify({ ...answer, nonce: issued.nonce }),
        schema: { response: tokenResponseSchema },
      },
    );
    const { user: _user, api: _api, ...tokens } = data;
    await this.alepha.inject(ReactAuthTransport).signedIn(tokens);
    await this.alepha.inject(ReactAuth).ping();
    // Every loader ran for nobody, the layouts' included: all run again.
    await this.alepha
      .inject(ReactBrowserProvider)
      .push(options.redirect ?? "/", { force: true });
    return "signedIn";
  }

  /**
   * `undefined` from a server that takes no native token, or is older.
   */
  protected async nonce(
    realm?: string,
  ): Promise<IdTokenNonceResponse | undefined> {
    try {
      const { data } = await this.http.fetch(
        this.url(alephaServerAuthRoutes.idTokenNonce, { realm }),
        {
          credentials: "omit",
          schema: { response: idTokenNonceResponseSchema },
        },
      );
      return data;
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        return undefined;
      }
      throw error;
    }
  }

  protected url(
    path: string,
    query: Record<string, string | undefined>,
  ): string {
    const apiUrl = this.config.get()?.apiUrl;
    if (!apiUrl) {
      throw new AlephaError(
        "Signing in with a native sheet needs the shell's public config with an apiUrl: build the app with alepha capacitor.",
      );
    }
    const url = new URL(`${apiUrl}${path}`);
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(name, value);
      }
    }
    return url.toString();
  }
}
