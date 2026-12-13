import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import {
  MACHINE_ENROLMENT_PREFIX,
  MACHINE_TOKEN_PREFIX,
} from "../../machine/constants.ts";
import { type Machine, machines } from "../entities/machines.ts";

/**
 * The two secrets of a machine: the one-time enrolment token a member pastes
 * into `bay set lore:token`, and the long-lived bearer Bay trades it for.
 * Only their hashes are stored, and a secret resolves by its hash alone.
 */
export class MachineTokenService {
  public static readonly PREFIX_LENGTH = MACHINE_TOKEN_PREFIX.length + 8;

  /** How long an enrolment token stays valid. */
  public static readonly ENROLMENT_TTL_MILLIS = 30 * 60_000;

  protected readonly crypto = $inject(CryptoProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly machines = $repository(machines);

  async mint(): Promise<{ secret: string; hash: string; prefix: string }> {
    const secret = `${MACHINE_TOKEN_PREFIX}${this.crypto.randomText(32)}`;
    return {
      secret,
      hash: await this.crypto.hash(secret),
      prefix: secret.slice(0, MachineTokenService.PREFIX_LENGTH),
    };
  }

  async mintEnrolment(): Promise<{
    secret: string;
    hash: string;
    expiresAt: string;
  }> {
    const secret = `${MACHINE_ENROLMENT_PREFIX}${this.crypto.randomText(32)}`;
    return {
      secret,
      hash: await this.crypto.hash(secret),
      expiresAt: new Date(
        this.dateTime.nowMillis() + MachineTokenService.ENROLMENT_TTL_MILLIS,
      ).toISOString(),
    };
  }

  /**
   * The machine an unexpired enrolment token names.
   */
  async verifyEnrolment(
    secret: string | undefined,
  ): Promise<Machine | undefined> {
    if (!secret?.startsWith(MACHINE_ENROLMENT_PREFIX)) {
      return undefined;
    }
    const machine = await this.machines.findOne({
      where: { enrolmentHash: { eq: await this.crypto.hash(secret) } },
    });
    if (!machine?.enrolmentExpiresAt) {
      return undefined;
    }
    return Date.parse(machine.enrolmentExpiresAt) > this.dateTime.nowMillis()
      ? machine
      : undefined;
  }

  /**
   * The machine a bearer belongs to.
   */
  async verify(secret: string | undefined): Promise<Machine | undefined> {
    if (!secret?.startsWith(MACHINE_TOKEN_PREFIX)) {
      return undefined;
    }
    return await this.machines.findOne({
      where: { secretHash: { eq: await this.crypto.hash(secret) } },
    });
  }

  bearer(header: string | undefined): string | undefined {
    if (!header?.startsWith("Bearer ")) {
      return undefined;
    }
    return header.slice(7).trim() || undefined;
  }
}
