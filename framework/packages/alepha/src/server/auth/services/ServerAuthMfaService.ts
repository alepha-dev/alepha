import { $inject, z } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import {
  InvalidCredentialsError,
  type IssuerPrimitive,
  SecurityError,
  SecurityProvider,
  type UserAccount,
} from "alepha/security";
import { $cookie, type Cookies } from "alepha/server/cookies";
import { ServerLinksProvider } from "alepha/server/links";

import { MfaRequiredError } from "../errors/MfaRequiredError.ts";
import type {
  AuthPrimitive,
  WithPasskeyFn,
  WithSecondFactorFn,
} from "../primitives/$auth.ts";
import type { MfaChallengePayload } from "../providers/ServerAuthProvider.ts";
import type { SecondFactorMethod } from "../schemas/secondFactorMethodSchema.ts";
import type { Tokens } from "../schemas/tokensSchema.ts";

// ---------------------------------------------------------------------------------------------------------------------

export interface ServerAuthMfaHost {
  provider: (
    opts: string | { provider: string; realm?: string },
  ) => AuthPrimitive;
  setTokens: (
    tokens: Tokens,
    cookies?: Cookies,
    options?: { keepSession?: boolean },
  ) => Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Second-factor (MFA) challenges, verification, resend, and trusted-device
 * cookies for {@link ServerAuthProvider}.
 */
export class ServerAuthMfaService {
  /**
   * At most this many accounts are remembered on one device: the oldest
   * entry goes first.
   */
  protected static readonly TRUSTED_DEVICES_MAX = 10;

  /**
   * How long a challenge stays usable. Long enough to fetch a code out of an
   * email, short enough that a challenge left in a log is worthless.
   */
  protected static readonly MFA_CHALLENGE_TTL_SECONDS = 300;

  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly cryptoProvider = $inject(CryptoProvider);
  protected readonly securityProvider = $inject(SecurityProvider);
  protected readonly serverLinksProvider = $inject(ServerLinksProvider);

  /**
   * The devices that confirmed an account by email code (`deviceTrust`):
   * signed, `httpOnly`, one entry per account and realm, each with its own
   * expiry.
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
   * Clear a second-factor challenge and mint the session it was standing in
   * for.
   */
  public async verifyMfa(
    host: ServerAuthMfaHost,
    body: { challenge: string; code: string },
    cookies: Cookies,
  ) {
    const challenge = await this.readChallenge(body.challenge);
    if (!challenge) {
      throw new InvalidCredentialsError();
    }

    const provider = host.provider({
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

    await host.setTokens(tokens, cookies);

    const api = await this.serverLinksProvider.getUserApiLinks({
      user: challenge.user,
    });

    return {
      ...tokens,
      user: challenge.user,
      api,
    };
  }

  /**
   * Send an out-of-band code again, for the user who did not get the first
   * one. A no-op for TOTP, whose code is generated on the user's device.
   */
  public async resendMfa(
    host: Pick<ServerAuthMfaHost, "provider">,
    body: { challenge: string },
  ) {
    const challenge = await this.readChallenge(body.challenge);
    if (!challenge) {
      throw new InvalidCredentialsError();
    }

    const provider = host.provider({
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
  }

  /**
   * Ask the issuer which second factors this user owes, tolerating an issuer
   * that does not implement the seam at all.
   */
  public async secondFactorMethods(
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
  public async challengeSecondFactor(options: {
    issuer: IssuerPrimitive;
    user: UserAccount;
    methods: SecondFactorMethod[];
    provider: string;
    realm?: string;
    url?: URL;
    deviceTrust?: number;
  }): Promise<MfaRequiredError> {
    const withSecondFactor = options.issuer as IssuerPrimitive &
      WithSecondFactorFn &
      WithPasskeyFn;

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
          ServerAuthMfaService.MFA_CHALLENGE_TTL_SECONDS,
      }),
      methods: options.methods,
      passkey,
      ...(options.deviceTrust ? { deviceTrust: true } : {}),
      sentTo: started?.sentTo,
    });
  }

  /**
   * Whether this device confirmed this account, in this realm, and the
   * confirmation still holds.
   */
  public isTrustedDevice(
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
  public trustDevice(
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
    ].slice(-ServerAuthMfaService.TRUSTED_DEVICES_MAX);
    this.trustedDevices.set({ devices }, { cookies });
  }

  /**
   * Sign a stateless challenge payload.
   */
  public async signChallenge(payload: MfaChallengePayload): Promise<string> {
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${encoded}.${await this.cryptoProvider.hmac(encoded, this.securityProvider.secretKey)}`;
  }

  /**
   * Verify and decode a challenge, or return undefined for anything that is
   * forged, malformed or expired.
   */
  public async readChallenge(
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
}
