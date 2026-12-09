import { randomInt } from "node:crypto";

import { $inject, Alepha } from "alepha";
import {
  VerificationParameters,
  VerificationService,
} from "alepha/api/verifications";
import { CaptchaProvider } from "alepha/captcha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $rateLimit } from "alepha/rate-limit";
import { BadRequestError, HttpError, NotFoundError } from "alepha/server";
import type { CodeSignInContext, CodeSignInStart } from "alepha/server/auth";

import type { AttemptBudget } from "../interfaces/AttemptBudget.ts";
import { UserNotifications } from "../notifications/UserNotifications.ts";
import { RealmProvider } from "../providers/RealmProvider.ts";
import { MfaService } from "./MfaService.ts";
import { SessionService } from "./SessionService.ts";

/**
 * The send step of a sign-in by email code (`/_auth/code` and
 * `/_auth/code/resend`), for realms whose `signIn` lists `"code"`. The verify
 * step is `SessionService.loginWithCode`, beside the other logins.
 *
 * The answer never says whether the address has an account: a known address,
 * or an unknown one the realm would create, gets the code; any other gets a
 * mail saying there is no account here, and no code. Every branch creates the
 * verification record, so the per-address cooldown and daily cap of
 * `VerificationService` bound them all alike.
 */
export class CodeSignInService {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly realmProvider = $inject(RealmProvider);
  protected readonly sessionService = $inject(SessionService);
  protected readonly mfaService = $inject(MfaService);
  protected readonly captchaProvider = $inject(CaptchaProvider);
  protected readonly verificationService = $inject(VerificationService);
  protected readonly verificationParameters = $inject(VerificationParameters);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The verification purpose of a sign-in code, apart from the second
   * factor's and the email verification's.
   */
  public readonly purpose = "sign-in";

  /**
   * The verification purpose of the code sent to one client: the cooldown,
   * the daily cap and the wrong guesses of `VerificationService` are counted
   * per address and client, so a stranger asking codes for someone else's
   * address spends their own budget, never the owner's. A call with no
   * client (an attempt started before clients existed) keeps the bare
   * purpose.
   */
  public purposeFor(client: string | undefined): string {
    return SessionService.codeSignInPurpose(client);
  }

  /**
   * How many codes one address may be sent in a day, every client counted:
   * the per-client cap no longer bounds the mail an address receives, this
   * does. A multiple of the per-client `limitPerDay`: a client is the
   * browser's attempt cookie, started from the address it first asked from
   * (`ServerAuthProvider.codeClient`), so one network that drops its cookies
   * still counts as one client, and reaching this takes several.
   */
  public readonly addressCeilingFactor = 5;

  /**
   * Sends from one address, every send counted: the mail goes out in the
   * realm's name, so the per-address cooldown is not enough against one
   * client walking through a list of addresses. Sized from the realm's
   * `loginRateLimit` (`ipMaxAttempts` per `windowMs`).
   */
  protected readonly sendIp = $rateLimit({
    name: "code:ip",
    limit: (input: AttemptBudget) => input.max,
    window: (input: AttemptBudget) => input.windowMs,
    key: (input: AttemptBudget) => input.key,
  });

