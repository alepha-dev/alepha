import { createHash } from "node:crypto";

import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DbEntityNotFoundError, sql } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import {
  type VerificationEntity,
  verifications,
} from "../entities/verifications.ts";
import { VerificationParameters } from "../parameters/VerificationParameters.ts";
import type { RequestVerificationResponse } from "../schemas/requestVerificationCodeResponseSchema.ts";
import type { ValidateVerificationCodeResponse } from "../schemas/validateVerificationCodeResponseSchema.ts";
import type { VerificationTypeEnum } from "../schemas/verificationTypeEnumSchema.ts";

export class VerificationService {
  protected readonly log = $logger();
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly verificationParameters = $inject(VerificationParameters);
  protected readonly verificationRepository = $repository(verifications);

  public async findByEntry(
    entry: VerificationEntry,
  ): Promise<VerificationEntity> {
    this.log.trace("Finding verification by entry", {
      type: entry.type,
      target: entry.target,
    });

    const results = await this.verificationRepository.findMany({
      limit: 1, // only need the most recent entry
      orderBy: {
        column: "createdAt",
        direction: "desc",
      },
      where: {
        type: { eq: entry.type },
        target: { eq: entry.target },
        purpose: { eq: entry.purpose ?? "default" },
      },
    });

    if (results.length === 0) {
      this.log.debug("Verification entry not found", {
        type: entry.type,
        target: entry.target,
      });
      throw new NotFoundError("Verification entry not found");
    }

    this.log.debug("Verification entry found", {
      id: results[0].id,
      type: entry.type,
      target: entry.target,
    });

    return results[0];
  }

  public findRecentsByEntry(entry: VerificationEntry) {
    this.log.trace("Finding recent verifications by entry", {
      type: entry.type,
      target: entry.target,
    });

    return this.verificationRepository.findMany({
      orderBy: {
        column: "createdAt",
        direction: "desc",
      },
      where: {
        type: { eq: entry.type },
        target: { eq: entry.target },
        purpose: { eq: entry.purpose ?? "default" },
        createdAt: {
          gte: this.dateTimeProvider.now().startOf("day").toISOString(),
        },
      },
    });
  }

  /**
   * How many entries of this type and target were created since local
   * midnight, over every purpose starting with `purposePrefix`: the window
   * of the daily cap, across several purpose buckets at once.
   */
  public async countToday(entry: {
    type: VerificationTypeEnum;
    target: string;
    purposePrefix: string;
  }): Promise<number> {
    return this.verificationRepository.count({
      type: { eq: entry.type },
      target: { eq: entry.target },
      purpose: { startsWith: entry.purposePrefix },
      createdAt: {
        gte: this.dateTimeProvider.now().startOf("day").toISOString(),
      },
    });
  }

