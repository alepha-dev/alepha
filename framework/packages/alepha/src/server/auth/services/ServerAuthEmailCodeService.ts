import { $inject, z } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  InvalidCredentialsError,
  type IssuerPrimitive,
  SecurityProvider,
} from "alepha/security";
import { BadRequestError, NotFoundError } from "alepha/server";
import { $cookie, type Cookies } from "alepha/server/cookies";
import { ServerLinksProvider } from "alepha/server/links";

import { ProfileRequiredError } from "../errors/ProfileRequiredError.ts";
import type {
  AuthPrimitive,
  WithCodeSignInFn,
  WithSecondFactorFn,
} from "../primitives/$auth.ts";
import type { Tokens } from "../schemas/tokensSchema.ts";
import { ServerAuthMfaService } from "./ServerAuthMfaService.ts";

// ---------------------------------------------------------------------------------------------------------------------

export interface ServerAuthEmailCodeHost {
  findProvider: (
    opts: string | { provider: string; realm?: string },
  ) => AuthPrimitive | undefined;
  setTokens: (
    tokens: Tokens,
    cookies?: Cookies,
    options?: { keepSession?: boolean },
  ) => Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Email-first sign-in discovery and passwordless email-code sign-in/sign-up
 * flows for {@link ServerAuthProvider}.
 */
export class ServerAuthEmailCodeService {
  /**
   * How long a code's proof of an address waits for the profile step of a
   * sign-up, in seconds.
   */
  protected readonly codeProofLifetime = 600;

  /**
   * How long an attempt outlives its code, in seconds: a mail read late
   * finds its code expired, and Resend must still send the next one without
   * asking the address again. Only the attempt lives on, never the code.
   */
  protected readonly codeResendGrace = 1800;

  protected readonly log = $logger();
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly cryptoProvider = $inject(CryptoProvider);
  protected readonly securityProvider = $inject(SecurityProvider);
  protected readonly serverLinksProvider = $inject(ServerLinksProvider);
  protected readonly mfa = $inject(ServerAuthMfaService);

  /**
   * A started sign-in by email code, held by the browser between the send
   * and the verify: signed, encrypted, `httpOnly`, outliving the code by
   * {@link codeResendGrace}.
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
      provenAt: z.number().optional(),
    }),
  });

  /**
   * Handle `POST /_auth/start`.
   */
  public async start(
    host: Pick<ServerAuthEmailCodeHost, "findProvider">,
    ctx: {
      query: { realm?: string };
      body: { identifier: string; captchaToken?: string };
      url: URL;
      cookies: Cookies;
      ip?: string;
    },
  ) {
    const identifier = ctx.body.identifier.trim();
    const issuer = this.codeIssuer(host, ctx.query.realm);
    if (!issuer.startSignIn) {
      throw new NotFoundError("Sign-in is not available");
    }
    const previous = this.codeAttempt.get({ cookies: ctx.cookies });
    const client =
      previous?.client &&
      previous.email === identifier.toLowerCase() &&
      (previous.realm ?? undefined) === (ctx.query.realm ?? undefined)
        ? previous.client
        : await this.codeClient(ctx.ip);
    const started = await issuer.startSignIn(identifier, {
      url: ctx.url,
      captchaToken: ctx.body.captchaToken,
      client,
    });
    if (
      started.next === "code" &&
      started.email &&
      started.codeExpiration !== undefined &&
      started.cooldown !== undefined
    ) {
      this.setCodeAttempt(
        { email: started.email, realm: ctx.query.realm, client },
        {
          codeExpiration: started.codeExpiration,
          cooldown: started.cooldown,
        },
        ctx.cookies,
      );
    }
    return {
      next: started.next,
      others: started.others,
      sentTo: started.sentTo,
      codeExpiration: started.codeExpiration,
      cooldown: started.cooldown,
    };
  }

  /**
   * Handle `POST /_auth/code`.
   */
  public async codeSend(
    host: Pick<ServerAuthEmailCodeHost, "findProvider">,
    ctx: {
      query: { realm?: string };
      body: { email: string; captchaToken?: string };
      url: URL;
      cookies: Cookies;
      ip?: string;
    },
  ) {
    const email = ctx.body.email.trim().toLowerCase();
    const issuer = this.codeIssuer(host, ctx.query.realm);
    const previous = this.codeAttempt.get({ cookies: ctx.cookies });
    const client =
      previous?.client &&
      previous.email === email &&
      (previous.realm ?? undefined) === (ctx.query.realm ?? undefined)
        ? previous.client
        : await this.codeClient(ctx.ip);
    const started = await issuer.startCodeSignIn!(email, {
      url: ctx.url,
      captchaToken: ctx.body.captchaToken,
      client,
    });
    this.setCodeAttempt(
      { email, realm: ctx.query.realm, client },
      started,
      ctx.cookies,
    );
    return started;
  }

