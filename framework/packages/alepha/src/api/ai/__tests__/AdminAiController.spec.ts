import { Alepha, z } from "alepha";
import { MemoryAiProvider } from "alepha/ai";
import { DateTimeProvider } from "alepha/datetime";
import { $entity, $repository, AlephaOrmTestPostgres, db } from "alepha/orm";
import { $role, AlephaSecurity, type UserAccountToken } from "alepha/security";
import { ForbiddenError } from "alepha/server";
import { describe, it } from "vitest";

import {
  AdminAiController,
  AiConversationService,
  AiSettings,
  AlephaApiAi,
  aiMessageEntity,
} from "../index.ts";

/**
 * A stand-in for `alepha/api/users`' table: the report looks the `users`
 * repository up by name, never by import.
 */
const users = $entity({
  name: "users",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    email: z.text(),
    firstName: z.text().optional(),
  }),
});

class Roles {
  reader = $role({
    name: "ai-reader",
    permissions: [{ name: "admin:ai:read" }],
  });
  member = $role({ name: "member", permissions: [] });
}

class Rows {
  users = $repository(users);
  messages = $repository(aiMessageEntity);
}

const ALICE = "00000000-0000-4000-8000-00000000a11c";
const BOB = "00000000-0000-4000-8000-000000000b0b";

const as = (role: string): { user: UserAccountToken } => ({
  user: { id: ALICE, realm: "default", roles: [role] },
});

const boot = async (database: "sqlite" | "postgres") => {
  const alepha = (
    database === "sqlite"
      ? Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } })
      : Alepha.create().with(AlephaOrmTestPostgres)
  )
    .with(AlephaSecurity)
    .with(AlephaApiAi);
  alepha.inject(Roles);
  const rows = alepha.inject(Rows);
  // A provider so the module starts; no turn runs here.
  alepha.inject(MemoryAiProvider);
  await alepha.start();
  return {
    rows,
    api: alepha.inject(AdminAiController),
    service: alepha.inject(AiConversationService),
    settings: alepha.inject(AiSettings),
    month: new Date(alepha.inject(DateTimeProvider).nowMillis())
      .toISOString()
      .slice(0, 7),
  };
};

/**
 * Alice: two conversations, two models, a cache read. Bob: one call on a
 * model nobody priced.
 */
const seed = async (service: AiConversationService) => {
  const a1 = await service.create(ALICE, "first");
  await service.append(a1, 0, { role: "user", content: "q" });
  await service.append(
    a1,
    1,
    { role: "assistant", content: "a" },
    {
      usage: {
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        cachedInputTokens: 500_000,
      },
      model: "big",
    },
  );
  const a2 = await service.create(ALICE, "second");
  await service.append(
    a2,
    0,
    { role: "assistant", content: "b" },
    { usage: { inputTokens: 2_000, outputTokens: 1_000 }, model: "small" },
  );
  const b1 = await service.create(BOB, "third");
  await service.append(
    b1,
    0,
    { role: "assistant", content: "c" },
    { usage: { inputTokens: 300, outputTokens: 30 }, model: "mystery" },
  );
};

