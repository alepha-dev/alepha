import { $inject, Alepha, AlephaError } from "alepha";
import { VerificationService } from "alepha/api/verifications";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { DbVersionMismatchError } from "alepha/orm";
import { $rateLimit } from "alepha/rate-limit";
import { SecurityProvider } from "alepha/security";
import { BadRequestError } from "alepha/server";

import type { RealmAuthSettings } from "../atoms/realmAuthSettingsAtom.ts";
import type { IdentityEntity } from "../entities/identities.ts";
import type { AttemptBudget } from "../interfaces/AttemptBudget.ts";
import { UserNotifications } from "../notifications/UserNotifications.ts";
import { RealmProvider } from "../providers/RealmProvider.ts";
import { TotpService } from "./TotpService.ts";

/**
 * The second factor a user has to clear after their password.
 *
 * `passkey` is deliberately absent: WebAuthn needs a server-issued challenge
 * of its own, so it is a third verifier with its own routes rather than a
 * member of this union. It clears a step this union raised, and raises none.
 */
export type SecondFactorMethod = "totp" | "emailCode";

/**
 * What is kept in `identities.providerData` for a TOTP enrollment.
 *
 * Everything lives in the existing JSON column so that adding a second factor
 * costs no migration, which in turn means no risk of a `DROP TABLE` cascade
 * on D1.
 */
export interface TotpIdentityData {
  /**
   * The shared secret, encrypted at rest with the application secret.
   */
  secret: string;

  /**
   * `pending` until the user proves they can produce a code. A pending
   * enrollment never gates a login.
   */
  status: "pending" | "active";

  /**
   * The last time step accepted for this identity. A step is single use, so
   * a code observed over someone's shoulder cannot be replayed inside its
   * own validity window.
   */
  lastUsedStep?: number;

  /**
   * Hashed single-use recovery codes. Plain SHA-256 without a salt is right
   * here and wrong for passwords: a code is 80 bits of server-generated
   * randomness, so there is no dictionary to attack. Codes of the earlier
   * format carry about 52 bits (ten lower-cased base64url symbols) and stay
   * valid until used or regenerated.
   */
  recoveryCodes: string[];

  activatedAt?: string;
}

/**
 * Second-factor enrollment and verification for a realm.
 *
 * Owns the "does this user need a second factor, and did they clear it"
 * question. The login route reaches this through the `realm.secondFactor`
 * seam rather than importing it, so `alepha/server/auth` stays free of any
 * dependency on `alepha/api/users`.
 */
export class MfaService {
  /**
   * Identity provider name used for the TOTP enrollment row. TOTP is not a way
   * to log in, so it is stored as an identity row rather than registered as an
   * `$auth` provider: `authenticationProviderSchema.type` only admits
   * `OAUTH2 | OIDC | CREDENTIALS`, and a login page would otherwise render a
   * nonsensical "Continue with totp" button.
   */
  public readonly totpProvider = "totp" as const;

  /**
   * Verification bucket for second-factor email codes.
   *
   * A purpose of its own so the cooldown and daily-limit windows do not
   * collide with email verification or password reset on the same address.
   */
  public readonly mfaPurpose = "mfa" as const;

