import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { AdminModelPriceController } from "../src/api/controllers/AdminModelPriceController.ts";
import { LorePlanApi } from "../src/api/index.ts";
import { ModelPriceService } from "../src/api/services/ModelPriceService.ts";
import { QuestUsageService } from "../src/api/services/QuestUsageService.ts";
import {
  createTestProject,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * The model price table (#Q5136): an entry with tokens and no dollars is
 * priced at write time from its model's row, exact id then alias; a price
 * change recomputes nothing; adding a row prices what was left unknown.
 */
describe("ModelPriceService", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    alepha.inject(WorkTestEntities);
    alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const OPUS = {
    model: "claude-opus-5-5",
    aliases: ["claude-opus-5.5"],
    inputPerMTok: 4,
    outputPerMTok: 20,
    cacheReadPerMTok: 0.2,
    cacheWritePerMTok: 5,
  };

  const setup = async () => {
    const project = await createTestProject(alepha);
    const quest = await createTestQuest(alepha, project);
    const user = { id: project.createdBy } as UserAccountToken;
    const usage = alepha.inject(QuestUsageService);
    const add = (input: Record<string, unknown>) =>
      usage.add(
        quest,
        { agent: "claude", source: "measured", ...input } as never,
        user,
      );
    return {
      quest,
      add,
      usage,
      prices: alepha.inject(ModelPriceService),
    };
  };

  it("prices an entry with tokens and no dollars, by exact id or alias", async ({
    expect,
  }) => {
    const { add, prices } = await setup();
    const row = await prices.create(OPUS);

    const exact = await add({
      model: "claude-opus-5-5",
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 200_000,
    });
    // 4 + 2 + 0.2 + 1
    expect(exact).toMatchObject({
      costUsd: 7.2,
      costKind: "api-equivalent",
      priceRef: row.id,
    });

    const alias = await add({ model: "claude-opus-5.5", outputTokens: 50_000 });
    expect(alias.costUsd).toBe(1);

    // Dollars the agent gave are kept as they are.
    const billed = await add({
      model: "claude-opus-5-5",
      outputTokens: 50_000,
      costUsd: 3,
      costKind: "billed",
    });
    expect(billed).toMatchObject({ costUsd: 3, costKind: "billed" });
    expect(billed.priceRef).toBeUndefined();
  });

  it("leaves an unknown model unknown, and prices it once its row is added", async ({
    expect,
  }) => {
    const { add, prices, quest, usage } = await setup();
    const entry = await add({ model: "claude-opus-5-5", outputTokens: 50_000 });
    expect(entry.costKind).toBe("unknown");
    expect(entry.costUsd ?? undefined).toBeUndefined();

    await prices.create(OPUS);
    const [after] = (await usage.usageOf(quest.id)).entries;
    expect(after).toMatchObject({ costUsd: 1, costKind: "api-equivalent" });
  });

  it("recomputes nothing already priced when a price changes", async ({
    expect,
  }) => {
    const { add, prices, quest, usage } = await setup();
    const row = await prices.create(OPUS);
    await add({ model: "claude-opus-5-5", outputTokens: 50_000 });

    await prices.update(row.id, { ...OPUS, outputPerMTok: 40 });
    const [entry] = (await usage.usageOf(quest.id)).entries;
    expect(entry!.costUsd).toBe(1);
    const next = await add({ model: "claude-opus-5-5", outputTokens: 50_000 });
    expect(next.costUsd).toBe(2);
  });

  it("refuses an id another row already prices", async ({ expect }) => {
    const { prices } = await setup();
    await prices.create(OPUS);
    await expect(
      prices.create({ ...OPUS, model: "other", aliases: ["claude-opus-5.5"] }),
    ).rejects.toThrow(/already priced/);
  });

  it("adds quest usage entries inside a request without tripping db.unbounded-read (#Q5360)", async ({
    expect,
  }) => {
    const { add, prices } = await setup();
    const row = await prices.create(OPUS);

    const violations = alepha.inject(RuntimeViolationRecorder);
    const rules = alepha.inject(RuntimeRulesProvider);
    violations.clear();

    const exact = await rules.runUnit(
      { kind: "request", route: "POST /api/addQuestUsage/:id" },
      () => add({ model: "claude-opus-5-5", outputTokens: 50_000 }),
    );
    expect(exact).toMatchObject({
      costUsd: 1,
      costKind: "api-equivalent",
      priceRef: row.id,
    });

    const alias = await rules.runUnit(
      { kind: "request", route: "POST /api/addQuestUsage/:id" },
      () => add({ model: "claude-opus-5.5", outputTokens: 50_000 }),
    );
    expect(alias).toMatchObject({
      costUsd: 1,
      costKind: "api-equivalent",
      priceRef: row.id,
    });

    const unknown = await rules.runUnit(
      { kind: "request", route: "POST /api/addQuestUsage/:id" },
      () => add({ model: "unlisted-model", outputTokens: 50_000 }),
    );
    expect(unknown.costKind).toBe("unknown");
    expect(unknown.costUsd ?? undefined).toBeUndefined();

    violations.expectNone();
  });

  it("lists, creates, and updates model prices over HTTP without tripping db.unbounded-read (#Q5520)", async ({
    expect,
  }) => {
    const controller = alepha.inject(AdminModelPriceController);
    const admin = { id: crypto.randomUUID(), roles: ["admin"] };
    const violations = alepha.inject(RuntimeViolationRecorder);
    violations.clear();

    const created = await controller.createModelPrice.fetch(
      { body: OPUS },
      { user: admin },
    );
    expect(created.data.model).toBe(OPUS.model);

    const listed = await controller.findModelPrices.fetch({}, { user: admin });
    expect(listed.data.map((row) => row.model)).toContain(OPUS.model);

    const updated = await controller.updateModelPrice.fetch(
      {
        params: { id: created.data.id },
        body: {
          ...OPUS,
          aliases: ["claude-opus-5.5", "opus-5"],
          outputPerMTok: 25,
        },
      },
      { user: admin },
    );
    expect(updated.data.outputPerMTok).toBe(25);
    expect(updated.data.aliases).toEqual(["claude-opus-5.5", "opus-5"]);

    // Duplicate model or alias is still refused without a full-table scan.
    await expect(
      controller.createModelPrice.fetch(
        { body: { ...OPUS, model: "other", aliases: ["opus-5"] } },
        { user: admin },
      ),
    ).rejects.toThrow(/already priced/);

    violations.expectNone("db.unbounded-read");
  });
});