describe("AdminAiController", () => {
  for (const database of ["sqlite", "postgres"] as const) {
    it(`sums the month per user, per model and per day, with the spend of priced models, on ${database}`, async ({
      expect,
    }) => {
      const { api, service, settings, rows, month } = await boot(database);
      await rows.users.create({
        id: ALICE,
        email: "alice@example.app",
        firstName: "Alice",
      });
      await seed(service);
      await settings.parameter.set({
        ...settings.current,
        currency: "EUR",
        prices: [
          { model: "big", input: 3, cachedInput: 0.3, output: 15 },
          { model: "small", input: 1, output: 5 },
        ],
      });

      const usage = await api.getAiUsage.run({ query: {} }, as("ai-reader"));

      expect(usage.month).toBe(month);
      expect(usage.currency).toBe("EUR");
      expect(usage.unpricedModels).toEqual(["mystery"]);
      expect(usage.totals).toMatchObject({
        inputTokens: 1_002_300,
        outputTokens: 101_030,
        cachedInputTokens: 500_000,
        calls: 3,
        conversations: 3,
        users: 2,
      });
      // Bob's model has no price, so no total claims to be the whole spend.
      expect(usage.totals.cost).toBeUndefined();

      const big = usage.byModel.find((m) => m.model === "big");
      // 500k fresh input at 3, 500k cached at 0.3, 100k out at 15, per
      // million: 1.5 + 0.15 + 1.5.
      expect(big?.cost).toBeCloseTo(3.15, 6);
      expect(usage.byModel.map((m) => m.model)).toEqual([
        "big",
        "small",
        "mystery",
      ]);
      expect(
        usage.byModel.find((m) => m.model === "mystery")?.cost,
      ).toBeUndefined();

      const [alice, bob] = usage.byUser;
      expect(alice).toMatchObject({
        userId: ALICE,
        user: { email: "alice@example.app", firstName: "Alice" },
        conversations: 2,
        calls: 2,
        inputTokens: 1_002_000,
      });
      // 3.15 for big, 0.002 + 0.005 for small.
      expect(alice?.cost).toBeCloseTo(3.157, 6);
      // Bob has no account row: the id alone, and no spend.
      expect(bob).toMatchObject({ userId: BOB, conversations: 1, calls: 1 });
      expect(bob?.user).toBeUndefined();
      expect(bob?.cost).toBeUndefined();

      expect(usage.byDay).toHaveLength(1);
      expect(usage.byDay[0]).toMatchObject({
        inputTokens: 1_002_300,
        calls: 3,
      });
      expect(usage.byDay[0]?.day.startsWith(month)).toBe(true);
    });
  }

  it("reads another month empty, and tokens only when nothing is priced", async ({
    expect,
  }) => {
    const { api, service } = await boot("sqlite");
    await seed(service);

    const now = await api.getAiUsage.run({ query: {} }, as("ai-reader"));
    expect(now.totals.cost).toBeUndefined();
    expect(now.currency).toBe("USD");

    const past = await api.getAiUsage.run(
      { query: { month: "2001-02" } },
      as("ai-reader"),
    );
    expect(past).toMatchObject({
      month: "2001-02",
      from: "2001-02-01T00:00:00.000Z",
      to: "2001-03-01T00:00:00.000Z",
      byUser: [],
      byModel: [],
      byDay: [],
    });
    expect(past.totals).toMatchObject({ calls: 0, users: 0 });
  });

  it("counts a row in the month it was written, not the next", async ({
    expect,
  }) => {
    const { api, service, rows, month } = await boot("sqlite");
    await seed(service);
    const [year, index] = month.split("-").map(Number) as [number, number];
    const next = new Date(Date.UTC(year, index, 1));
    const later = await service.create(BOB, "next month");
    // The first millisecond of the next month: on the line, and past it.
    await rows.messages.create({
      conversationId: later.id,
      userId: BOB,
      seq: 0,
      role: "assistant",
      content: "d",
      model: "small",
      inputTokens: 7,
      outputTokens: 7,
      createdAt: next.toISOString(),
    });

    const before = await api.getAiUsage.run(
      { query: { month } },
      as("ai-reader"),
    );
    const after = await api.getAiUsage.run(
      { query: { month: next.toISOString().slice(0, 7) } },
      as("ai-reader"),
    );

    expect(before.totals.calls).toBe(3);
    expect(after.totals).toMatchObject({ calls: 1, inputTokens: 7 });
  });

  it("names every user of a month with more of them than D1 binds at once", async ({
    expect,
  }) => {
    const { api, service, rows } = await boot("sqlite");
    const ids = Array.from(
      { length: 150 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    for (const id of ids) {
      await rows.users.create({ id, email: `${id.slice(-3)}@example.app` });
      const conversation = await service.create(id, "t");
      await service.append(
        conversation,
        0,
        { role: "assistant", content: "x" },
        { usage: { inputTokens: 1, outputTokens: 1 }, model: "small" },
      );
    }

    const usage = await api.getAiUsage.run({ query: {} }, as("ai-reader"));

    expect(usage.byUser).toHaveLength(150);
    expect(usage.byUser.every((row) => row.user?.email)).toBe(true);
  });

  it("refuses a reader without admin:ai:read", async ({ expect }) => {
    const { api } = await boot("sqlite");

    await expect(
      api.getAiUsage.run({ query: {} }, as("member")),
    ).rejects.toThrow(ForbiddenError);
  });
});