  protected readonly log = $logger();
  protected readonly realmProvider = $inject(RealmProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly totp = $inject(TotpService);
  protected readonly security = $inject(SecurityProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly alepha = $inject(Alepha);
  protected readonly verificationService = $inject(VerificationService);
  /**
   * Second-factor guesses per user, limit and window from the realm's
   * `loginRateLimit` (`accountMaxAttempts`, `windowMs`). Its own counter,
   * separate from the password one. Fails closed, like the login counters.
   */
  protected readonly attempts = $rateLimit({
    name: "mfa",
    limit: (input: AttemptBudget) => input.max,
    window: (input: AttemptBudget) => input.windowMs,
    key: (input: AttemptBudget) => input.key,
  });

  /**
   * The notifications service, but only for a realm that opted into it.
   * Mirrors `CredentialService.userNotifications`.
   */
  protected userNotifications(realmName?: string) {
    const realm = this.realmProvider.getRealm(realmName);
    if (realm.features.notifications) {
      return this.alepha.inject(UserNotifications);
    }
    return undefined;
  }

  /**
   * How many recovery codes are handed out on activation. Ten is the common
   * choice, and enough that a user who prints them is unlikely to run out
   * before noticing.
   */
  protected static readonly RECOVERY_CODE_COUNT = 10;

  /**
   * The 32 symbols a recovery code is drawn from: Crockford's base 32 in
   * lower case, which leaves out `i`, `l`, `o` and `u`. A code is compared
   * lower-cased, so the alphabet holds no letter twice.
   */
  protected readonly recoveryCodeAlphabet = "0123456789abcdefghjkmnpqrstvwxyz";

  /**
   * Refuse anything that would create a TOTP enrollment on a realm that has
   * turned TOTP off.
   *
   * Only {@link methodsFor} used to read this setting, and it runs at login,
   * long after the user was told enrollment succeeded. Everything in between
   * happened: a QR was scanned, ten recovery codes were written down, and the
   * account page reported the factor as on, while the login gate never asked
   * for it. Claiming a protection that is not applied is worse than offering
   * none, so the refusal belongs at the point of enrollment.
   *
   * Deliberately not applied to {@link disableTotp} or {@link statusFor}: an
   * enrollment made before the setting changed has to stay visible and
   * removable, or the user is left with a factor they can neither see nor
   * clear.
   */
  protected async assertTotpAllowed(
    realm?: string,
  ): Promise<RealmAuthSettings> {
    const settings = await this.realmProvider.getRealm(realm).getSettings();
    if (settings.mfa.totp === "disabled") {
      throw new BadRequestError(
        "Two-factor authentication with an authenticator app is not available on this realm",
      );
    }
    // Returned rather than discarded so a caller that also needs the settings
    // does not fetch them a second time.
    return settings;
  }

  protected identities(realm?: string) {
    return this.realmProvider.identityRepository(realm);
  }

  /**
   * Which second factors this user must clear.
   *
   * An empty list means the password was enough. A pending TOTP enrollment
   * counts for nothing: the user has not yet proved they can produce a code,
   * and gating on it would lock them out of their own account.
   */
  public async methodsFor(
    userId: string,
    realm?: string,
  ): Promise<SecondFactorMethod[]> {
    const settings = await this.realmProvider.getRealm(realm).getSettings();
    const methods: SecondFactorMethod[] = [];

    if (settings.mfa.totp !== "disabled") {
      const identity = await this.findTotpIdentity(userId, realm);
      if (identity && this.dataOf(identity).status === "active") {
        methods.push(this.totpProvider);
      }
    }

    // TOTP wins when both are available: it is the stronger factor, and
    // offering the weaker one alongside it would let an attacker downgrade.
    if (methods.length === 0 && settings.mfa.emailCode !== "disabled") {
      const user = await this.realmProvider
        .userRepository(realm)
        .findById(userId);
      if (user?.email && user.emailVerified) {
        methods.push("emailCode");
      }
    }

    return methods;
  }

  /**
   * What the account page needs to render the two-factor section.
   */
  public async statusFor(
    userId: string,
    realm?: string,
  ): Promise<{
    totp: { enabled: boolean; pending: boolean; recoveryCodesLeft: number };
  }> {
    const identity = await this.findTotpIdentity(userId, realm);
    const data = identity ? this.dataOf(identity) : undefined;

    return {
      totp: {
        enabled: data?.status === "active",
        pending: data?.status === "pending",
        recoveryCodesLeft: data?.recoveryCodes.length ?? 0,
      },
    };
  }

  /**
   * Start a TOTP enrollment and return everything the user needs to scan.
   *
   * The secret is returned in clear exactly once, here. It is stored
   * encrypted, so nothing can ever show it again, which is the property that
   * makes a stolen database dump useless on its own.
   */
  public async beginTotpEnrollment(
    userId: string,
    realm?: string,
  ): Promise<{ secret: string; uri: string; qrSvg: string }> {
    const settings = await this.assertTotpAllowed(realm);

    /*
     * What the authenticator app lists the entry under, and the only branding
     * this realm ever shows the user once they leave the browser.
     *
     * `displayName` first, `realm.name` only as a fallback. The realm name is
     * an internal identifier: every single-realm application calls it
     * `default`, so using it put "default" on every phone: useless on its
     * own, and indistinguishable from the next application that does the
     * same. `displayName` is already the value shown on the auth pages, so
     * this is the same brand in both places.
     *
     * Only new enrollments are affected. An `otpauth://` URI is consumed once,
     * at scan time, so entries already on a phone keep the label they were
     * created with. Renaming those is a matter of re-enrolling.
     */
    const realmName =
      settings.displayName || this.realmProvider.getRealm(realm).name;
    const user = await this.realmProvider
      .userRepository(realm)
      .findById(userId);

    if (!user) {
      throw new BadRequestError("User not found");
    }

    const existing = await this.findTotpIdentity(userId, realm);
    if (existing && this.dataOf(existing).status === "active") {
      throw new BadRequestError(
        "Two-factor authentication is already enabled on this account",
      );
    }

    const secret = this.totp.generateSecret();
    const data: TotpIdentityData = {
      secret: await this.encryptSecret(secret),
      status: "pending",
      recoveryCodes: [],
    };

    // Restarting an abandoned enrollment replaces the pending row rather than
    // adding a second one, so a user who scanned the wrong QR can simply
    // start again.
    if (existing) {
      await this.identities(realm).updateById(existing.id, {
        providerData: data,
      });
    } else {
      await this.identities(realm).create({
        userId,
        provider: this.totpProvider,
        providerData: data,
      });
    }

    const uri = this.totp.otpauthUri({
      secret,
      account: user.email || user.username || userId,
      issuer: realmName,
    });

    return { secret, uri, qrSvg: this.totp.qrSvg(uri) };
  }

  /**
   * Finish enrollment by proving the authenticator app is in sync.
   *
   * Returns the recovery codes, in clear, exactly once. They are stored
   * hashed, so this is the only moment they can be shown.
   */
  public async activateTotp(
    userId: string,
    code: string,
    realm?: string,
  ): Promise<{ recoveryCodes: string[] }> {
    // Checked again rather than only at enrollment: the realm can be turned
    // off while a user still has the QR on screen, and activating then would
    // mint a factor the login gate is never going to ask for.
    await this.assertTotpAllowed(realm);

    const identity = await this.findTotpIdentity(userId, realm);

    if (!identity) {
      throw new BadRequestError("No pending two-factor enrollment to confirm");
    }

    const data = this.dataOf(identity);
    if (data.status === "active") {
      throw new BadRequestError(
        "Two-factor authentication is already enabled on this account",
      );
    }

    const step = this.totp.verify(await this.decryptSecret(data.secret), code);
    if (step === undefined) {
      throw new BadRequestError("That code is not valid");
    }

    const recoveryCodes = this.generateRecoveryCodes();

    await this.identities(realm).updateById(identity.id, {
      providerData: {
        ...data,
        status: "active",
        // The activation code is burned with the enrollment: without this the
        // very code just typed stays usable for its remaining window.
        lastUsedStep: step,
        recoveryCodes: await Promise.all(
          recoveryCodes.map((it) => this.crypto.hash(it)),
        ),
        activatedAt: this.dateTime.now().toISOString(),
      },
    });

    return { recoveryCodes };
  }

  /**
   * Turn TOTP off for an account, dropping the secret and every recovery
   * code with it.
   */
  public async disableTotp(userId: string, realm?: string): Promise<void> {
    const identity = await this.findTotpIdentity(userId, realm);
    if (!identity) {
      return;
    }
    await this.identities(realm).deleteById(identity.id);
  }

  /**
   * Issue fresh recovery codes, invalidating whatever the user had before.
   */
  public async regenerateRecoveryCodes(
    userId: string,
    realm?: string,
  ): Promise<{ recoveryCodes: string[] }> {
    const identity = await this.findTotpIdentity(userId, realm);
    const data = identity ? this.dataOf(identity) : undefined;

    if (!identity || !data || data.status !== "active") {
      throw new BadRequestError(
        "Two-factor authentication is not enabled on this account",
      );
    }

    const recoveryCodes = this.generateRecoveryCodes();
    await this.identities(realm).updateById(identity.id, {
      providerData: {
        ...data,
        recoveryCodes: await Promise.all(
          recoveryCodes.map((it) => this.crypto.hash(it)),
        ),
      },
    });

    return { recoveryCodes };
  }

  /**
   * Begin a factor.
   *
   * A no-op for TOTP, whose code is produced on the user's own device. For
   * email it creates the verification record and sends the message, and
   * reports back a masked destination for the UI to show.
   */
  public async start(
    userId: string,
    method: SecondFactorMethod,
    realm?: string,
  ): Promise<{ sentTo?: string }> {
    if (method === this.totpProvider) {
      return {};
    }

    const user = await this.realmProvider
      .userRepository(realm)
      .findById(userId);
    if (!user?.email) {
      throw new BadRequestError("This account has no email address");
    }

    let verification: Awaited<
      ReturnType<VerificationService["createVerification"]>
    > | null = null;
    try {
      verification = await this.verificationService.createVerification({
        type: "code",
        target: user.email,
        purpose: this.mfaPurpose,
      });
    } catch (error) {
      // `createVerification` refuses while a fresh code is still on cooldown.
      // That must not fail the sign-in: the code the user already has is
      // still valid, and turning the cooldown into an error would let anyone
      // holding a password lock the account out of its own second factor.
      this.log.debug("Reusing the second-factor code already sent", { error });
    }

    if (verification) {
      // Deliberately OUTSIDE the cooldown catch, and deliberately inline.
      //
      // The catch above absorbs one specific, expected condition. A send
      // that actually failed is not that condition, and `{ sentTo }` would
      // be a lie: the code has a 300-second life and the sweep runs every
      // 900, so a retried second-factor mail is guaranteed to arrive after
      // the code it carries expired. The user is mid-login and waiting, so
      // tell them now and let them ask for another one.
      //
      // Not an enumeration risk: reaching here required a correct password
      // for this account, so the caller already knows it exists.
      await this.userNotifications(realm)?.mfaCode.push({
        contact: user.email,
        variables: {
          email: user.email,
          code: verification.token,
          expiresInMinutes: Math.floor(verification.codeExpiration / 60),
        },
        inline: true,
      });
    }

    return { sentTo: this.maskEmail(user.email) };
  }

  /**
   * How long a device stays trusted once confirmed, in days, when the realm
   * asks a new device for an email code (`deviceTrust`); `undefined` when it
   * does not, or when the account has no email to send one to: that account
   * is let through, and the skip is logged.
   */
  public async deviceTrustDays(
    user: { id: string; email?: string | null },
    realm?: string,
  ): Promise<number | undefined> {
    const settings = await this.realmProvider.getRealm(realm).getSettings();
    if (!settings.deviceTrust) {
      return undefined;
    }
    if (!user.email) {
      this.log.warn("Device trust skipped, the account has no email", {
        userId: user.id,
        realm,
      });
      return undefined;
    }
    return settings.deviceTrustDays ?? 90;
  }

  /**
   * Hide most of an address while leaving it recognisable to its owner.
   */
  public maskEmail(email: string): string {
    const [local, domain] = email.split("@");
    if (!local || !domain) {
      return "***";
    }
    return `${local.slice(0, 1)}${"*".repeat(Math.max(local.length - 1, 1))}@${domain}`;
  }

  /**
   * Check a submitted code against a user's second factor.
   *
   * Returns a plain boolean rather than throwing, because the caller has to
   * treat every failure identically: telling a caller *why* a code was
   * refused tells an attacker which half of the guess was right.
   */
  public async verify(
    userId: string,
    method: SecondFactorMethod,
    code: string,
    realm?: string,
  ): Promise<boolean> {
    const attempt = await this.takeAttempt(userId, realm);
    if (!attempt.allowed) {
      return false;
    }

    const passed =
      method === this.totpProvider
        ? await this.verifyTotp(userId, code, realm)
        : await this.verifyEmailCode(userId, code, realm);

    if (passed) {
      await attempt.refund();
    }

    return passed;
  }

  /**
   * Take one slot of the user's second-factor budget, before the factor is
   * checked: the `mfa` counter, limit and window from the realm's
   * `loginRateLimit` (`accountMaxAttempts`, `windowMs`). Shared by the codes
   * and by a passkey clearing a pending second factor, so one budget bounds
   * every way of answering the step. `refund` gives the slot back on a pass.
   */
  public async takeAttempt(
    userId: string,
    realm?: string,
  ): Promise<{ allowed: boolean; refund: () => Promise<void> }> {
    const resolved = this.realmProvider.getRealm(realm);
    const settings = await resolved.getSettings();
    const { accountMaxAttempts, windowMs } = settings.loginRateLimit;
    // The resolved realm's name, not a literal: an omitted realm is the
    // default one, whatever it is called (it was `default` until #Q2264).
    const key = `${resolved.name}:${userId}`;

    // A six-digit code is a one-in-a-million guess, which is only tolerable
    // while the number of guesses is bounded. Its own counter, separate from
    // the password one: a user who mistypes codes must not spend the budget
    // that protects their password, and vice versa.
    //
    // The attempt is taken BEFORE the factor is checked (#Q2529): checking
    // first and counting after a failure let a burst of parallel guesses all
    // read the counter under the cap. A pass gives the slot back.
    const attempt = await this.attempts.consume({
      key,
      max: accountMaxAttempts,
      windowMs,
    });
    if (!attempt.allowed) {
      this.log.warn("Second factor blocked, too many attempts", {
        userId,
        reason: attempt.reason,
      });
    }
    return {
      allowed: attempt.allowed,
      refund: async () => {
        if (attempt.ticket) {
          await this.attempts.refund(attempt.ticket);
        }
      },
    };
  }

  /**
   * Check a code that was emailed.
   *
   * `alreadyVerified` is treated as a failure on purpose. `verifyCode`
   * reports it as a success, which is right when confirming an address and
   * wrong for a login factor: it would let a single intercepted code clear a
   * second sign-in inside the same lifetime.
   */
  protected async verifyEmailCode(
    userId: string,
    code: string,
    realm?: string,
  ): Promise<boolean> {
    const user = await this.realmProvider
      .userRepository(realm)
      .findById(userId);
    if (!user?.email) {
      return false;
    }

    try {
      const result = await this.verificationService.verifyCode(
        { type: "code", target: user.email, purpose: this.mfaPurpose },
        code,
      );
      return result.ok === true && result.alreadyVerified !== true;
    } catch (error) {
      // Expired, locked, or simply wrong: all the same from out here.
      this.log.debug("Second-factor email code refused", { error });
      return false;
    }
  }

  protected async verifyTotp(
    userId: string,
    code: string,
    realm?: string,
  ): Promise<boolean> {
    const identity = await this.findTotpIdentity(userId, realm);
    if (!identity) {
      return false;
    }

    const data = this.dataOf(identity);
    if (data.status !== "active") {
      return false;
    }

    const secret = await this.readableSecret(data.secret, userId);
    const step =
      secret === undefined ? undefined : this.totp.verify(secret, code);

    if (step !== undefined) {
      // A step is single use. Without this, a code stays replayable for the
      // whole drift window it was accepted in.
      if (data.lastUsedStep !== undefined && step <= data.lastUsedStep) {
        this.log.warn("Rejected a replayed TOTP code", { userId });
        return false;
      }

      return this.spend(identity, { ...data, lastUsedStep: step }, realm);
    }

    return this.consumeRecoveryCode(identity, data, code, realm);
  }

  /**
   * Spend a recovery code, if the submitted value is one.
   *
   * Codes are removed as they are used, so each works exactly once.
   */
  protected async consumeRecoveryCode(
    identity: IdentityEntity,
    data: TotpIdentityData,
    code: string,
    realm?: string,
  ): Promise<boolean> {
    // As typed first (lower-cased, spaces dropped): the form every code was
    // stored in, and a code of the earlier format may hold `-` or `_` of its
    // own. Then, for a code of the current format typed without its hyphens
    // or with spaces for them, the four groups of four put back.
    const normalized = code.trim().toLowerCase().replace(/\s/g, "");
    const bare = normalized.replaceAll("-", "");
    const candidates = [normalized];
    if (/^[0-9a-z]{16}$/.test(bare)) {
      const regrouped = bare.match(/.{4}/g)!.join("-");
      if (regrouped !== normalized) {
        candidates.push(regrouped);
      }
    }
    const hashes = await Promise.all(
      candidates.map((candidate) => this.crypto.hash(candidate)),
    );

    // One stored code goes: the first that matches, the exact form first.
    let spentIndex = -1;
    for (const hashed of hashes) {
      spentIndex = data.recoveryCodes.findIndex((candidate) =>
        this.crypto.equals(candidate, hashed),
      );
      if (spentIndex !== -1) break;
    }
    const remaining = data.recoveryCodes.filter(
      (_candidate, index) => index !== spentIndex,
    );

    if (remaining.length === data.recoveryCodes.length) {
      return false;
    }

    const spent = await this.spend(
      identity,
      { ...data, recoveryCodes: remaining },
      realm,
    );
    if (!spent) {
      return false;
    }

    this.log.info("A recovery code was used to pass two-factor", {
      remaining: remaining.length,
    });

    return true;
  }

  /**
   * Write the enrolment a code was just checked against, under the version
   * the row was read with. Of several uses of one code racing each other,
   * the first write wins and every other finds the version moved: it
   * answers `false`, so a code, TOTP or recovery, passes exactly once.
   */
  protected async spend(
    identity: IdentityEntity,
    data: TotpIdentityData,
    realm?: string,
  ): Promise<boolean> {
    try {
      await this.identities(realm).save({
        ...identity,
        providerData: data,
      });
      return true;
    } catch (error) {
      if (DbVersionMismatchError.find(error)) {
        this.log.warn("Second-factor code already spent by a concurrent use", {
          identityId: identity.id,
        });
        return false;
      }
      throw error;
    }
  }

  /**
   * Sixteen symbols drawn one by one from {@link recoveryCodeAlphabet}:
   * 5 bits each, 80 bits a code. In four groups of four for legibility:
   * these get written down and typed back in.
   */
  protected generateRecoveryCodes(): string[] {
    const alphabet = this.recoveryCodeAlphabet;
    const group = () =>
      Array.from(
        { length: 4 },
        () => alphabet[this.crypto.randomInt(alphabet.length)],
      ).join("");
    return Array.from({ length: MfaService.RECOVERY_CODE_COUNT }, () =>
      [group(), group(), group(), group()].join("-"),
    );
  }

  protected async findTotpIdentity(userId: string, realm?: string) {
    return this.identities(realm).findOne({
      where: { userId: { eq: userId }, provider: { eq: this.totpProvider } },
    });
  }

  protected dataOf(identity: { providerData?: unknown }): TotpIdentityData {
    const data = identity.providerData as TotpIdentityData | undefined;
    if (!data?.secret) {
      throw new AlephaError("TOTP identity row carries no secret");
    }
    // A row written before recovery codes existed has none, and reading it
    // must not blow up on the caller.
    return { ...data, recoveryCodes: data.recoveryCodes ?? [] };
  }

  protected encryptSecret(secret: string): Promise<string> {
    return this.crypto.encrypt(secret, this.security.secretKey);
  }

  protected decryptSecret(secret: string): Promise<string> {
    return this.crypto.decrypt(secret, this.security.secretKey);
  }

  /**
   * The TOTP secret in clear, or `undefined` when it does not decrypt, which
   * means `APP_SECRET` changed since the enrollment. No authenticator code can
   * match then, but a recovery code is hashed on its own and still has to: it
   * is what the user is left with.
   */
  protected async readableSecret(
    secret: string,
    userId: string,
  ): Promise<string | undefined> {
    try {
      return await this.decryptSecret(secret);
    } catch (error) {
      this.log.warn(
        "TOTP secret does not decrypt with the current APP_SECRET, only a recovery code can pass",
        { userId, error },
      );
      return undefined;
    }
  }
}
