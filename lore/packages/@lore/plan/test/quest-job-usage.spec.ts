import type { HostJobSummary } from "@lore/core/api";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LorePlanApi } from "../src/api/index.ts";
import { ModelPriceService } from "../src/api/services/ModelPriceService.ts";
import { QuestUsageService } from "../src/api/services/QuestUsageService.ts";
import {
  createTestProject,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * An agent job's totals become usage entries on the quests it worked
 * (#Q5135): one entry per model, the cache apart, billed only on an API-key
 * account, shared by time across the quests of a multi-quest job, and
 * written once per job.
 */
describe("QuestJobUsage", () => {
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

  const jobOf = (
    projectId: number,
    overrides: Partial<HostJobSummary> = {},
  ): HostJobSummary => ({
    id: crypto.randomUUID(),
    projectId,
    kind: "agent",
    status: "succeeded",
    queuedAt: "2026-12-15T10:00:00.000Z",
    startedAt: "2026-12-15T10:00:00.000Z",
    endedAt: "2026-12-15T11:00:00.000Z",
    input: { prompt: "x", timeoutSeconds: 3600 } as never,
    ...overrides,
  });

  const step = (shortId: number, acceptedAt: string, completedAt?: string) => ({
    shortId,
    title: `Q${shortId}`,
    acceptedAt,
    ...(completedAt ? { completedAt } : {}),
    objectives: { total: 1, done: 1, waived: 0 },
  });

  const stepsOf = (quests: ReturnType<typeof step>[]) => ({
    unit: "quest" as const,
    total: quests.length,
    done: quests.length,
    quests,
    pending: [],
    stepTimes: [],
  });

  const end = (
    job: HostJobSummary,
    totals: Record<string, unknown> | undefined,
    steps: ReturnType<typeof stepsOf> | undefined,
  ) =>
    alepha.events.emit("host:job:ended", {
      job,
      ...(totals ? { totals: totals as never } : {}),
      ...(steps ? { steps } : {}),
    });

  const usageOf = (questId: number) =>
    alepha.inject(QuestUsageService).usageOf(questId);

  it("writes one entry per model on the quest a job worked, billed on an API key", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const quest = await createTestQuest(alepha, project, { shortId: 7 });
    const job = jobOf(project.id);

    await end(
      job,
      {
        turns: 9,
        inputTokens: 1210,
        outputTokens: 70,
        cacheReadTokens: 1000,
        cacheWriteTokens: 200,
        costUsd: 1.5,
        agent: "claude",
        accountEnv: "ANTHROPIC_API_KEY",
        models: [
          {
            model: "claude-haiku-5-5",
            inputTokens: 2,
            outputTokens: 10,
            costUsd: 0.1,
          },
          {
            model: "claude-opus-5-5",
            inputTokens: 8,
            outputTokens: 60,
            cacheReadTokens: 1000,
            cacheWriteTokens: 200,
            costUsd: 1.4,
          },
        ],
      },
      stepsOf([step(7, "2026-12-15T10:05:00.000Z")]),
    );

    const usage = await usageOf(quest.id);
    expect(usage.entries).toHaveLength(2);
    const opus = usage.entries.find((it) => it.model === "claude-opus-5-5")!;
    expect(opus).toMatchObject({
      agent: "claude",
      source: "job",
      costKind: "billed",
      jobId: job.id,
      inputTokens: 8,
      cacheReadTokens: 1000,
      cacheWriteTokens: 200,
      // Turns and duration ride on the main model only.
      turns: 9,
      durationSec: 3600,
    });
    expect(opus.split).toBeUndefined();
    const haiku = usage.entries.find((it) => it.model === "claude-haiku-5-5")!;
    expect(haiku.turns).toBeUndefined();
    expect(usage.total).toMatchObject({
      costUsd: 1.5,
      billedUsd: 1.5,
      turns: 9,
    });
  });

  it("keeps fresh input apart from the cache, and marks a subscription's dollars API-equivalent", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const quest = await createTestQuest(alepha, project, { shortId: 3 });

    await end(
      jobOf(project.id, { input: { model: "gpt-5" } as never }),
      {
        inputTokens: 1000,
        cacheReadTokens: 600,
        cacheWriteTokens: 100,
        outputTokens: 50,
        costUsd: 0.4,
        agent: "copilot",
        accountEnv: "COPILOT_GITHUB_TOKEN",
      },
      stepsOf([step(3, "2026-12-15T10:05:00.000Z")]),
    );

    const [entry] = (await usageOf(quest.id)).entries;
    expect(entry).toMatchObject({
      agent: "copilot",
      model: "gpt-5",
      inputTokens: 300,
      cacheReadTokens: 600,
      cacheWriteTokens: 100,
      costKind: "api-equivalent",
      costUsd: 0.4,
    });
  });

  it("splits a multi-quest job by each quest's window, marked, adding up to the whole", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const a = await createTestQuest(alepha, project, { shortId: 1 });
    const b = await createTestQuest(alepha, project, { shortId: 2 });

    await end(
      jobOf(project.id),
      { inputTokens: 1001, outputTokens: 301, costUsd: 3, agent: "claude" },
      stepsOf([
        // 30 minutes, then 15 minutes left open until the job's end.
        step(1, "2026-12-15T10:00:00.000Z", "2026-12-15T10:30:00.000Z"),
        step(2, "2026-12-15T10:45:00.000Z"),
      ]),
    );

    const [ea] = (await usageOf(a.id)).entries;
    const [eb] = (await usageOf(b.id)).entries;
    expect(ea!.split).toBe("time");
    expect(eb!.split).toBe("time");
    expect(ea!.costUsd).toBeCloseTo(2);
    expect(eb!.costUsd).toBeCloseTo(1);
    expect(ea!.inputTokens! + eb!.inputTokens!).toBe(1001);
    expect(ea!.outputTokens! + eb!.outputTokens!).toBe(301);
    expect(ea!.costKind).toBe("api-equivalent");
  });

  it("splits a Claude job by what its transcript says each quest's window spent (#Q5165)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const a = await createTestQuest(alepha, project, { shortId: 1 });
    const b = await createTestQuest(alepha, project, { shortId: 2 });
    const bucket = (at: string, model: string, outputTokens: number) => ({
      at,
      model,
      inputTokens: 0,
      outputTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });

    await end(
      jobOf(project.id),
      {
        outputTokens: 1000,
        costUsd: 4,
        agent: "claude",
        models: [
          { model: "claude-opus-5-5", outputTokens: 900, costUsd: 3.6 },
          { model: "claude-haiku-5-5", outputTokens: 100, costUsd: 0.4 },
        ],
        timeline: [
          // Setup before the first accept: the nearest quest, the first.
          bucket("2026-12-15T09:59:00.000Z", "claude-opus-5-5", 100),
          bucket("2026-12-15T10:10:00.000Z", "claude-opus-5-5", 200),
          bucket("2026-12-15T10:40:00.000Z", "claude-opus-5-5", 600),
          // Haiku only worked the second quest.
          bucket("2026-12-15T10:41:00.000Z", "claude-haiku-5-5", 100),
        ],
      },
      stepsOf([
        // Half the time each: a time split would give each half.
        step(1, "2026-12-15T10:00:00.000Z", "2026-12-15T10:30:00.000Z"),
        step(2, "2026-12-15T10:30:00.000Z", "2026-12-15T11:00:00.000Z"),
      ]),
    );

    const ea = (await usageOf(a.id)).entries;
    const eb = (await usageOf(b.id)).entries;
    expect(ea.map((it) => it.model)).toEqual(["claude-opus-5-5"]);
    expect(ea[0]).toMatchObject({ split: "message", outputTokens: 300 });
    expect(ea[0]!.costUsd).toBeCloseTo(1.2);
    const opus = eb.find((it) => it.model === "claude-opus-5-5")!;
    const haiku = eb.find((it) => it.model === "claude-haiku-5-5")!;
    expect(opus).toMatchObject({ split: "message", outputTokens: 600 });
    expect(opus.costUsd).toBeCloseTo(2.4);
    expect(haiku).toMatchObject({ outputTokens: 100, costUsd: 0.4 });
  });

  it("gives each quest the tokens of each kind its own window spent (#Q5165)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const a = await createTestQuest(alepha, project, { shortId: 1 });
    const b = await createTestQuest(alepha, project, { shortId: 2 });
    await end(
      jobOf(project.id),
      {
        agent: "claude",
        costUsd: 2,
        models: [
          {
            model: "claude-opus-5-5",
            outputTokens: 20_000,
            cacheReadTokens: 1_000_000,
            costUsd: 2,
          },
        ],
        timeline: [
          {
            at: "2026-12-15T10:10:00.000Z",
            model: "claude-opus-5-5",
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 1_000_000,
            cacheWriteTokens: 0,
          },
          {
            at: "2026-12-15T10:40:00.000Z",
            model: "claude-opus-5-5",
            inputTokens: 0,
            outputTokens: 20_000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        ],
      },
      stepsOf([
        step(1, "2026-12-15T10:00:00.000Z", "2026-12-15T10:30:00.000Z"),
        step(2, "2026-12-15T10:30:00.000Z", "2026-12-15T11:00:00.000Z"),
      ]),
    );
    const [ea] = (await usageOf(a.id)).entries;
    const [eb] = (await usageOf(b.id)).entries;
    expect(ea).toMatchObject({ cacheReadTokens: 1_000_000, outputTokens: 0 });
    expect(eb).toMatchObject({ cacheReadTokens: 0, outputTokens: 20_000 });
    // Equal weights: the dollars are halved.
    expect(ea!.costUsd).toBeCloseTo(1);
  });

  it("writes nothing twice, nothing without totals, and nothing for a job with no quest", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const quest = await createTestQuest(alepha, project, { shortId: 4 });
    const job = jobOf(project.id);
    const totals = { outputTokens: 10, agent: "claude" };
    const steps = stepsOf([step(4, "2026-12-15T10:05:00.000Z")]);

    await end(job, totals, steps);
    await end(job, totals, steps);
    // A rerun is another job: its own entry.
    await end(jobOf(project.id), totals, steps);
    // An older Bay, or a job that accepted no quest.
    await end(jobOf(project.id), undefined, steps);
    await end(jobOf(project.id), totals, undefined);

    expect((await usageOf(quest.id)).entries).toHaveLength(2);
  });

  it("batches writes and model price lookups for 12+ quests without db.repeated-query (#Q5495)", async ({
    expect,
  }) => {
    const violations = alepha.inject(RuntimeViolationRecorder);
    const rules = alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;

    const project = await createTestProject(alepha);
    const questRows = [];
    for (let i = 1; i <= 12; i += 1) {
      questRows.push(await createTestQuest(alepha, project, { shortId: i }));
    }

    const prices = alepha.inject(ModelPriceService);
    const sonnetPrice = await prices.create({
      model: "claude-sonnet-5-5",
      aliases: ["claude-sonnet-5.5"],
      inputPerMTok: 3,
      outputPerMTok: 15,
    });

    const questSteps = questRows.map((q, index) => {
      const start = new Date(Date.UTC(2026, 11, 15, 10, index * 5, 0));
      const finish = new Date(Date.UTC(2026, 11, 15, 10, (index + 1) * 5, 0));
      return step(q.shortId, start.toISOString(), finish.toISOString());
    });

    violations.clear();

    // 1) Client-side priced job spanning 12 quests across 2 models (24 entries).
    await rules.runUnit({ kind: "message", route: "/ws/machines" }, () =>
      end(
        jobOf(project.id),
        {
          agent: "claude",
          turns: 24,
          costUsd: 12,
          models: [
            {
              model: "claude-opus-5-5",
              inputTokens: 1200,
              outputTokens: 600,
              costUsd: 9.6,
            },
            {
              model: "claude-haiku-5-5",
              inputTokens: 240,
              outputTokens: 120,
              costUsd: 2.4,
            },
          ],
        },
        stepsOf(questSteps),
      ),
    );
    violations.expectNone("db.repeated-query");

    let opusTotal = 0;
    let haikuTotal = 0;
    for (const q of questRows) {
      const { entries } = await usageOf(q.id);
      expect(entries).toHaveLength(2);
      const opus = entries.find((e) => e.model === "claude-opus-5-5")!;
      const haiku = entries.find((e) => e.model === "claude-haiku-5-5")!;
      expect(opus.split).toBe("time");
      expect(haiku.split).toBe("time");
      opusTotal += opus.costUsd ?? 0;
      haikuTotal += haiku.costUsd ?? 0;
    }
    expect(opusTotal).toBeCloseTo(9.6);
    expect(haikuTotal).toBeCloseTo(2.4);

    // 2) Unpriced job spanning 12 quests priced via ModelPriceService (alias).
    violations.clear();
    await rules.runUnit({ kind: "message", route: "/ws/machines" }, () =>
      end(
        jobOf(project.id, { input: { model: "claude-sonnet-5.5" } as never }),
        {
          agent: "acp",
          inputTokens: 12_000_000,
          outputTokens: 1_200_000,
        },
        stepsOf(questSteps),
      ),
    );
    violations.expectNone("db.repeated-query");

    let pricedTotal = 0;
    for (const q of questRows) {
      const { entries } = await usageOf(q.id);
      const sonnet = entries.find((e) => e.model === "claude-sonnet-5.5")!;
      expect(sonnet).toMatchObject({
        costKind: "api-equivalent",
        priceRef: sonnetPrice.id,
        inputTokens: 1_000_000,
        outputTokens: 100_000,
      });
      // 1M * $3 + 0.1M * $15 = $4.50 per quest
      expect(sonnet.costUsd).toBeCloseTo(4.5);
      pricedTotal += sonnet.costUsd ?? 0;
    }
    expect(pricedTotal).toBeCloseTo(54);
  });
});
