import { ProjectController } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import { QuestController } from "../src/api/controllers/QuestController.ts";
import { LorePlanApi } from "../src/api/index.ts";
import { QuestTools } from "../src/mcp/index.ts";
import { LorePlanMcp } from "../src/mcp/index.ts";

/**
 * The commit trail: "what shipped for #16" as a field on the quest rather
 * than a grep of the git log for its number.
 *
 * Same identity-injection shim as `quest-tools-comments.spec.ts`.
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
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const OWNER = owner.id;

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      return fn();
    });

  // mirrors quest-tools-comments.spec.ts's own tool-execute helper
  const call = (tool: any, params: Record<string, unknown>, userId = OWNER) =>
    asUser(userId, () => tool.execute(params));

  const project = await asUser(OWNER, () =>
    projectApi.createProject({ body: { title: "Test" } }),
  );

  const forge = (accept = false) =>
    call(questTools.quest_create, {
      project: project.id,
      title: "Wire the pipeline",
      description: "x",
      area: "core",
      priority: "medium",
      accept,
    });

  return {
    questTools,
    questApi: alepha.inject(QuestController),
    asOwner: <R>(fn: () => R) => asUser(OWNER, fn),
    project,
    call,
    forge,
    OWNER,
  };
};

describe("Lore MCP: quest commit trail", () => {
  it("records a commit and reads it back on quest_get", async () => {
    const { questTools, project, call, forge } = await setup();
    const quest = await forge();

    const result = await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: "448808EB4",
      message: "feat(lore): wire the pipeline",
      repo: "alepha-dev/alepha",
    });

    // Normalized to lowercase: git prints shas that way, and a trail
    // carrying one commit under two casings is worse than useless.
    expect(result.commits).toHaveLength(1);
    expect(result.commits[0].sha).toBe("448808eb4");
    expect(result.commits[0].message).toBe("feat(lore): wire the pipeline");
    expect(result.commits[0].repo).toBe("alepha-dev/alepha");
    expect(result.commits[0].at).toBeTruthy();

    const read = await call(questTools.quest_get, { id: quest.id });
    expect(read.commits).toHaveLength(1);

    const list = await call(questTools.quest_list, { project: project.id });
    expect(list.quests[0].commitCount).toBe(1);
  });

  it("is empty rather than absent on a quest nothing shipped for", async () => {
    const { questTools, project, call, forge } = await setup();
    await forge();

    const list = await call(questTools.quest_list, { project: project.id });
    expect(list.quests[0].commitCount).toBe(0);
  });

  it("dedupes on the sha, whatever the casing", async () => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();

    await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: "448808eb4",
    });
    const again = await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: "448808EB4",
      message: "same commit, shouting",
    });

    expect(again.commits).toHaveLength(1);
    // One entry; a repeat only fills in what it says more of (#Q4876).
    expect(again.commits[0].sha).toBe("448808eb4");
    expect(again.commits[0].message).toBe("same commit, shouting");
  });

  it("dedupes a short sha after its full one, keeping the full sha and the longer message (#Q4876)", async () => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();
    const full = "e3e9b7a090e51595f410ab36fab2fa5f2100c9dc";

    await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: full,
      message: "feat: the whole subject, as GitHub records it",
    });
    const again = await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: "E3E9B7A090",
      message: "feat: short",
    });

    expect(again.commits).toHaveLength(1);
    expect(again.commits[0].sha).toBe(full);
    expect(again.commits[0].message).toBe(
      "feat: the whole subject, as GitHub records it",
    );
  });

  it("dedupes a full sha after its short one, keeping the full sha and the longer message (#Q4876)", async () => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();
    const full = "e3e9b7a090e51595f410ab36fab2fa5f2100c9dc";

    await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: "e3e9b7a090",
      message: "feat: the subject an agent typed out in full",
    });
    const again = await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: full,
      message: "feat: short",
    });

    expect(again.commits).toHaveLength(1);
    expect(again.commits[0].sha).toBe(full);
    expect(again.commits[0].message).toBe(
      "feat: the subject an agent typed out in full",
    );

    // Another commit sharing no prefix is its own entry.
    const other = await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: "1234567abc",
    });
    expect(other.commits).toHaveLength(2);
  });

  it("refuses something that is not a sha", async () => {
    const { questTools, call, forge } = await setup();
    const quest = await forge();

    await expect(
      call(questTools.quest_commit_add, { id: quest.id, sha: "not-a-sha" }),
    ).rejects.toThrow();
  });

  it("accepts commits at completion and afterwards", async () => {
    const { questTools, call, forge } = await setup();
    const quest = await forge(true);

    await call(questTools.quest_complete, {
      id: quest.id,
      message: "shipped",
      commits: [{ sha: "aaaaaaa", message: "the main change" }],
    });

    // The sha that only turns up after the merge, recorded on a quest that
    // is already closed.
    const later = await call(questTools.quest_commit_add, {
      id: quest.id,
      sha: "bbbbbbb",
      message: "the follow-up fix",
    });

    expect(later.commits.map((c: any) => c.sha)).toEqual([
      "aaaaaaa",
      "bbbbbbb",
    ]);
  });

  /**
   * What a quest cost is no longer recorded (#Q6609), but an older CLI or an
   * agent whose instructions still name `usage` keeps sending it.
   */
  it("completes a quest for a caller that still sends usage", async () => {
    const { questTools, call, forge, asOwner, questApi } = await setup();
    const usage = [
      { agent: "claude", outputTokens: 12, source: "self-reported" },
    ];

    const overMcp = await forge(true);
    await call(questTools.quest_complete, { id: overMcp.id, usage });
    const overHttp = await forge(true);
    await asOwner(() =>
      questApi.completeQuest({
        params: { id: overHttp.id },
        body: { usage } as object,
      }),
    );

    for (const { id } of [overMcp, overHttp]) {
      const read = await call(questTools.quest_get, { id });
      expect(read.completedAt).toBeTruthy();
      expect(read).not.toHaveProperty("usage");
    }
  });
});
