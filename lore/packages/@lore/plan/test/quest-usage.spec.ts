import { ProjectController } from "@lore/core/api";
import { jobKeys } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, it } from "vitest";

import { LorePlanApi } from "../src/api/index.ts";
import { QuestTools } from "../src/mcp/index.ts";
import { LorePlanMcp } from "../src/mcp/index.ts";

class Keys {
  public readonly rows = $repository(jobKeys);
}

/**
 * What working a quest cost (#E212, #Q5134): entries added over MCP at any
 * time, `quest_complete`'s `usage`, the total with self-reported entries
 * apart, and the refusal a job key gets.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(AlephaMcp);
  alepha.with(LorePlanApi);
  alepha.with(LorePlanMcp);

  const questTools = alepha.inject(QuestTools);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  const keys = alepha.inject(Keys);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const OWNER = owner.id;

  const call = (
    tool: any,
    params: Record<string, unknown>,
    apiKeyId?: string,
  ) =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: OWNER, roles: ["user"] });
      if (apiKeyId) {
        alepha.store.set("alepha.http.request", {
          user: {
            id: OWNER,
            roles: ["user"],
            credential: { type: "api-key", id: apiKeyId },
          },
        } as never);
      }
      return tool.execute(params);
    });

  const created = await alepha.context.run(() => {
    alepha.store.set(currentUserAtom, { id: OWNER, roles: ["user"] });
    return projectApi.createProject({ body: { title: "Acme" } });
  });

  const forge = (accept = true) =>
    call(questTools.quest_create, {
      project: created.id,
      title: "Wire the pipeline",
      description: "x",
      area: "core",
      priority: "medium",
      accept,
    });

  const jobKey = async () => {
    const apiKeyId = crypto.randomUUID();
    await keys.rows.create({
      apiKeyId,
      jobId: crypto.randomUUID(),
      projectId: created.id,
      userId: OWNER,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    return apiKeyId;
  };

  return { questTools, call, forge, jobKey };
};

describe("quest usage entries", () => {
  it("adds an entry and reads it back on quest_get with its total", async ({
    expect,
  }) => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();

    const added = await call(questTools.quest_usage_add, {
      id: quest.id,
      agent: "claude",
      model: "claude-opus-4-5",
      inputTokens: 1200,
      outputTokens: 800,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 4000,
      turns: 12,
      costUsd: 1.25,
      costKind: "api-equivalent",
      source: "measured",
    });
    expect(added.entry).toMatchObject({
      agent: "claude",
      model: "claude-opus-4-5",
      cacheReadTokens: 50_000,
      source: "measured",
      costKind: "api-equivalent",
    });
    expect(added.total.costUsd).toBe(1.25);

    const read = await call(questTools.quest_get, { id: quest.id });
    expect(read.usage.entries).toHaveLength(1);
    expect(read.usage.total).toMatchObject({
      entries: 1,
      costUsd: 1.25,
      apiEquivalentUsd: 1.25,
      billedUsd: 0,
      inputTokens: 1200,
      cacheReadTokens: 50_000,
      unpriced: 0,
    });
  });

  it("leaves usage out of quest_get when nothing was recorded", async ({
    expect,
  }) => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();
    const read = await call(questTools.quest_get, { id: quest.id });
    expect(read.usage).toBeUndefined();
  });

  it("records usage passed to quest_complete, and after the close", async ({
    expect,
  }) => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();

    await call(questTools.quest_complete, {
      id: quest.id,
      usage: [
        {
          agent: "claude",
          model: "claude-opus-4-5",
          outputTokens: 500,
          costUsd: 2,
          costKind: "billed",
          source: "measured",
        },
        {
          agent: "claude",
          model: "claude-haiku-4-5",
          outputTokens: 100,
          source: "measured",
        },
      ],
    });
    // A review session after the close.
    await call(questTools.quest_usage_add, {
      id: quest.id,
      agent: "copilot",
      requests: 3,
      source: "measured",
    });

    const read = await call(questTools.quest_get, { id: quest.id });
    expect(read.status).toBe("completed");
    expect(read.usage.entries.map((it: any) => it.agent)).toEqual([
      "claude",
      "claude",
      "copilot",
    ]);
    expect(read.usage.total).toMatchObject({
      entries: 3,
      costUsd: 2,
      billedUsd: 2,
      // Two entries carry no dollars: missing, never $0.
      unpriced: 2,
      outputTokens: 600,
      requests: 3,
    });
  });

  it("sums self-reported entries apart from the headline", async ({
    expect,
  }) => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();

    await call(questTools.quest_usage_add, {
      id: quest.id,
      agent: "claude",
      outputTokens: 100,
      costUsd: 3.4,
      costKind: "api-equivalent",
      source: "measured",
    });
    const result = await call(questTools.quest_usage_add, {
      id: quest.id,
      agent: "gemini-cli",
      outputTokens: 40,
      costUsd: 0.8,
      costKind: "api-equivalent",
      source: "self-reported",
    });

    expect(result.total.costUsd).toBe(3.4);
    expect(result.total.outputTokens).toBe(100);
    expect(result.total.selfReported).toMatchObject({
      entries: 1,
      costUsd: 0.8,
      outputTokens: 40,
    });
  });

  it("refuses an entry with no figure, or dollars that do not say what they are", async ({
    expect,
  }) => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();

    await expect(
      call(questTools.quest_usage_add, {
        id: quest.id,
        agent: "claude",
        source: "self-reported",
      }),
    ).rejects.toThrow(/at least one figure/);
    await expect(
      call(questTools.quest_usage_add, {
        id: quest.id,
        agent: "claude",
        costUsd: 1,
        source: "measured",
      }),
    ).rejects.toThrow(/costKind/);
    await expect(
      call(questTools.quest_usage_add, {
        id: quest.id,
        agent: "claude",
        outputTokens: 1,
        costKind: "billed",
        source: "measured",
      }),
    ).rejects.toThrow(/needs `costUsd`/);
  });

  it("refuses a job key a measured or self-reported entry, and says why", async ({
    expect,
  }) => {
    const { questTools, call, forge, jobKey } = await setup();
    const quest = await forge();
    const key = await jobKey();

    await expect(
      call(
        questTools.quest_usage_add,
        {
          id: quest.id,
          agent: "claude",
          outputTokens: 10,
          source: "measured",
        },
        key,
      ),
    ).rejects.toThrow(/count the same work twice/);

    // quest_complete with usage is refused before the quest completes.
    await expect(
      call(
        questTools.quest_complete,
        {
          id: quest.id,
          usage: [{ agent: "claude", outputTokens: 10, source: "measured" }],
        },
        key,
      ),
    ).rejects.toThrow(/count the same work twice/);
    const read = await call(questTools.quest_get, { id: quest.id });
    expect(read.status).toBe("in_progress");
    expect(read.usage).toBeUndefined();
  });
});
