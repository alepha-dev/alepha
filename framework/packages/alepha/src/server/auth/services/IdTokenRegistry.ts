import { $inject } from "alepha";
import { $cache } from "alepha/cache";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  CryptoProvider,
  JwtProvider,
  type KeyLoaderHolder,
  SecurityProvider,
} from "alepha/security";

import type { AuthPrimitive } from "../primitives/$auth.ts";
import type { OAuth2Profile } from "../providers/ServerAuthProvider.ts";

/**
 * Checks the ID tokens a phone's own sign-in sheet gives a native app, and
 * makes sure each opens one session at most.
 *
 * The app asks for a nonce, hands its SHA-256 to the sheet, and sends the
 * nonce back with the token. A nonce is signed with its expiry, so issuing one
 * stores nothing; the `$cache` holds only those that were used.
 *
 * Registered only when a provider takes such tokens (`oidc.nativeClientIds`):
 * a declared `$cache` becomes a KV namespace on workerd, which an app that
 * does not use this must not pay for. Its reach is the cache's: with the
 * memory cache a used nonce is known to one process, two instances need
 * `REDIS_URL`.
 */
export class IdTokenRegistry {
  protected readonly log = $logger();
  protected readonly jwt = $inject(JwtProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly security = $inject(SecurityProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * How long a nonce is good for, in seconds.
   */
  public static readonly LIFETIME = 600;

  protected readonly used = $cache<number>({
    name: "alepha.server.auth.id-token-nonce",
    ttl: [15, "minutes"],
  });

  protected readonly verifiers = new WeakMap<AuthPrimitive, KeyLoaderHolder>();

  public async issue(): Promise<string> {
    const expiry = this.dateTime.now().unix() + IdTokenRegistry.LIFETIME;
    const body = `${this.crypto.randomUUID()}.${expiry}`;
    return `${body}.${await this.sign(body)}`;
  }

  /**
   * The profile an ID token proves, and the client it was issued to.
   * `undefined` for a token that is forged, expired, already used, or issued
   * to another app or for another nonce.
   */
  public async consume(
    provider: AuthPrimitive,
    idToken: string,
    nonce: string,
  ): Promise<{ profile: OAuth2Profile; clientId: string } | undefined> {
    if (!(await this.isIssued(nonce))) {
      this.log.warn("Refused an ID token: unknown or expired nonce", {
        provider: provider.name,
      });
      return undefined;
    }

    const audience = [provider.clientId, ...provider.nativeClientIds];
    let verifier = this.verifiers.get(provider);
    if (!verifier) {
      verifier = this.jwt.createOidcKeyLoader(
        `id-token:${provider.name}`,
        () => provider,
        { audience },
      );
      this.verifiers.set(provider, verifier);
    }

    try {
      const { payload } = await this.jwt.verifyWith(verifier, idToken, {
        audience,
        requiredClaims: ["sub", "exp", "nonce"],
      });
      const expected = await this.crypto.hash(nonce, "sha256");
      if (
        typeof payload.nonce !== "string" ||
        !this.crypto.equals(expected, payload.nonce)
      ) {
        this.log.warn("Refused an ID token: issued for another nonce", {
          provider: provider.name,
        });
        return undefined;
      }
      // Last, so a token refused above does not spend the nonce. Counted
      // rather than read then written: of two at once, one is first.
      if ((await this.used.incr(expected)) !== 1) {
        this.log.warn("Refused an ID token: already used", {
          provider: provider.name,
        });
        return undefined;
      }
      const clientId = [payload.aud ?? []]
        .flat()
        .find((it) => audience.includes(it));
      return {
        profile: payload as unknown as OAuth2Profile,
        clientId: clientId ?? provider.clientId,
      };
    } catch (error) {
      this.log.warn("Refused an ID token", { provider: provider.name, error });
      return undefined;
    }
  }

  protected async isIssued(nonce: string): Promise<boolean> {
    const at = nonce.lastIndexOf(".");
    const body = nonce.slice(0, Math.max(at, 0));
    if (
      !body ||
      !this.crypto.equals(await this.sign(body), nonce.slice(at + 1))
    ) {
      return false;
    }
    return Number(body.split(".")[1]) > this.dateTime.now().unix();
  }

  protected sign(body: string): Promise<string> {
    return this.crypto.hmac(`id-token-nonce:${body}`, this.security.secretKey);
  }
}
