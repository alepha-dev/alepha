import { $inject, z } from "alepha";
import { $logger } from "alepha/logger";
import type {
  AuthenticationResponseJson,
  IssuerPrimitive,
  UserAccount,
} from "alepha/security";
import { $cookie, type Cookies } from "alepha/server/cookies";
import { ServerLinksProvider } from "alepha/server/links";

import { InvalidPasskeyError } from "../errors/InvalidPasskeyError.ts";
import type {
  AuthPrimitive,
  WithPasskeyFn,
  WithSecondFactorFn,
} from "../primitives/$auth.ts";
import type { Tokens } from "../schemas/tokensSchema.ts";
import { ServerAuthMfaService } from "./ServerAuthMfaService.ts";

// ---------------------------------------------------------------------------------------------------------------------

export interface ServerAuthPasskeyHost {
  findProvider: (
    opts: string | { provider: string; realm?: string },
  ) => AuthPrimitive | undefined;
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
 * Passkey sign-in options, assertion verification, and passkey second-factor
 * clearance for {@link ServerAuthProvider}.
 */
export class ServerAuthPasskeyService {
  protected readonly log = $logger();
  protected readonly serverLinksProvider = $inject(ServerLinksProvider);
  protected readonly mfa = $inject(ServerAuthMfaService);

  /**
   * The challenge of a passkey sign-in, held by the browser between the
   * options and the verify: signed, encrypted, `httpOnly`, five minutes.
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
   * Handle `POST /_auth/passkey/options`.
   */
  public async passkeyOptions(
    host: Pick<ServerAuthPasskeyHost, "findProvider">,
    ctx: {
      query: { realm?: string };
      body: { challenge?: string };
      url: URL;
      cookies: Cookies;
    },
  ) {
    const pending = ctx.body.challenge
      ? await this.mfa.readChallenge(ctx.body.challenge)
      : undefined;
    if (ctx.body.challenge && !pending) {
      throw new InvalidPasskeyError();
    }
    const realm = pending ? pending.realm : ctx.query.realm;
    const issuer = this.passkeyIssuer(host, realm);
    let options;
    try {
      options = await issuer.passkeyOptions!({
        url: ctx.url,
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
      { cookies: ctx.cookies },
    );
    return options;
  }

  /**
   * Handle `POST /_auth/passkey/verify`.
   */
  public async passkeyVerify(
    host: ServerAuthPasskeyHost,
    ctx: {
      query: { realm?: string };
      body: {
        credential: AuthenticationResponseJson;
        challenge?: string;
      };
      url: URL;
      cookies: Cookies;
    },
  ) {
    const stored = this.passkeyChallenge.get({ cookies: ctx.cookies });
    if (stored) {
      this.passkeyChallenge.del({ cookies: ctx.cookies });
    }
    if (!stored) {
      this.log.debug("Passkey sign-in without its challenge");
      throw new InvalidPasskeyError();
    }
    if (stored.userId) {
      return this.clearSecondFactorWithPasskey(
        host,
        { ...stored, userId: stored.userId },
        ctx.body,
        ctx.url,
        ctx.cookies,
      );
    }
    if ((stored.realm ?? undefined) !== (ctx.query.realm ?? undefined)) {
      throw new InvalidPasskeyError();
    }
    const issuer = this.passkeyIssuer(host, ctx.query.realm);

    let result: { user: UserAccount; userVerified: boolean };
    try {
      result = await issuer.verifyPasskey!(ctx.body.credential, {
        url: ctx.url,
        challenge: stored.challenge,
      });
    } catch (error) {
      this.log.debug("Passkey sign-in refused", error);
      throw new InvalidPasskeyError();
    }

    const provider = "passkey";
    if (!result.userVerified) {
      const methods = await this.mfa.secondFactorMethods(issuer, result.user);
      if (methods.length > 0) {
        throw await this.mfa.challengeSecondFactor({
          issuer,
          user: result.user,
          methods,
          provider,
          realm: ctx.query.realm,
          url: ctx.url,
        });
      }
    }

    const tokens = {
      provider,
      realm: ctx.query.realm,
      ...(await issuer.createToken(result.user)),
    };
    await host.setTokens(tokens, ctx.cookies);
    const api = await this.serverLinksProvider.getUserApiLinks({
      user: result.user,
    });
    return { ...tokens, user: result.user, api };
  }

  protected async clearSecondFactorWithPasskey(
    host: ServerAuthPasskeyHost,
    stored: { challenge: string; userId: string; realm?: string },
    body: {
      credential: AuthenticationResponseJson;
      challenge?: string;
    },
    url: URL,
    cookies: Cookies,
  ) {
    const pending = body.challenge
      ? await this.mfa.readChallenge(body.challenge)
      : undefined;
    if (
      !pending ||
      pending.sub !== stored.userId ||
      (pending.realm ?? undefined) !== (stored.realm ?? undefined)
    ) {
      throw new InvalidPasskeyError();
    }
    const issuer = this.passkeyIssuer(host, pending.realm);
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

    const provider = host.provider({
      provider: pending.provider,
      realm: pending.realm,
    });
    const tokens = {
      provider: pending.provider,
      realm: pending.realm,
      ...(await provider.issuer!.createToken(pending.user)),
    };
    await host.setTokens(tokens, cookies);
    const api = await this.serverLinksProvider.getUserApiLinks({
      user: pending.user,
    });
    return { ...tokens, user: pending.user, api };
  }

  protected passkeyIssuer(
    host: Pick<ServerAuthPasskeyHost, "findProvider">,
    realm?: string,
  ): IssuerPrimitive & WithPasskeyFn & WithSecondFactorFn {
    const provider = host.findProvider({ provider: "passkey", realm });
    const issuer = provider?.issuer as
      | (IssuerPrimitive & WithPasskeyFn & WithSecondFactorFn)
      | undefined;
    if (!issuer?.passkeyOptions || !issuer.verifyPasskey) {
      throw new InvalidPasskeyError();
    }
    return issuer;
  }
}
