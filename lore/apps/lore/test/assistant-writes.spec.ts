import { createTestProject } from "@lore/core/testing";
import { createTestQuest } from "@lore/plan/testing";
import { createTestFolio, KnowledgeTestEntities } from "@lore/remember/testing";
import { audits } from "alepha/api/audits";
import { $repository } from "alepha/orm";
import { describe, it } from "vitest";

import { LoreAiToolset } from "@/assistant/index.ts";

import { bootAssistant } from "./fixtures/bootAssistant.ts";

class AuditRows {
  public readonly audits = $repository(audits);
}

/**
 * The write tools (#Q3210, #Q4611): a reversible write in the project runs
 * at once and its result says what it wrote; a delete, a release's publish,
 * a feedback into another project and a prompt's run pause on a card, a
 * denial runs nothing, an approval runs the tool through its own action's
 * gate, and every answer is audited under the user and the call's project.
 */
describe("the assistant's write tools", () => {
  const boot = async () => {
    const ctx = await bootAssistant({
      enabled: "1",
      extra: (alepha) => {
        alepha.inject(AuditRows);
      },
    });
    const rows = ctx.alepha.inject(AuditRows);
    const project = await createTestProject(ctx.alepha, { title: "Acme" });
    const owner = await ctx.signIn(project.createdBy);
    const quest = await createTestQuest(ctx.alepha, project, {
      title: "Ship the dock",
    });
    const context = {
      route: "/acme",
      page: "project",
      data: { projectId: project.id, projectTitle: "Acme", language: "en" },
    };
    /**
     * One turn in which the model calls `name` with `input`, then says
     * "Done." if the call does not pause; returns the turn's events and
     * its conversation.
     */
    const turn = async (name: string, input: Record<string, unknown>) => {
      ctx.ai.script([{ type: "tool_call", id: "call-1", name, input }]);
      ctx.ai.script([{ type: "text", text: "Done." }]);
      const events = await ctx.read(
        await ctx.controller.chat.fetch({
          headers: owner.headers,
          body: { message: "please", context },
        }),
      );
      return {
        events,
        conversationId: events[0].conversationId!,
      };
    };
    const answer = async (
      conversationId: string,
      decision: "approve" | "deny",
    ) => {
      return ctx.read(
        await ctx.controller.resume.fetch({
          headers: owner.headers,
          params: { id: conversationId },
          body: { callId: "call-1", decision, context },
        }),
      );
    };
    return { ...ctx, rows, project, owner, quest, context, turn, answer };
  };

  it("offers every write, and only a delete, a publish, a feedback and a prompt's run wait on a card", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    expect(toolset.writes.map((entry) => toolset.nameOf(entry))).toEqual([
      "quest_create",
      "quest_comment_add",
      "quest_update",
      "quest_complete",
      "folio_create",
      // #Q4297: deletes and shelves too.
      "quest_accept",
      "quest_shelve",
      // #Q4819: handing a quest to a member.
      "quest_assign",
      "quest_delete",
      "epic_create",
      "release_publish",
      "feedback_accept",
      "feedback_reject",
      "folio_delete",
      "dashboard_card_add",
      "dashboard_card_update",
      "feedback_submit",
      // #Q4512: a prompt's run.
      "prompt_run",
      // #Q4547: a folio's update.
      "folio_update",
      // #Q4845: what applying a review answer writes.
      "epic_update",
      "epic_review_create",
    ]);
    const waiting = toolset.writes
      .map((entry) => toolset.nameOf(entry))
      .filter((name) => toolset.needsConfirmation({ name, method: "TOOL" }));
    expect(waiting).toEqual([
      "quest_delete",
      "release_publish",
      "folio_delete",
      "feedback_submit",
      "prompt_run",
    ]);
    // A read never waits, and a name the toolset does not know does.
    for (const entry of toolset.inProject) {
      const tool = entry.tool as { method?: string };
      const method = "method" in tool && tool.method ? tool.method : "TOOL";
      expect(
        toolset.needsConfirmation({ name: toolset.nameOf(entry), method }),
        toolset.nameOf(entry),
      ).toBe(false);
    }
    expect(toolset.needsConfirmation({ name: "nope", method: "TOOL" })).toBe(
      true,
    );
    await alepha.stop();
  });

  it("files a quest at once, with no card, and its result names what it wrote", async ({
    expect,
  }) => {
    const { alepha, entities, project, turn, rows } = await boot();
    const before = await entities.quests.count();

    const { events } = await turn("quest_create", {
      project: project.id,
      title: "Filed by the assistant",
      area: "api",
      priority: "low",
      description: "From the chat.",
    });
    expect(events.find((e) => e.type === "confirm")).toBeUndefined();
    expect(await entities.quests.count()).toBe(before + 1);
    const [filed] = await entities.quests.findMany({
      where: { title: { eq: "Filed by the assistant" } },
    });
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({
      name: "quest_create",
      isError: false,
      summary: `#Q${filed.shortId}`,
    });
    // No card, so no decision to audit.
    expect(
      await rows.audits.findMany({ where: { type: { eq: "assistant" } } }),
    ).toEqual([]);
    await alepha.stop();
  });

  it("comments at once through the tool's own gate, stored as agent-authored, client lore-ai", async ({
    expect,
  }) => {
    const { alepha, entities, project, quest, turn } = await boot();

    const { events } = await turn("quest_comment_add", {
      project: project.id,
      shortId: quest.shortId,
      body: "Looks good to me.",
      as: "lore-ai",
    });
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({
      name: "quest_comment_add",
      isError: false,
      summary: `#Q${quest.shortId}`,
    });

    const [comment] = await entities.comments.findMany({
      where: { subjectType: { eq: "quest" }, subjectId: { eq: quest.id } },
    });
    expect(comment.body).toBe("Looks good to me.");
    expect(comment.source).toMatchObject({ kind: "mcp", client: "lore-ai" });
    await alepha.stop();
  });

  it("refuses a write the tool's gate does not allow: a project the user is not in", async ({
    expect,
  }) => {
    const { alepha, entities, turn } = await boot();
    const other = await createTestProject(alepha, { title: "Elsewhere" });
    const theirs = await createTestQuest(alepha, other);

    const { events } = await turn("quest_comment_add", {
      project: other.id,
      shortId: theirs.shortId,
      body: "Not mine to say.",
      as: "lore-ai",
    });
    const result = events.find((e) => e.type === "tool_result");
    expect(result).toMatchObject({
      name: "quest_comment_add",
      isError: true,
    });
    expect(result?.summary).toBeUndefined();
    expect(
      await entities.comments.findMany({
        where: { subjectType: { eq: "quest" }, subjectId: { eq: theirs.id } },
      }),
    ).toEqual([]);
    await alepha.stop();
  });

  it("holds a write that runs at once to the page's project: another of the member's projects is refused", async ({
    expect,
  }) => {
    const { alepha, entities, project, turn } = await boot();
    // The member owns this one too: only the page's project pins the turn.
    const other = await createTestProject(alepha, {
      title: "Elsewhere",
      createdBy: project.createdBy,
    });
    const before = await entities.quests.count();

    const { events } = await turn("quest_create", {
      project: other.id,
      title: "Filed in the wrong project",
      area: "api",
      priority: "low",
      description: "The model named another project.",
    });
    expect(events.find((e) => e.type === "confirm")).toBeUndefined();
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({
      name: "quest_create",
      isError: true,
    });
    expect(await entities.quests.count()).toBe(before);
    await alepha.stop();
  });

  it("updates a text folio at once (#Q4547), and names it", async ({
    expect,
  }) => {
    const { alepha, project, turn } = await boot();
    const folio = await createTestFolio(alepha, project, {
      title: "Work log",
      content: "## Summary as of 24/11\n\n12 done",
    });

    const { events } = await turn("folio_update", {
      project: project.id,
      shortId: folio.shortId,
      content: "## Summary as of 30/11\n\n15 done",
    });
    expect(events.find((e) => e.type === "confirm")).toBeUndefined();
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({
      name: "folio_update",
      isError: false,
      summary: `#F${folio.shortId}`,
    });
    expect(
      (await KnowledgeTestEntities.of(alepha).folios.findById(folio.id))!
        .content,
    ).toBe("## Summary as of 30/11\n\n15 done");
    await alepha.stop();
  });

  it("pauses a delete on a confirm event, runs nothing when denied, and deletes once approved", async ({
    expect,
  }) => {
    const { alepha, entities, project, quest, turn, answer, rows, owner } =
      await boot();
    const before = await entities.quests.count();
    const input = { project: project.id, shortId: quest.shortId };

    const denied = await turn("quest_delete", input);
    expect(denied.events.find((e) => e.type === "confirm")).toMatchObject({
      name: "quest_delete",
    });
    expect(await entities.quests.count()).toBe(before);
    const refused = await answer(denied.conversationId, "deny");
    expect(refused.find((e) => e.type === "tool_result")).toMatchObject({
      name: "quest_delete",
      isError: true,
    });
    expect(await entities.quests.count()).toBe(before);

    const approved = await turn("quest_delete", input);
    const resumed = await answer(approved.conversationId, "approve");
    expect(resumed.find((e) => e.type === "tool_result")).toMatchObject({
      name: "quest_delete",
      isError: false,
    });
    expect(await entities.quests.count()).toBe(before - 1);

    const decided = await rows.audits.findMany({
      where: { type: { eq: "assistant" } },
    });
    expect(decided.map((row) => row.action).sort()).toEqual([
      "approve",
      "deny",
    ]);
    expect(decided[0]).toMatchObject({
      userId: owner.id,
      scopeType: "project",
      scopeId: String(project.id),
      resourceId: "quest_delete",
    });
    await alepha.stop();
  });
});