  /**
   * Creates a verification entry and returns the token.
   * The caller is responsible for sending notifications with the token.
   * This allows for context-specific notifications (e.g., password reset vs email verification).
   */
  public async createVerification(
    entry: VerificationEntry,
  ): Promise<RequestVerificationResponse> {
    this.log.trace("Creating verification", {
      type: entry.type,
      target: entry.target,
    });

    const settings = this.verificationParameters.get(entry.type);

    const recents = await this.findRecentsByEntry(entry);
    if (recents.length >= settings.limitPerDay) {
      this.log.warn("Daily verification limit reached", {
        type: entry.type,
        target: entry.target,
        limit: settings.limitPerDay,
        count: recents.length,
      });
      throw new BadRequestError(
        `Maximum number of verification requests per day reached (${settings.limitPerDay})`,
      );
    }

    // A code already used holds no cooldown: the cooldown stops a resend
    // while a code is on its way, and a spent one leaves nothing to wait
    // for. A sign-in confirmed on one device and then on another within a
    // minute would otherwise be told to use a code that no longer works.
    const existingVerification = recents[0];
    if (existingVerification && !existingVerification.verifiedAt) {
      const nowSec = this.dateTimeProvider.now().unix();
      const createdAtSec = this.dateTimeProvider
        .of(existingVerification.createdAt)
        .unix();

      const diffSec = nowSec - createdAtSec;
      if (diffSec < settings.verificationCooldown) {
        const remainingCooldown = Math.floor(
          settings.verificationCooldown - diffSec,
        );
        this.log.debug("Verification on cooldown", {
          type: entry.type,
          target: entry.target,
          remainingSeconds: remainingCooldown,
        });
        throw new BadRequestError(
          `Verification is on cooldown for ${remainingCooldown} seconds`,
        );
      }
    }

    const token = this.generateToken(entry.type);

    const verification = await this.verificationRepository.create({
      type: entry.type,
      target: entry.target,
      purpose: entry.purpose ?? "default",
      code: this.hashCode(token),
      createdAt: this.dateTimeProvider.nowISOString(),
      expiresAt: entry.expiresAt,
    });

    // The entry's own lifetime when it was given one, as `verifyCode`
    // enforces it.
    const codeExpiration = verification.expiresAt
      ? Math.max(
          0,
          this.dateTimeProvider.of(verification.expiresAt).unix() -
            this.dateTimeProvider.now().unix(),
        )
      : settings.codeExpiration;

    this.log.info("Verification created", {
      id: verification.id,
      type: entry.type,
      target: entry.target,
      expiresInSeconds: codeExpiration,
    });

    return {
      token,
      codeExpiration,
      verificationCooldown: settings.verificationCooldown,
      maxVerificationAttempts: settings.maxAttempts,
    };
  }

  /**
   * Give up on the latest entry, whose message never went out (the provider
   * refused it): its token no longer verifies, and it holds no cooldown, so
   * the next request is a real send rather than an answer about a message
   * nobody received. It still counts in the daily cap.
   */
  public async discard(entry: VerificationEntry): Promise<void> {
    const latest = await this.findByEntry(entry);
    const settings = this.verificationParameters.get(entry.type);
    await this.verificationRepository.updateById(latest.id, {
      verifiedAt: this.dateTimeProvider.nowISOString(),
      attempts: settings.maxAttempts,
    });
  }

  public async verifyCode(
    entry: VerificationEntry,
    code: string,
  ): Promise<ValidateVerificationCodeResponse> {
    this.log.trace("Verifying code", {
      type: entry.type,
      target: entry.target,
    });

    const settings = this.verificationParameters.get(entry.type);

    const verification = await this.findByEntry(entry);
    // Checked first, a verified entry included: the code that proved the
    // target once must not go on answering after its lifetime.
    const now = this.dateTimeProvider.now();
    // The row's own expiry wins when it has one: the caller said this entry
    // lives as long as something else, and the type-wide `codeExpiration` is
    // not that something else.
    const expirationDate = verification.expiresAt
      ? this.dateTimeProvider.of(verification.expiresAt)
      : this.dateTimeProvider
          .of(verification.createdAt)
          .add(settings.codeExpiration, "seconds");

    if (now > expirationDate) {
      this.log.warn("Verification code expired", {
        id: verification.id,
        type: entry.type,
        target: entry.target,
        createdAt: verification.createdAt,
        expiredAt: expirationDate.toISOString(),
      });
      throw new BadRequestError("Verification code has expired");
    }

    if (verification.verifiedAt) {
      // Already verified, but STILL require the submitted code to match the
      // record. Short-circuiting on `verifiedAt` alone means any code (or a
      // blank one) passes once the target has been verified, so any flow
      // re-using verifyCode as an authz gate would accept an attacker's guess.
      //
      // Wrong guesses burn the same attempt budget as unverified records:
      // without the counter this branch is brute-forceable forever.
      if (!(await this.consumeAttempt(verification.id, settings.maxAttempts))) {
        this.log.warn("Verification locked due to max attempts", {
          id: verification.id,
          type: entry.type,
          target: entry.target,
        });
        throw new BadRequestError(
          "Maximum number of attempts reached - verification is locked",
        );
      }
      if (verification.code !== this.hashCode(code)) {
        this.log.warn("Invalid code submitted for already-verified entry", {
          id: verification.id,
          type: entry.type,
          target: entry.target,
        });
        throw new BadRequestError("Invalid verification code");
      }
      await this.refundAttempt(verification.id);
      this.log.debug("Verification already verified", {
        id: verification.id,
        type: entry.type,
        target: entry.target,
        verifiedAt: verification.verifiedAt,
      });
      return { ok: true, alreadyVerified: true };
    }

    // DO NOT DELETE THE VERIFICATION WHEN IT IS REJECTED,
    // or we won't be able to cooldown the verification

    if (!(await this.consumeAttempt(verification.id, settings.maxAttempts))) {
      this.log.warn("Verification locked due to max attempts", {
        id: verification.id,
        type: entry.type,
        target: entry.target,
        maxAttempts: settings.maxAttempts,
      });
      throw new BadRequestError(
        "Maximum number of attempts reached - verification is locked",
      );
    }

    if (verification.code !== this.hashCode(code)) {
      this.log.warn("Invalid verification code", {
        id: verification.id,
        type: entry.type,
        target: entry.target,
        maxAttempts: settings.maxAttempts,
      });
      throw new BadRequestError("Invalid verification code");
    }

    // The attempt taken above goes back: `attempts` counts wrong guesses.
    await this.verificationRepository.updateById(verification.id, {
      verifiedAt: this.dateTimeProvider.nowISOString(),
      attempts: sql`${this.verificationRepository.table.attempts} - 1`,
    });

    this.log.info("Verification code verified", {
      id: verification.id,
      type: entry.type,
      target: entry.target,
    });

    return { ok: true };
  }

