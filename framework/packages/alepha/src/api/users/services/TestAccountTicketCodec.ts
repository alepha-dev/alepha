import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";

import type { TestAccount } from "../schemas/testAccountSchema.ts";
import {
  type TestAccountTicket,
  testAccountTicketSchema,
} from "../schemas/testAccountTicketSchema.ts";

/**
 * Signs and verifies the tickets of test account sign-in links, with the
 * app's `TEST_ACCOUNTS_KEY`: `<base64url(JSON)>.<HMAC-SHA256>`.
 *
 * The app verifies; whatever drives the app (a deployment platform, a test
 * suite) holds the same key and signs. A key is one copy's own, so a ticket
 * made for one copy is refused by every other.
 */
export class TestAccountTicketCodec {
  /**
   * How long a ticket lives, in seconds.
   */
  public static readonly TTL_SECONDS = 60;

  /**
   * A grace for a clock a few seconds apart between signer and app.
   */
  public static readonly SKEW_SECONDS = 5;

  protected readonly crypto = $inject(CryptoProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * A new ticket for `account`, signed.
   */
  public async create(
    account: TestAccount,
    key: string,
    options: { redirect?: string } = {},
  ): Promise<{ token: string; ticket: TestAccountTicket }> {
    const ticket: TestAccountTicket = {
      jti: this.crypto.randomUUID(),
      exp: this.now() + TestAccountTicketCodec.TTL_SECONDS,
      ...(options.redirect ? { redirect: options.redirect } : {}),
      account,
    };
    return { token: await this.sign(ticket, key), ticket };
  }

  public async sign(ticket: TestAccountTicket, key: string): Promise<string> {
    const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
    return `${payload}.${await this.crypto.hmac(payload, key)}`;
  }

  /**
   * The ticket, or why it is refused.
   */
  public async verify(
    token: string,
    key: string,
  ): Promise<
    | { ticket: TestAccountTicket; refused?: undefined }
    | { ticket?: undefined; refused: "malformed" | "signature" | "expired" }
  > {
    const [payload, signature, ...rest] = token.split(".");
    if (!payload || !signature || rest.length > 0) {
      return { refused: "malformed" };
    }
    if (!(await this.crypto.verifyHmac(payload, signature, key))) {
      return { refused: "signature" };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      return { refused: "malformed" };
    }
    const result = testAccountTicketSchema.safeParse(parsed);
    if (!result.success) {
      return { refused: "malformed" };
    }
    if (result.data.exp + TestAccountTicketCodec.SKEW_SECONDS < this.now()) {
      return { refused: "expired" };
    }
    return { ticket: result.data };
  }

  /**
   * How long {@link verify} still accepts a ticket, in seconds: what a record
   * of its use has to outlive.
   */
  public remaining(ticket: TestAccountTicket): number {
    return Math.max(
      1,
      ticket.exp + TestAccountTicketCodec.SKEW_SECONDS + 1 - this.now(),
    );
  }

  protected now(): number {
    return Math.floor(this.dateTime.nowMillis() / 1000);
  }
}
