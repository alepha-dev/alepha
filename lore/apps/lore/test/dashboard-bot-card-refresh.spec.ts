import { AgentJobs, ProjectSecurityService } from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { RankService } from "alepha/api/organizations";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A scheduled prompt that keeps a Bot card fresh (#Q5931): over MCP, with the
 * key of the job it started and the rights of the member it runs as.
 */
describe("a job refreshes a Bot card (#Q5931)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld();
  });

  afterEach(async () => {
    await w.stop();
  });

  const memberWith = async (
    permissions: string[],
  ): Promise<UserAccountToken> => {
    const organizationId = await w.alepha
      .inject(ProjectSecurityService)
      .organizationIdOf(w.projectId);
    const key = `rank-${crypto.randomUUID().slice(0, 8)}`;
    await w.alepha
      .inject(RankService)
      .save(organizationId, { key, name: key, permissions }, w.owner);
    const user = await w.entities.users.create({ roles: ["user"] });
    await createTestMemberByProjectId(w.alepha, w.projectId, user.id, {
      rank: key,
    });
    return { id: user.id, roles: ["user"] };
  };

  /**
   * The key of a job outside any chat, run as `user`.
   */
  const jobKey = async (user: UserAccountToken): Promise<string> => {
    const job = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Refresh the CI tile",
      source: { mode: "none" },
      startedBy: user.id,
      subjectType: "manual",
      subjectId: `refresh-${user.id}`,
    });
    return w.keyOf(job.id);
  };

  const card = (value: number) => ({
    v: 1,
    title: "CI",
    blocks: [
      {
        type: "stat",
        label: "Median run",
        value,
        source: { tool: "ci_run_list" },
      },
    ],
  });

  const answer = (it: Awaited<ReturnType<AutomationWorld["mcp"]>>) =>
    JSON.parse(it.result?.content?.[0]?.text ?? "{}");

  it("adds the tile, then updates it in place by its id, when its owner has project:update", async ({
    expect,
  }) => {
    const owner = await memberWith([
      "project:read",
      "project:update",
      "machine:read",
    ]);
    const key = await jobKey(owner);
    const added = await w.mcp(key, "dashboard_card_add", {
      project: w.projectId,
      metric: "card",
      filters: { card: card(14) },
    });
    expect(added.result?.isError).not.toBe(true);
    const tile = answer(added);

    const updated = await w.mcp(key, "dashboard_card_update", {
      project: w.projectId,
      card: tile.id,
      filters: { card: card(11) },
    });
    expect(updated.result?.isError).not.toBe(true);
    // A job's own word: Lore verified none of it.
    expect(answer(updated)).toMatchObject({
      id: tile.id,
      filters: { card: card(11) },
      verified: false,
    });

    const listed = answer(
      await w.mcp(key, "dashboard_card_list", { project: w.projectId }),
    );
    expect(
      listed.cards.filter((it: { metric: string }) => it.metric === "card"),
    ).toHaveLength(1);
  });

  it("is refused once the tile is gone, which is how the bot learns it was removed", async ({
    expect,
  }) => {
    const key = await jobKey(w.owner);
    const tile = answer(
      await w.mcp(key, "dashboard_card_add", {
        project: w.projectId,
        metric: "card",
        filters: { card: card(14) },
      }),
    );
    await w.mcp(key, "dashboard_card_remove", {
      project: w.projectId,
      card: tile.id,
    });
    const late = await w.mcp(key, "dashboard_card_update", {
      project: w.projectId,
      card: tile.id,
      filters: { card: card(11) },
    });
    expect(late.result?.isError).toBe(true);
    expect(late.result?.content?.[0]?.text).toContain("Card not found");
  });

  it("is refused when its owner has no project:update", async ({ expect }) => {
    const tile = answer(
      await w.mcp(await jobKey(w.owner), "dashboard_card_add", {
        project: w.projectId,
        metric: "card",
        filters: { card: card(14) },
      }),
    );
    const reader = await memberWith(["project:read", "machine:read"]);
    const key = await jobKey(reader);
    // The key does work: only the write is refused.
    const listed = answer(
      await w.mcp(key, "dashboard_card_list", { project: w.projectId }),
    );
    expect(listed.cards.some((it: { id: number }) => it.id === tile.id)).toBe(
      true,
    );
    const refused = await w.mcp(key, "dashboard_card_update", {
      project: w.projectId,
      card: tile.id,
      filters: { card: card(11) },
    });
    expect(refused.result?.isError).toBe(true);
  });
});