  /**
   * Handle `POST /_auth/code/resend`.
   */
  public async codeResend(
    host: Pick<ServerAuthEmailCodeHost, "findProvider">,
    ctx: {
      query: { realm?: string };
      url: URL;
      cookies: Cookies;
    },
  ) {
    const attempt = this.codeAttempt.get({ cookies: ctx.cookies });
    if (
      !attempt ||
      (attempt.realm ?? undefined) !== (ctx.query.realm ?? undefined)
    ) {
      throw new BadRequestError("Ask for a sign-in code first");
    }
    const issuer = this.codeIssuer(host, ctx.query.realm);
    const started = await issuer.startCodeSignIn!(attempt.email, {
      url: ctx.url,
      resend: true,
      client: attempt.client,
    });
    this.setCodeAttempt(attempt, started, ctx.cookies);
    return started;
  }

  /**
   * Handle `POST /_auth/code/verify`.
   */
  public async codeVerify(
    host: ServerAuthEmailCodeHost,
    ctx: {
      query: { realm?: string };
      body: { code: string };
      url: URL;
      cookies: Cookies;
    },
  ) {
    const attempt = this.codeAttempt.get({ cookies: ctx.cookies });
    if (
      !attempt ||
      (attempt.realm ?? undefined) !== (ctx.query.realm ?? undefined)
    ) {
      this.log.debug("Code sign-in without a started attempt");
      throw new InvalidCredentialsError();
    }
    const issuer = this.codeIssuer(host, ctx.query.realm);

    const verified = await issuer.verifyCodeSignIn!(
      attempt.email,
      ctx.body.code,
      {
        url: ctx.url,
        client: attempt.client,
      },
    );
    if ("pending" in verified) {
      this.codeAttempt.set(
        {
          email: attempt.email,
          realm: attempt.realm,
          client: attempt.client,
          provenAt: this.dateTimeProvider.now().unix(),
        },
        { cookies: ctx.cookies, ttl: [this.codeProofLifetime, "seconds"] },
      );
      throw new ProfileRequiredError({
        email: attempt.email,
        fields: verified.fields,
      });
    }
    const user = verified;
    this.codeAttempt.del({ cookies: ctx.cookies });

    const provider = "code";
    const methods = (await this.mfa.secondFactorMethods(issuer, user)).filter(
      (method) => method !== "emailCode",
    );
    if (methods.length > 0) {
      throw await this.mfa.challengeSecondFactor({
        issuer,
        user,
        methods,
        provider,
        realm: ctx.query.realm,
        url: ctx.url,
      });
    }

    const tokens = {
      provider,
      realm: ctx.query.realm,
      ...(await issuer.createToken(user)),
    };
    await host.setTokens(tokens, ctx.cookies);
    const api = await this.serverLinksProvider.getUserApiLinks({ user });
    return { ...tokens, user, api };
  }

  /**
   * Handle `POST /_auth/code/complete`.
   */
  public async codeComplete(
    host: ServerAuthEmailCodeHost,
    ctx: {
      query: { realm?: string };
      body: { username?: string; firstName?: string; lastName?: string };
      url: URL;
      cookies: Cookies;
    },
  ) {
    const attempt = this.codeAttempt.get({ cookies: ctx.cookies });
    const now = this.dateTimeProvider.now().unix();
    if (
      !attempt?.provenAt ||
      now - attempt.provenAt > this.codeProofLifetime ||
      (attempt.realm ?? undefined) !== (ctx.query.realm ?? undefined)
    ) {
      this.log.debug("Code sign-up completed without a fresh proof");
      throw new InvalidCredentialsError();
    }
    const issuer = this.codeIssuer(host, ctx.query.realm);
    if (!issuer.completeCodeSignUp) {
      throw new NotFoundError("Sign-up by email code is not available");
    }
    const user = await issuer.completeCodeSignUp(attempt.email, ctx.body, {
      url: ctx.url,
    });
    this.codeAttempt.del({ cookies: ctx.cookies });

    const provider = "code";
    const methods = (await this.mfa.secondFactorMethods(issuer, user)).filter(
      (method) => method !== "emailCode",
    );
    if (methods.length > 0) {
      throw await this.mfa.challengeSecondFactor({
        issuer,
        user,
        methods,
        provider,
        realm: ctx.query.realm,
        url: ctx.url,
      });
    }

    const tokens = {
      provider,
      realm: ctx.query.realm,
      ...(await issuer.createToken(user)),
    };
    await host.setTokens(tokens, ctx.cookies);
    const api = await this.serverLinksProvider.getUserApiLinks({ user });
    return { ...tokens, user, api };
  }

  protected async codeClient(ip: string | undefined): Promise<string> {
    const mac = await this.cryptoProvider.hmac(
      `code-client:${ip ?? "unknown"}`,
      this.securityProvider.secretKey,
    );
    return `ip-${mac.replace(/[^A-Za-z0-9]/g, "").slice(0, 24)}`;
  }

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
          Math.max(started.codeExpiration, started.cooldown) +
            this.codeResendGrace,
          "seconds",
        ],
      },
    );
  }

  protected codeIssuer(
    host: Pick<ServerAuthEmailCodeHost, "findProvider">,
    realm?: string,
  ): IssuerPrimitive & WithCodeSignInFn & WithSecondFactorFn {
    const provider = host.findProvider({ provider: "code", realm });
    const issuer = provider?.issuer as
      | (IssuerPrimitive & WithCodeSignInFn & WithSecondFactorFn)
      | undefined;
    if (!issuer?.startCodeSignIn || !issuer.verifyCodeSignIn) {
      throw new NotFoundError("Sign-in by email code is not available");
    }
    return issuer;
  }
}
