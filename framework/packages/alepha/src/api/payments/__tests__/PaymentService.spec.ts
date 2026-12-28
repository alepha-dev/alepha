import { randomUUID } from "node:crypto";

import { Alepha, AlephaError } from "alepha";
import { JobProvider } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, AlephaOrmTestPostgres } from "alepha/orm";
import { describe, it } from "vitest";

import { users } from "../../users/entities/users.ts";
import { AdminPaymentController } from "../controllers/AdminPaymentController.ts";
import { paymentIntents } from "../entities/paymentIntents.ts";
import { PaymentError } from "../errors/PaymentError.ts";
import { AlephaApiPayments } from "../index.ts";
import { MemoryPaymentProvider } from "../providers/MemoryPaymentProvider.ts";
import { PaymentProvider } from "../providers/PaymentProvider.ts";
import { PaymentService } from "../services/PaymentService.ts";

const setup = async () => {
  const alepha = Alepha.create()
    .with(AlephaOrmTestPostgres)
    .with(AlephaApiPayments);
  const payments = alepha.inject(PaymentService);
  await alepha.start();
  return { alepha, payments };
};

describe("PaymentService", () => {
  it("should create an intent in 'created' status", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    expect(intent.amount).toBe(1500);
    expect(intent.currency).toBe("eur");
    expect(intent.status).toBe("created");
  });

  it("should create a session and transition to 'processing'", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    const session = await payments.createSession(
      intent.id,
      "https://example.com/return",
    );

    expect(session.url).toContain("/payments/mock-checkout/");
    expect(session.intentId).toBe(intent.id);
    expect((await payments.getIntent(intent.id)).status).toBe("processing");
  });

  it("should capture an authorized intent", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com", true);
    await payments.handleWebhookEvent(intent.id, "authorized");

    const captured = await payments.capture(intent.id);
    expect(captured.status).toBe("captured");
  });

  it("should void an authorized intent", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com", true);
    await payments.handleWebhookEvent(intent.id, "authorized");

    const voided = await payments.void(intent.id);
    expect(voided.status).toBe("voided");
  });

  it("should refund a captured intent", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await payments.handleWebhookEvent(intent.id, "captured");

    const refund = await payments.refund(intent.id, 500, "Customer request");
    expect(refund.amount).toBe(500);
    expect(refund.status).toBe("completed");
  });

  it("should record a cash payment directly as captured", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const intent = await payments.recordCashPayment(1500, "eur", {
      orderId: "order-1",
    });
    expect(intent.status).toBe("captured");
    expect(intent.metadata).toEqual({ orderId: "order-1" });
  });

  it("should cancel a created intent", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    const cancelled = await payments.cancel(intent.id);
    expect(cancelled.status).toBe("cancelled");
  });

  it("should reject capture from wrong status", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await expect(payments.capture(intent.id)).rejects.toThrow();
  });

  it("should reject refund from wrong status", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await expect(payments.refund(intent.id, 500)).rejects.toThrow();
  });

  it("should reject void from wrong status", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await expect(payments.void(intent.id)).rejects.toThrow();
  });

  it("should reject cancel from wrong status", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await expect(payments.cancel(intent.id)).rejects.toThrow();
  });

  it("should reject capture amount exceeding authorized amount", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com", true);
    await payments.handleWebhookEvent(intent.id, "authorized");

    await expect(payments.capture(intent.id, 5000)).rejects.toThrow(
      PaymentError,
    );
  });

  it("should reject refund exceeding captured amount", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await payments.handleWebhookEvent(intent.id, "captured");

    await expect(payments.refund(intent.id, 5000)).rejects.toThrow(
      PaymentError,
    );
  });

  it("should allow multiple partial refunds up to captured amount", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await payments.handleWebhookEvent(intent.id, "captured");

    await payments.refund(intent.id, 500);
    const after1 = await payments.getIntent(intent.id);
    expect(after1.status).toBe("partially_refunded");

    await payments.refund(intent.id, 500);
    const after2 = await payments.getIntent(intent.id);
    expect(after2.status).toBe("partially_refunded");

    await payments.refund(intent.id, 500);
    const after3 = await payments.getIntent(intent.id);
    expect(after3.status).toBe("refunded");
  });

  it("should reject refund that would exceed remaining amount", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await payments.handleWebhookEvent(intent.id, "captured");

    await payments.refund(intent.id, 1000);

    await expect(payments.refund(intent.id, 1000)).rejects.toThrow(
      PaymentError,
    );
  });

  it("should not over-refund under concurrent refunds", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.recordCashPayment(1000, "eur");

    // Fire many concurrent refunds; at most two of 500 fit in 1000. Any
    // extra winner means the check-then-write raced and money was
    // over-refunded.
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => payments.refund(intent.id, 500)),
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled.length).toBeLessThanOrEqual(2);

    // The money invariant, stated directly: never refund more than was
    // captured. Counting winners is a proxy; this is the thing that matters.
    const refunded = await (payments as any).refundRepo.findMany({
      where: { intentId: { eq: intent.id }, status: { ne: "failed" } },
    });
    const total = refunded.reduce(
      (sum: number, r: { amount: number }) => sum + r.amount,
      0,
    );
    expect(total).toBeLessThanOrEqual(1000);

    const updated = await payments.getIntent(intent.id);
    expect(["partially_refunded", "refunded"]).toContain(updated.status);
  });

  it("should end refunded when a refund started first finishes last", async ({
    expect,
  }) => {
    const firstCall = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    class HeldRefundProvider extends MemoryPaymentProvider {
      public override async refundPayment(
        ...args: Parameters<MemoryPaymentProvider["refundPayment"]>
      ) {
        if (++calls === 1) {
          firstCall.resolve();
          await release.promise;
        }
        return super.refundPayment(...args);
      }
    }

    const alepha = Alepha.create()
      .with(AlephaOrmTestPostgres)
      .with({ provide: PaymentProvider, use: HeldRefundProvider })
      .with(AlephaApiPayments);
    const payments = alepha.inject(PaymentService);
    await alepha.start();

    const intent = await payments.createIntent(1000, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await payments.handleWebhookEvent(intent.id, "captured");

    const first = payments.refund(intent.id, 500);
    await firstCall.promise;
    await payments.refund(intent.id, 500);
    release.resolve();
    await first;

    expect((await payments.getIntent(intent.id)).status).toBe("refunded");
  });

  it("should read the intent and its refunds once for a full refund", async ({
    expect,
  }) => {
    const { alepha, payments } = await setup();
    const totals: number[] = [];
    alepha.events.on("payments:refunded", ({ refundedTotal }) => {
      totals.push(refundedTotal);
    });
    const intent = await payments.recordCashPayment(1000, "eur");

    const reads: string[] = [];
    alepha.events.on("repository:read:before", ({ tableName }) => {
      reads.push(tableName);
    });
    const spent = async (amount: number) => {
      reads.length = 0;
      await payments.refund(intent.id, amount);
      return [
        reads.filter((it) => it === "payment_intents").length,
        reads.filter((it) => it === "refunds").length,
      ];
    };

    // A partial one reads the refunds again: another may have run beside it.
    expect(await spent(400)).toEqual([1, 2]);
    expect(await spent(600)).toEqual([1, 1]);

    expect(totals).toEqual([400, 1000]);
    expect((await payments.getIntent(intent.id)).status).toBe("refunded");
  });

  it("should not create two provider sessions for one intent", async ({
    expect,
  }) => {
    // A slow PSP widens the window between the status check and the status
    // write, the realistic shape of the race (PSP calls are network I/O).
    class SlowPaymentProvider extends MemoryPaymentProvider {
      public override async createSession(
        ...args: Parameters<MemoryPaymentProvider["createSession"]>
      ) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return super.createSession(...args);
      }
    }

    const alepha = Alepha.create()
      .with(AlephaOrmTestPostgres)
      .with({ provide: PaymentProvider, use: SlowPaymentProvider })
      .with(AlephaApiPayments);
    const payments = alepha.inject(PaymentService);
    await alepha.start();

    const intent = await payments.createIntent(1500, "eur");

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        payments.createSession(intent.id, "https://example.com/return"),
      ),
    );

    // Only one session may be created: the loser's ref would overwrite the
    // winner's, orphaning the payment made against the first session.
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("should not expire an intent that was captured mid-sweep", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");

    // The sweep read the intent while it was still "processing"...
    const staleSnapshot = await payments.getIntent(intent.id);

    // ...then a webhook captured it before the sweep wrote.
    await payments.handleWebhookEvent(intent.id, "captured");

    await payments.expireIntent(staleSnapshot);

    // The captured payment must never be stomped to "expired".
    const updated = await payments.getIntent(intent.id);
    expect(updated.status).toBe("captured");
  });

  it("should settle a capture that lands after the sweep expired the intent", async ({
    expect,
  }) => {
    const { alepha, payments } = await setup();
    const captured: string[] = [];
    alepha.events.on("payments:captured", ({ intentId }) => {
      captured.push(intentId);
    });

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await payments.expireIntent(await payments.getIntent(intent.id));

    // The PSP page outlived the local expiry and the buyer paid on it: the
    // money exists, so the intent must say so and the domain must hear it.
    await payments.handleWebhookEvent(intent.id, "captured");

    expect((await payments.getIntent(intent.id)).status).toBe("captured");
    expect(captured).toEqual([intent.id]);

    // And the domain can give it back.
    await payments.refund(intent.id, 1500);
    expect((await payments.getIntent(intent.id)).status).toBe("refunded");
  });

  it("should record an authorization that lands after the sweep expired the intent", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com", true);
    await payments.expireIntent(await payments.getIntent(intent.id));

    await payments.handleWebhookEvent(intent.id, "authorized");
    expect((await payments.getIntent(intent.id)).status).toBe("authorized");

    // A hold nobody wants is released, not left on the buyer's card.
    await payments.void(intent.id);
    expect((await payments.getIntent(intent.id)).status).toBe("voided");
  });

  it("should ignore a failure reported for an expired intent", async ({
    expect,
  }) => {
    const { alepha, payments } = await setup();
    const failed: string[] = [];
    alepha.events.on("payments:failed", ({ intentId }) => {
      failed.push(intentId);
    });

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await payments.expireIntent(await payments.getIntent(intent.id));

    // Stripe reports its own expiry of the session as a failure.
    await payments.handleWebhookEvent(intent.id, "failed");

    expect((await payments.getIntent(intent.id)).status).toBe("expired");
    expect(failed).toEqual([]);
  });

  it("should refuse mock checkout endpoints in production", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "prod-secret-for-tests-1234567890",
        DATABASE_URL: "sqlite://:memory:",
        SERVER_PORT: 0,
        // What is under test is the HTTP surface, not the schema. In
        // production `migrate()` refuses to boot an app that declares
        // entities with no migrations to create them, which is this
        // throwaway in-memory database exactly. Saying so explicitly is
        // what that flag is for, and it leaves the tables uncreated the
        // same way this test has always run.
        DATABASE_SYNC: false,
      },
    }).with(AlephaApiPayments);
    await alepha.start();

    const { ServerProvider } = await import("alepha/server");
    const hostname = alepha.inject(ServerProvider).hostname;

    // The memory provider is active (no PSP configured), but in production
    // an unauthenticated "mark as paid" endpoint must be refused, not
    // silently exposed.
    const resp = await fetch(
      `${hostname}/payments/mock-checkout/00000000-0000-4000-8000-000000000001/confirm`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );

    expect(resp.status).toBe(403);
    await alepha.stop();
  });

  it("should ignore webhook that would downgrade status", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com");
    await payments.handleWebhookEvent(intent.id, "captured");

    await payments.handleWebhookEvent(intent.id, "authorized");

    const current = await payments.getIntent(intent.id);
    expect(current.status).toBe("captured");
  });

  it("should ignore duplicate webhook for same status", async ({ expect }) => {
    const { alepha, payments } = await setup();
    const authorized: unknown[] = [];
    alepha.events.on("payments:authorized", (event) => {
      authorized.push(event);
    });

    const intent = await payments.createIntent(1500, "eur");
    await payments.createSession(intent.id, "https://example.com", true);
    await payments.handleWebhookEvent(intent.id, "authorized");

    await payments.handleWebhookEvent(intent.id, "authorized");

    const current = await payments.getIntent(intent.id);
    expect(current.status).toBe("authorized");
    expect(authorized).toHaveLength(1);
  });

  it("should normalize currency to lowercase", async ({ expect }) => {
    const { payments } = await setup();

    const intent = await payments.createIntent(1500, "EUR");
    expect(intent.currency).toBe("eur");
  });

  it("should emit payments:cancelled event on cancel", async ({ expect }) => {
    const { alepha, payments } = await setup();

    const intent = await payments.createIntent(1500, "eur");

    let emitted: unknown = null;
    alepha.events.on("payments:cancelled", (payload: unknown) => {
      emitted = payload;
    });

    await payments.cancel(intent.id);

    expect(emitted).toEqual({
      intentId: intent.id,
      amount: 1500,
      currency: "eur",
      metadata: intent.metadata,
    });
  });

  it("should reject checkout for intent belonging to another user", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const userA = randomUUID();
    const userB = randomUUID();
    const intent = await payments.createIntent(1500, "eur", undefined, {
      userId: userA,
    });

    await expect(
      payments.createSession(intent.id, "https://example.com", false, userB),
    ).rejects.toThrow(PaymentError);
  });

  it("should set userId on intent during checkout if not already set", async ({
    expect,
  }) => {
    const { payments } = await setup();

    const userX = randomUUID();
    const intent = await payments.createIntent(1500, "eur");

    await payments.createSession(
      intent.id,
      "https://example.com",
      false,
      userX,
    );

    const updated = await payments.getIntent(intent.id);
    expect(updated.userId).toBe(userX);
  });

  it("embeds the paying-user summary when a users repository is registered", async ({
    expect,
  }) => {
    // Registering a users repository is what flips the best-effort join on
    // (and creates the `users` table), same mechanism as the files module's
    // uploader join.
    class TestUsers {
      repo = $repository(users);
    }

    const alepha = Alepha.create()
      .with(AlephaOrmTestPostgres)
      .with(AlephaApiPayments);
    const testUsers = alepha.inject(TestUsers);
    const payments = alepha.inject(PaymentService);
    const controller = alepha.inject(AdminPaymentController);
    await alepha.start();

    const payerId = randomUUID();
    await testUsers.repo.create({
      id: payerId,
      email: "payer@example.com",
      username: "payer",
    });

    const paid = await payments.createIntent(1500, "eur");
    await payments.createSession(
      paid.id,
      "https://example.com",
      false,
      payerId,
    );
    const anonymous = await payments.createIntent(900, "eur");

    // Through the controller rather than the service, so the response schema
    // is exercised too, a summary the schema fails to declare would vanish
    // silently from the payload.
    const page = await controller.listIntents.run(
      { query: {} },
      { user: { id: randomUUID(), name: "Admin", roles: ["admin"] } },
    );

    // Matched by our own ids, the test database is shared across specs, so
    // absolute counts would race with whatever other tests created.
    const withUser = page.content.find((intent) => intent.id === paid.id);
    const withoutUser = page.content.find(
      (intent) => intent.id === anonymous.id,
    );
    expect(withUser?.user?.email).toBe("payer@example.com");
    // No userId on the row means the left join matches nothing.
    expect(withoutUser).toBeDefined();
    expect(withoutUser?.user).toBeUndefined();
  });

  describe("a capture is recorded whatever happens to the saved card", () => {
    const collect = (alepha: Alepha) => {
      const captured: Array<{ intentId: string }> = [];
      alepha.events.on("payments:captured", (event) => {
        captured.push(event);
      });
      return captured;
    };

    it("records a captured webhook when the provider has not saved the card", async ({
      expect,
    }) => {
      const { alepha, payments } = await setup();
      const captured = collect(alepha);
      const userId = randomUUID();
      const intent = await payments.createIntent(1500, "eur", undefined, {
        userId,
      });
      await payments.createSession(
        intent.id,
        "https://example.com",
        false,
        userId,
        { saveCard: true },
      );

      // The provider reports no saved method: the card is still refused,
      // so the PSP retries, but the money it took is on the record.
      await expect(
        payments.handleWebhookEvent(intent.id, "captured"),
      ).rejects.toThrow("Captured payment has not saved its card yet");

      const after = await payments.getIntent(intent.id);
      expect(after.status).toBe("captured");
      expect(after.paymentMethodId).toBeUndefined();
      expect(captured.map((it) => it.intentId)).toEqual([intent.id]);
    });

    it("records a captured webhook for a session on another payment account", async ({
      expect,
    }) => {
      const { alepha, payments } = await setup();
      const captured = collect(alepha);
      const userId = randomUUID();
      const intent = await payments.createIntent(1500, "eur", undefined, {
        userId,
      });
      await payments.createSession(
        intent.id,
        "https://example.com",
        false,
        userId,
        { saveCard: true, stripeAccount: "acct_1" },
      );

      await expect(
        payments.handleWebhookEvent(intent.id, "captured"),
      ).rejects.toThrow("Wrong payment account");

      expect((await payments.getIntent(intent.id)).status).toBe("captured");
      expect(captured.map((it) => it.intentId)).toEqual([intent.id]);
    });

    it("a redelivered capture saves the card the provider has by then, with no second event", async ({
      expect,
    }) => {
      const { alepha, payments } = await setup();
      const captured = collect(alepha);
      const userId = randomUUID();
      const intent = await payments.createIntent(1500, "eur", undefined, {
        userId,
      });
      await payments.createSession(
        intent.id,
        "https://example.com",
        false,
        userId,
        { saveCard: true },
      );
      await expect(
        payments.handleWebhookEvent(intent.id, "captured"),
      ).rejects.toThrow("Captured payment has not saved its card yet");
      const recorded = await payments.getIntent(intent.id);
      expect(recorded.status).toBe("captured");
      expect(recorded.paymentMethodId).toBeUndefined();

      // The provider has the card now, and redelivers.
      await alepha
        .inject(PaymentProvider)
        .capturePayment(recorded.providerRef!, intent.amount);
      await payments.handleWebhookEvent(intent.id, "captured");

      const after = await payments.getIntent(intent.id);
      expect(after.status).toBe("captured");
      expect(after.paymentMethodId).toBeDefined();
      expect(captured.map((it) => it.intentId)).toEqual([intent.id]);
    });

    it("still saves the card, before the event, when the provider has it", async ({
      expect,
    }) => {
      const { alepha, payments } = await setup();
      const userId = randomUUID();
      const intent = await payments.createIntent(1500, "eur", undefined, {
        userId,
      });
      await payments.createSession(
        intent.id,
        "https://example.com",
        false,
        userId,
        { saveCard: true },
      );
      const { providerRef } = await payments.getIntent(intent.id);
      await alepha
        .inject(PaymentProvider)
        .capturePayment(providerRef!, intent.amount);
      const seen: Array<string | undefined> = [];
      alepha.events.on("payments:captured", async (event) => {
        seen.push((await payments.getIntent(event.intentId)).paymentMethodId);
      });

      await payments.handleWebhookEvent(intent.id, "captured");

      const after = await payments.getIntent(intent.id);
      expect(after.status).toBe("captured");
      expect(after.paymentMethodId).toBeDefined();
      expect(seen).toEqual([after.paymentMethodId]);
    });

    it("capture() records the capture the provider made when the card cannot be saved", async ({
      expect,
    }) => {
      const { alepha, payments } = await setup();
      const captured = collect(alepha);
      const userId = randomUUID();
      const intent = await payments.createIntent(1500, "eur", undefined, {
        userId,
      });
      await payments.createSession(
        intent.id,
        "https://example.com",
        true,
        userId,
        { saveCard: true, stripeAccount: "acct_1" },
      );
      await payments.handleWebhookEvent(intent.id, "authorized");

      const result = await payments.capture(intent.id);

      expect(result.status).toBe("captured");
      const provider = alepha.inject(PaymentProvider) as MemoryPaymentProvider;
      expect(provider.wasCharged(result.providerRef!)).toBe(true);
      expect(captured.map((it) => it.intentId)).toEqual([intent.id]);
    });

    it("capture() still returns the intent with the card it saved", async ({
      expect,
    }) => {
      const { payments } = await setup();
      const userId = randomUUID();
      const intent = await payments.createIntent(1500, "eur", undefined, {
        userId,
      });
      await payments.createSession(
        intent.id,
        "https://example.com",
        true,
        userId,
        { saveCard: true },
      );
      await payments.handleWebhookEvent(intent.id, "authorized");

      const result = await payments.capture(intent.id);

      expect(result.status).toBe("captured");
      expect(result.paymentMethodId).toBeDefined();
    });
  });

  describe("a failed status write is not a lost race", () => {
    it("a webhook whose write fails is an error the provider retries, not a silent 200", async ({
      expect,
    }) => {
      const { payments } = await setup();
      const intent = await payments.createIntent(1500, "eur");
      await payments.createSession(intent.id, "https://example.com");

      // Postgres refuses a NUL inside a jsonb value: the write fails, and
      // the intent has not moved.
      await expect(
        payments.handleWebhookEvent(intent.id, "captured", {
          note: "a\u0000b",
        }),
      ).rejects.toThrow();
      expect((await payments.getIntent(intent.id)).status).toBe("processing");

      // The retry, with a payload the column takes, lands.
      await payments.handleWebhookEvent(intent.id, "captured", { note: "ab" });
      expect((await payments.getIntent(intent.id)).status).toBe("captured");
    });

    it("a webhook that lost the race is still ignored", async ({ expect }) => {
      const { alepha, payments } = await setup();
      const captured: unknown[] = [];
      alepha.events.on("payments:captured", (event) => {
        captured.push(event);
      });
      const intent = await payments.createIntent(1500, "eur");
      await payments.createSession(intent.id, "https://example.com");

      await Promise.all([
        payments.handleWebhookEvent(intent.id, "captured"),
        payments.handleWebhookEvent(intent.id, "captured"),
      ]);

      expect((await payments.getIntent(intent.id)).status).toBe("captured");
      expect(captured).toHaveLength(1);
    });

    it("capture() reports the write that failed, not a status that never changed", async ({
      expect,
    }) => {
      const { payments } = await setup();
      const intent = await payments.createIntent(1500, "eur");
      await payments.createSession(intent.id, "https://example.com", true);
      await payments.handleWebhookEvent(intent.id, "authorized");

      // A fractional amount is refused by the integer column.
      const error = await payments.capture(intent.id, 10.5).then(
        () => undefined,
        (it: Error) => it,
      );

      expect(error).toBeDefined();
      expect(error?.message).not.toContain("expected 'authorized'");
    });
  });

  it("recordCashPayment emits the currency it stored", async ({ expect }) => {
    const { alepha, payments } = await setup();
    const captured: Array<{ currency: string }> = [];
    alepha.events.on("payments:captured", (event) => {
      captured.push(event);
    });

    const intent = await payments.recordCashPayment(100, "EUR");

    expect(intent.currency).toBe("eur");
    expect(captured.map((it) => it.currency)).toEqual(["eur"]);
  });

  it("the stale sweep expires the other intents when the provider cannot answer for one", async ({
    expect,
  }) => {
    class UnreachableForOne extends MemoryPaymentProvider {
      public unreachable?: string;

      public override async retrieveSessionStatus(
        providerRef: string,
      ): Promise<"authorized" | "captured" | "failed" | null> {
        if (providerRef === this.unreachable) {
          throw new AlephaError("No such session");
        }
        return null;
      }
    }

    class Repos {
      intents = $repository(paymentIntents);
    }

    const alepha = Alepha.create()
      .with(AlephaOrmTestPostgres)
      .with({ provide: PaymentProvider, use: UnreachableForOne })
      .with(AlephaApiPayments);
    const payments = alepha.inject(PaymentService);
    const repos = alepha.inject(Repos);
    const provider = alepha.inject(UnreachableForOne);
    const time = alepha.inject(DateTimeProvider);
    await alepha.start();

    const expired: string[] = [];
    alepha.events.on("payments:expired", (event) => {
      expired.push(event.intentId);
    });

    const stale = async (minutes: number) => {
      const intent = await payments.createIntent(1500, "eur");
      await payments.createSession(intent.id, "https://example.com");
      await repos.intents.updateById(intent.id, {
        createdAt: time.now().subtract(minutes, "minutes").toISOString(),
      });
      return await payments.getIntent(intent.id);
    };
    const first = await stale(60);
    const second = await stale(50);
    const third = await stale(45);
    provider.unreachable = first.providerRef;

    // A triggered cron run reports its failure on `job:error`.
    const jobErrors: string[] = [];
    alepha.events.on("job:error", ({ error }) => {
      jobErrors.push(String(error?.message));
    });

    await alepha
      .inject(JobProvider)
      .trigger("system.payments.expire-stale-intents");

    // Every other intent is expired, and the run still ends in error.
    expect(jobErrors).toEqual(["Stale sweep could not settle 1 of 3 intents"]);
    expect((await payments.getIntent(second.id)).status).toBe("expired");
    expect((await payments.getIntent(third.id)).status).toBe("expired");
    expect(expired.sort()).toEqual([second.id, third.id].sort());
    // The one nobody could answer for is left for the next sweep.
    expect((await payments.getIntent(first.id)).status).toBe("processing");
  });
});
