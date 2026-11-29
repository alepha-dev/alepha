import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";

import type { ServerReply } from "../helpers/ServerReply.ts";

/**
 * A username and password, as a caller sent them or as a gate expects them.
 */
export interface BasicCredential {
  username: string;
  password: string;
}

/**
 * Where a credential was read from: the standard `Authorization: Basic`
 * header, or `x-site-gate: <username>:<password>`, the header a script sends
 * when its own `Authorization` carries something else (a bearer token).
 */
export type BasicCredentialSource = "authorization" | "x-site-gate";

/**
 * The HTTP Basic credential check, shared by `$basicAuth` (`alepha/security`)
 * and the site gate (`ServerSiteGateProvider`).
 *
 * In `alepha/server`'s core rather than in `alepha/security`, because
 * `alepha/security` imports `alepha/server` and the site gate is a service of
 * `AlephaServer`: one check in one place, so the two never drift apart on how
 * a header is parsed, compared or stripped.
 *
 * - Both halves are compared in constant time, and both are always compared,
 *   so a refusal takes as long whichever half was wrong.
 * - A credential that matched is stripped from the request, so the app's own
 *   authentication never sees a header meant for a gate in front of it.
 */
export class ServerBasicAuth {
  protected readonly crypto = $inject(CryptoProvider);

  /**
   * The header name a script sends the credential in, as
   * `<username>:<password>` in clear (over TLS), when `Authorization` is taken.
   */
  public static readonly HEADER = "x-site-gate";

  /**
   * Reads the credential a request carries, `Authorization: Basic` first.
   *
   * `undefined` when there is none. The password is
   * everything after the FIRST colon, so a password may hold colons.
   */
  public read(
    headers: Record<string, string | undefined>,
  ):
    | { credential: BasicCredential; source: BasicCredentialSource }
    | undefined {
    const authorization = headers.authorization;
    if (authorization?.startsWith("Basic ")) {
      // A header that does not decode is a credential that is wrong, not
      // one that is missing: it reads as an empty one, which never matches.
      const decoded = this.decodeBase64(authorization.slice(6).trim()) ?? ":";
      return { credential: this.split(decoded), source: "authorization" };
    }
    const gate = headers[ServerBasicAuth.HEADER];
    if (gate) {
      return { credential: this.split(gate), source: "x-site-gate" };
    }
    return undefined;
  }

  /**
   * Whether `input` is `expected`, in constant time over both halves.
   */
  public matches(input: BasicCredential, expected: BasicCredential): boolean {
    const user = this.crypto.equals(input.username, expected.username) ? 1 : 0;
    const pass = this.crypto.equals(input.password, expected.password) ? 1 : 0;
    // Bitwise AND: no short-circuit, so both comparisons always run.
    return (user & pass) === 1;
  }

  /**
   * Removes a checked credential from the request headers, so nothing behind
   * the check (the app's own auth, a proxy forwarding headers) reads it.
   */
  public strip(
    headers: Record<string, string | undefined>,
    source: BasicCredentialSource,
  ): void {
    if (source === "authorization") {
      delete headers.authorization;
    } else {
      delete headers[ServerBasicAuth.HEADER];
    }
  }

  /**
   * Reads the request's credential and compares it with `expected`; strips
   * it when it matched. The one call `$basicAuth` and the site gate share.
   */
  public verify(
    headers: Record<string, string | undefined>,
    expected: BasicCredential,
  ): "missing" | "invalid" | "valid" {
    const found = this.read(headers);
    if (!found) return "missing";
    if (!this.matches(found.credential, expected)) return "invalid";
    this.strip(headers, found.source);
    return "valid";
  }

  /**
   * Asks a browser for the credential: the `WWW-Authenticate` header of a 401.
   */
  public challenge(reply: ServerReply | undefined, realm = "Secure Area") {
    reply?.setHeader(
      "WWW-Authenticate",
      `Basic realm="${realm.replace(/["\\]/g, "")}", charset="UTF-8"`,
    );
  }

  protected split(decoded: string): BasicCredential {
    const colon = decoded.indexOf(":");
    return colon === -1
      ? { username: decoded, password: "" }
      : {
          username: decoded.slice(0, colon),
          password: decoded.slice(colon + 1),
        };
  }

  /**
   * `atob` and `TextDecoder` rather than `Buffer`: the same on Node, Bun and
   * workerd, and UTF-8 credentials decode as UTF-8.
   */
  protected decodeBase64(value: string): string | undefined {
    try {
      const binary = atob(value);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return undefined;
    }
  }
}
