import {
  DashboardMetricRegistry,
  type DashboardResolvable,
} from "@lore/core/api";
import { DashboardMetricCatalog } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LorePlanApi } from "../src/api/index.ts";
import { CostByAgentMetric } from "../src/api/services/CostByAgentMetric.ts";
import { CostPerQuestMetric } from "../src/api/services/CostPerQuestMetric.ts";
import { QuestUsageService } from "../src/api/services/QuestUsageService.ts";
import {
  createTestEpic,
  createTestProject,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * What a quest's cost reads into (#Q5138): an epic's total over its
 * quests, and the two dashboard metrics, self-reported dollars apart.
 */
describe("quest usage views", () => {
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
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const seed = async () => {
    const project = await createTestProject(alepha);
    const epic = await createTestEpic(alepha, project);
    const now = new Date().toISOString();
    const a = await createTestQuest(alepha, project, {
      epicId: epic.id,
      completedAt: now,
    });
    const b = await createTestQuest(alepha, project, {
      epicId: epic.id,
      completedAt: now,
    });
    const loose = await createTestQuest(alepha, project);
    const usage = alepha.inject(QuestUsageService);
    const user = { id: project.createdBy } as UserAccountToken;
    const add = (quest: { id: number; projectId: number }, input: object) =>
      usage.add(quest, { source: "measured", ...input } as never, user);
    await add(a, {
      agent: "claude",
      model: "claude-opus-5-5",
      outputTokens: 10,
      costUsd: 3,
      costKind: "api-equivalent",
    });
    await add(b, {
      agent: "copilot",
      outputTokens: 10,
      costUsd: 1,
      costKind: "billed",
    });
    await add(b, {
      agent: "gemini-cli",
      outputTokens: 10,
      costUsd: 0.8,
      costKind: "api-equivalent",
      source: "self-reported",
    });
    // A completed quest whose only entry has no price: not a $0 quest.
    const unpriced = await createTestQuest(alepha, project, {
      completedAt: now,
    });
    await add(unpriced, { agent: "copilot", model: "gpt-5", outputTokens: 10 });
    await add(loose, {
      agent: "claude",
      outputTokens: 10,
      costUsd: 5,
      costKind: "billed",
    });
    return { project, epic, usage };
  };

  const resolvable = (project: { id: number; slug?: string }) =>
    ({
      card: { id: 1, scope: { kind: "projects", projectIds: [project.id] } },
      scope: { projectIds: [project.id], projects: [project] },
      filters: {},
      windowDays: 30,
    }) as unknown as DashboardResolvable;

  it("sums an epic over its own quests, self-reported apart", async ({
    expect,
  }) => {
    const { epic, usage } = await seed();
    const result = await usage.epicUsageOf(epic);
    expect(result.quests).toBe(2);
    expect(result.total.costUsd).toBe(4);
    expect(result.total.selfReported.costUsd).toBe(0.8);
  });

  it("gives the cost per completed quest, over the quests with usage", async ({
    expect,
  }) => {
    const { project } = await seed();
    const out = await alepha
      .inject(CostPerQuestMetric)
      .resolveAll([resolvable(project)]);
    expect(out.get(1)).toMatchObject({
      value: 2,
      unit: "usd",
      detail: { quests: 2, totalUsd: 4, selfReportedUsd: 0.8 },
    });
  });

  it("breaks the window's dollars down by agent and model", async ({
    expect,
  }) => {
    const { project } = await seed();
    const out = await alepha
      .inject(CostByAgentMetric)
      .resolveAll([resolvable(project)]);
    const value = out.get(1)!;
    expect(value.value).toBe(9);
    expect(value.rows!.map((it) => [it.title, it.meta])).toEqual([
      ["claude", "$5.00"],
      ["claude · claude-opus-5-5", "$3.00"],
      ["copilot", "$1.00"],
      // No price: unknown, never $0.
      ["copilot · gpt-5", "?"],
    ]);
    expect(value.detail).toMatchObject({ selfReportedUsd: 0.8 });
  });

  it("offers and computes the cost tiles only in a project with the Cost option (#Q5219)", async ({
    expect,
  }) => {
    const catalog = alepha.inject(DashboardMetricCatalog);
    const registry = alepha.inject(DashboardMetricRegistry);
    const plan = (options: Record<string, boolean>) =>
      new Map([[7, [{ key: "plan", options }]]]) as never;
    for (const key of ["costPerQuest", "costByAgent"]) {
      const descriptor = catalog.get(key);
      expect(descriptor.needs).toEqual({ capability: "plan", option: "cost" });
      expect(registry.answers(descriptor, 7, plan({}))).toBe(false);
      expect(registry.answers(descriptor, 7, plan({ cost: false }))).toBe(
        false,
      );
      expect(registry.answers(descriptor, 7, plan({ cost: true }))).toBe(true);
    }
  });

  it("records usage with the option off, so turning it on shows the history (#Q5219)", async ({
    expect,
  }) => {
    // Seeded projects have no Cost option: recording works all the same.
    const { epic, usage } = await seed();
    expect((await usage.epicUsageOf(epic)).quests).toBe(2);
  });
});