  /**
   * Send a code to this address, or the "no account here" mail, and answer
   * the same either way.
   */
  public async start(
    email: string,
    realmName: string | undefined,
    context: CodeSignInContext,
  ): Promise<CodeSignInStart> {
    const realm = this.realmProvider.getRealm(realmName);
    const settings = await realm.getSettings();

    if (!this.realmProvider.offersSignIn(settings, "code")) {
      throw new NotFoundError("Sign-in by email code is not available");
    }

    // The boot and the parameter save refuse a realm that cannot send the
    // code. A stored row that slipped past them is refused here, rather than
    // leaving the person waiting for a mail that never comes.
    try {
      this.realmProvider.assertSignInSettings(
        realm.name,
        settings,
        realm.features,
      );
    } catch (error) {
      this.log.error(
        "Sign-in by email code refused, the realm cannot send it",
        {
          realm: realm.name,
          error,
        },
      );
      throw new HttpError(
        { status: 503 },
        { message: "Sign-in by email code is temporarily unavailable" },
      );
    }

    // A resend belongs to a started attempt, whose send already passed it.
    const request = this.alepha.store.get("alepha.http.request");
    if (settings.captchaRequired === true && !context.resend) {
      if (!context.captchaToken) {
        throw new BadRequestError("Captcha verification is required");
      }
      const valid = await this.captchaProvider.verify(
        context.captchaToken,
        request?.ip,
      );
      if (!valid) {
        throw new BadRequestError("Captcha verification failed");
      }
    }

    if (request) {
      const attempt = await this.sendIp.consume({
        key: request.ip ?? "unknown",
        max: settings.loginRateLimit.ipMaxAttempts,
        windowMs: settings.loginRateLimit.windowMs,
      });
      if (attempt.reason === "store" && !attempt.allowed) {
        throw new HttpError(
          { status: 503 },
          { message: "Sign-in by email code is temporarily unavailable" },
        );
      }
      if (!attempt.allowed) {
        this.log.warn("Sign-in code rate limit exceeded", { ip: request.ip });
        throw new HttpError(
          { status: 429 },
          { message: "Too many sign-in codes asked for, try again later" },
        );
      }
    }

    const user = await this.sessionService.users(realmName).findOne({
      // Case-insensitive: an account registered by password or OAuth keeps
      // its address as typed, and the code's is lowercased.
      where: { realm: { eq: realm.name }, email: { eqInsensitive: email } },
    });
    // The code proves the mailbox before any account is created, so an
    // `adminEmails` address counts as proven here.
    const sendCode = user
      ? user.enabled
      : await this.sessionService.mayCreateAccount(
          {
            email,
            adminProven: true,
            preAuthorization: { method: "code" },
          },
          realmName,
        );

    const entry = {
      type: "code" as const,
      target: email,
      purpose: this.purposeFor(context.client),
    };
    let verification: Awaited<
      ReturnType<VerificationService["createVerification"]>
    >;
    try {
      await this.assertAddressCeiling(email);
      verification = await this.verificationService.createVerification(entry);
    } catch (error) {
      // On cooldown, or past the daily cap (both a `BadRequestError`): the
      // code already sent stays the one to type, and the answer has the
      // same shape as a send. Anything else is a failure, not a send.
      if (!(error instanceof BadRequestError)) {
        throw error;
      }
      this.log.debug("Sign-in code not sent again", { error });
      return this.pending(email, entry);
    }

    const notifications = this.alepha.inject(UserNotifications);
    const appName = settings.displayName || undefined;
    if (sendCode) {
      await notifications.signInCode.push({
        contact: email,
        variables: {
          email,
          code: verification.token,
          expiresInMinutes: Math.floor(verification.codeExpiration / 60),
          appName,
        },
        inline: true,
      });
    } else if (!user) {
      await notifications.signInNoAccount.push({
        contact: email,
        variables: { email, appName },
        inline: true,
      });
    } else {
      // A disabled account gets nothing: a code would not sign it in, and
      // "no account here" would be false. It waits as long as a send would,
      // so its answer time does not tell it apart.
      await this.randomDelay();
    }

    return {
      sentTo: this.mfaService.maskEmail(email),
      codeExpiration: verification.codeExpiration,
      cooldown: verification.verificationCooldown,
    };
  }

  /**
   * Refuse a send once this address had {@link addressCeilingFactor} times
   * the daily cap today, whichever clients asked: the same
   * `BadRequestError` as the per-client cap, answered like it.
   */
  protected async assertAddressCeiling(email: string): Promise<void> {
    const ceiling =
      this.verificationParameters.get("code").limitPerDay *
      this.addressCeilingFactor;
    const sent = await this.verificationService.countToday({
      type: "code",
      target: email,
      purposePrefix: this.purpose,
    });
    if (sent >= ceiling) {
      this.log.warn("Sign-in codes ceiling reached for an address", {
        ceiling,
      });
      throw new BadRequestError(
        `Maximum number of sign-in codes per day reached (${ceiling})`,
      );
    }
  }

  /**
   * Random delay (50-200 ms), as the password login waits: the branch that
   * sends nothing must not answer faster than the ones that send a mail.
   */
  protected randomDelay(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, randomInt(50, 201)));
  }

  /**
   * The answer for a send that sent nothing: what is left of the latest
   * code's life and of its cooldown.
   */
  protected async pending(
    email: string,
    entry: { type: "code"; target: string; purpose: string },
  ): Promise<CodeSignInStart> {
    const settings = this.verificationParameters.get("code");
    const [latest] = await this.verificationService.findRecentsByEntry(entry);
    const age = latest
      ? this.dateTime.now().unix() - this.dateTime.of(latest.createdAt).unix()
      : 0;
    return {
      sentTo: this.mfaService.maskEmail(email),
      codeExpiration: Math.max(0, settings.codeExpiration - age),
      cooldown: Math.max(0, settings.verificationCooldown - age),
    };
  }
}