  /**
   * Take one attempt from the budget, atomically, before the code is compared.
   *
   * One conditional `UPDATE ... SET attempts = attempts + 1 WHERE id = ? AND
   * attempts < max RETURNING`, so concurrent guesses each take their own
   * attempt. Reading `attempts` and writing `attempts + 1` back as a value let
   * fifty parallel wrong guesses land as one counted attempt.
   *
   * Returns `false` when no attempt was left: the budget is spent, and the
   * code must not be compared at all.
   */
  protected async consumeAttempt(
    id: VerificationEntity["id"],
    maxAttempts: number,
  ): Promise<boolean> {
    try {
      await this.verificationRepository.updateOne(
        { id: { eq: id }, attempts: { lt: maxAttempts } },
        { attempts: sql`${this.verificationRepository.table.attempts} + 1` },
      );
      return true;
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Give back the attempt {@link consumeAttempt} took, once the code matched:
   * `attempts` counts wrong guesses, so a right one costs nothing.
   */
  protected async refundAttempt(id: VerificationEntity["id"]): Promise<void> {
    await this.verificationRepository.updateById(id, {
      attempts: sql`${this.verificationRepository.table.attempts} - 1`,
    });
  }

  public hashCode(code: string): string {
    return createHash("sha256").update(code).digest("hex");
  }

  public generateToken(type: VerificationTypeEnum): string {
    if (type === "code") {
      const settings = this.verificationParameters.get("code");
      return this.crypto.randomCode(settings.codeLength);
    } else if (type === "link") {
      return this.crypto.randomUUID();
    }

    throw new BadRequestError(`Invalid verification type: ${type}`);
  }
}

export interface VerificationEntry {
  type: VerificationTypeEnum;
  target: string;

  /**
   * Logical purpose bucket. Cooldown and daily-limit checks are scoped to
   * `(type, target, purpose)`, so flows that share a `(type, target)` pair
   * (email verification and password reset, say, both `type: "code"` on the
   * same email) get independent rate-limit windows instead of colliding.
   *
   * Defaults to `"default"` when omitted (back-compatible with callers and
   * rows that predate this field).
   */
  purpose?: string;

  /**
   * When this entry stops being valid, overriding the type's
   * `codeExpiration`.
   *
   * `codeExpiration` is capped at two hours, because it exists for a code a
   * human is reading out of an inbox right now. A link that unlocks something
   * with its OWN lifetime needs to match that lifetime instead: an invitation
   * good for seven days whose link dies after two hours is a link that has
   * never worked by the time anyone clicks it.
   *
   * Only honoured on creation; `verifyCode` reads it back off the stored row.
   * Absent means the setting decides, which is what every existing caller
   * wants.
   */
  expiresAt?: string;
}
