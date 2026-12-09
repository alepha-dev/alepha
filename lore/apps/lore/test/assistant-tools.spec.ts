import { ProjectSecurityService } from "@lore/core/api";
import { createTestMember, createTestProject } from "@lore/core/testing";
import { RankService } from "alepha/api/organizations";
import type { ToolPrimitive } from "alepha/mcp";
import type { ActionPrimitive } from "alepha/server";
import { describe, it } from "vitest";

import { assistantToolGates } from "@/assistant/assistantToolGates.ts";
import {
  LoreAiAssistant,
  LoreAiToolAccess,
  LoreAiToolset,
} from "@/assistant/index.ts";

import { bootAssistant } from "./fixtures/bootAssistant.ts";

const WRITE_SET = [
  "quest_create",
  "quest_comment_add",
  "quest_update",
  "quest_complete",
  "folio_create",
  "quest_accept",
  "quest_shelve",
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
  "prompt_run",
  "folio_update",
];

const READ_SET = [
  "project_info",
  "quest_list",
  "quest_get",
  "getEpicRefs",
  "epic_get",
  "folio_search",
  "folio_get",
  "release_list",
  "release_get",
  "feedback_list",
  "feedback_get",
  "feedback_targets",
  "search",
  "searchDocs",
  "dashboard_list",
  "dashboard_metric_catalog",
  "dashboard_card_list",
  "monitor_list",
  "monitor_get",
  "error_list",
  "error_get",
  "job_list",
  "job_get",
  "deploy_status",
  "stack_list",
  "stack_get",
];

/**
 * The read tools (#Q3209): Lore's own MCP tools, plus its search action,
 * offered only when the user's effective permissions in the context's project
 * grant them, and still gated by their own action when they run.
 */
describe("the assistant's read tools", () => {
  const boot = async () => {
    const ctx = await bootAssistant({ enabled: "1" });
    const project = await createTestProject(ctx.alepha, { title: "Acme" });
    const owner = await ctx.signIn(project.createdBy);
    const context = (projectId: number) => ({
      route: "/acme",
      page: "project",
      data: { projectId, projectTitle: "Acme", language: "en" },
    });
    return { ...ctx, project, owner, context };
  };

  /**
   * A rank holding every read permission but `feedback:read`.
   */
  const createReaderRank = async (
    alepha: Awaited<ReturnType<typeof boot>>["alepha"],
    projectId: number,
    ownerId: string,
  ) => {
    const organizationId = await alepha
      .inject(ProjectSecurityService)
      .organizationIdOf(projectId);
    await alepha.context.run(() =>
      alepha.inject(RankService).save(
        organizationId,
        {
          key: "reader",
          name: "Reader",
          permissions: [
            "project:read",
            "quest:read",
            "epic:read",
            "folio:read",
            "release:read",
          ],
        },
        { id: ownerId },
      ),
    );
  };

  it("declares the read tools in a stable order, the epic index and search as $actions", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    expect(toolset.inProject.map((entry) => toolset.nameOf(entry))).toEqual(
      READ_SET,
    );
    for (const name of ["getEpicRefs", "search", "searchDocs"]) {
      const action = toolset.inProject.find(
        (entry) => toolset.nameOf(entry) === name,
      )!.tool as ActionPrimitive<any>;
      expect(action.method, name).toBe("GET");
    }
    await alepha.stop();
  });

  it("declares every tool in a stable order: the short list, every other MCP tool, then the memory", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    const assistant = alepha.inject(LoreAiAssistant).assistant;
    const extended = toolset.extended.map((entry) => toolset.nameOf(entry));
    // A project agent's memory write last (#Q4612): known to `$ai`,
    // offered only to an agent's run.
    expect(assistant.definitions.map((tool) => tool.name)).toEqual([
      ...READ_SET,
      ...WRITE_SET,
      ...extended,
      "memory_update",
    ]);
    expect(toolset.tools.map((tool) => tool.name)).toEqual([
      ...READ_SET,
      ...WRITE_SET,
      ...extended,
      "memory_update",
    ]);
    expect(extended).toContain("epic_update");
    expect(extended).not.toContain("project_list");
    await alepha.stop();
  });

  it("builds its tables once, on first read, and keeps them (#Q3398)", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    expect(toolset.inProject).toBe(toolset.inProject);
    expect(toolset.writes).toBe(toolset.writes);
    await alepha.stop();
  });

  it("asks for no confirmation: every read $tool declares readOnlyHint", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    for (const entry of toolset.inProject) {
      const tool = entry.tool as ToolPrimitive<any>;
      if (typeof tool.execute === "function") {
        expect(
          tool.options.annotations?.readOnlyHint,
          toolset.nameOf(entry),
        ).toBe(true);
      }
    }
    await alepha.stop();
  });

  it("offers a read to a rank passing every gate it runs, a write to one passing one of its writing gates (#Q4631)", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    const entry = (name: string) =>
      toolset.projectScoped.find((it) => toolset.nameOf(it) === name)!;
    const permits = (name: string, granted: string[]) =>
      toolset.permits(entry(name), new Set(granted));
    // A read runs the quest's gate and the roster's.
    expect(permits("quest_get", ["project:read", "quest:read"])).toBe(true);
    expect(permits("quest_get", ["project:read"])).toBe(false);
    // A write: its own gate is enough, its read gates are not.
    expect(permits("quest_create", ["quest:create"])).toBe(true);
    expect(permits("quest_create", ["project:read", "quest:read"])).toBe(false);
    expect(permits("quest_comment_add", ["quest:update"])).toBe(true);
    expect(permits("folio_update", ["folio:read"])).toBe(false);
    // An `$action` offered as a tool is its own gate.
    expect(permits("search", ["quest:read", "folio:read"])).toBe(true);
    expect(permits("search", ["quest:read"])).toBe(false);
    // Gated on sign-in alone.
    expect(permits("feedback_submit", [])).toBe(true);
    await alepha.stop();
  });

  it("offers an owner the whole read and write set on their project", async ({
    expect,
  }) => {
    const { alepha, controller, owner, project, context, read, ai } =
      await boot();
    ai.script([{ type: "text", text: "Hi." }]);
    await read(
      await controller.chat.fetch({
        headers: owner.headers,
        body: { message: "hi", context: context(project.id) },
      }),
    );
    expect(ai.last!.tools?.map((t) => t.name)).toEqual([
      ...READ_SET,
      ...WRITE_SET,
    ]);
    await alepha.stop();
  });

  it("never offers feedback_list or feedback_get to a rank without feedback:read", async ({
    expect,
  }) => {
    const { alepha, project, owner, signIn, entities } = await boot();
    await createReaderRank(alepha, project.id, owner.id);
    const account = await entities.users.create({ roles: ["user"] });
    await createTestMember(alepha, project, account.id, { rank: "reader" });
    const reader = await signIn(account.id);

    const offered = await alepha.inject(LoreAiToolAccess).offered({
      user: reader.user,
      context: { data: { projectId: project.id } },
    });
    expect(offered).not.toContain("feedback_list");
    expect(offered).not.toContain("feedback_get");
    expect(offered).toContain("quest_list");
    await alepha.stop();
  });

  it("offers feedback_submit and feedback_targets whatever the room's rank or its Feedback option: their gate is sign-in, not the room (#Q3971)", async ({
    expect,
  }) => {
    const { alepha, project, owner, signIn, entities } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    const submit = toolset.writes.find(
      (entry) => toolset.nameOf(entry) === "feedback_submit",
    )!;
    // No gate with a permission: it is gated on sign-in alone.
    expect(assistantToolGates.feedback_submit).toEqual([]);
    expect(toolset.permits(submit, new Set())).toBe(true);

    await createReaderRank(alepha, project.id, owner.id);
    const account = await entities.users.create({ roles: ["user"] });
    await createTestMember(alepha, project, account.id, { rank: "reader" });
    const reader = await signIn(account.id);
    const offeredReader = await alepha.inject(LoreAiToolAccess).offered({
      user: reader.user,
      context: { data: { projectId: project.id } },
    });
    expect(offeredReader).toContain("feedback_submit");
    expect(offeredReader).toContain("feedback_targets");

    const workOnly = await createTestProject(alepha, {
      capabilities: [{ key: "plan" }, { key: "remember" }],
    });
    const workOwner = await signIn(workOnly.createdBy);
    const offeredWorkOnly = await alepha.inject(LoreAiToolAccess).offered({
      user: workOwner.user,
      context: { data: { projectId: workOnly.id } },
    });
    expect(offeredWorkOnly).toContain("feedback_submit");
    await alepha.stop();
  });

  it("offers prompt_run only to a rank holding host:read, on a project with Prompts on (#Q4512)", async ({
    expect,
  }) => {
    const { alepha, project, owner, signIn, entities } = await boot();
    const access = alepha.inject(LoreAiToolAccess);
    expect(
      await access.offered({
        user: owner.user,
        context: { data: { projectId: project.id } },
      }),
    ).toContain("prompt_run");

    await createReaderRank(alepha, project.id, owner.id);
    const account = await entities.users.create({ roles: ["user"] });
    await createTestMember(alepha, project, account.id, { rank: "reader" });
    const reader = await signIn(account.id);
    expect(
      await access.offered({
        user: reader.user,
        context: { data: { projectId: project.id } },
      }),
    ).not.toContain("prompt_run");

    const workOnly = await createTestProject(alepha, {
      capabilities: [{ key: "plan" }, { key: "remember" }],
    });
    const workOwner = await signIn(workOnly.createdBy);
    expect(
      await access.offered({
        user: workOwner.user,
        context: { data: { projectId: workOnly.id } },
      }),
    ).not.toContain("prompt_run");
    await alepha.stop();
  });

  it("never offers feedback_list or feedback_get on a project with Feedback off", async ({
    expect,
  }) => {
    const { alepha, signIn } = await boot();
    const workOnly = await createTestProject(alepha, {
      capabilities: [{ key: "plan" }, { key: "remember" }],
    });
    const owner = await signIn(workOnly.createdBy);
    const offered = await alepha.inject(LoreAiToolAccess).offered({
      user: owner.user,
      context: { data: { projectId: workOnly.id } },
    });
    expect(offered).not.toContain("feedback_list");
    expect(offered).not.toContain("feedback_get");
    expect(offered).toContain("folio_get");
    await alepha.stop();
  });

  it("offers a large-toolset vendor every MCP tool the rank passes, and a small model the short list (#Q4631)", async ({
    expect,
  }) => {
    const { alepha, project, owner, signIn, entities, ai } = await boot();
    const access = alepha.inject(LoreAiToolAccess);
    const toolset = alepha.inject(LoreAiToolset);
    const offeredTo = (user: typeof owner.user) =>
      access.offered({ user, context: { data: { projectId: project.id } } });

    // Workers AI: the short list, whatever the rank.
    expect(await offeredTo(owner.user)).toEqual([...READ_SET, ...WRITE_SET]);

    ai.largeToolsets = true;
    const owned = await offeredTo(owner.user);
    expect(owned.slice(0, READ_SET.length + WRITE_SET.length)).toEqual([
      ...READ_SET,
      ...WRITE_SET,
    ]);
    for (const name of [
      "epic_update",
      "epic_delete",
      "release_create",
      "quest_objective_set",
      "folio_row_add",
      "monitor_create",
      "project_context",
    ]) {
      expect(owned, name).toContain(name);
    }
    // Never offered, on any vendor: each excluded with its reason.
    for (const name of Object.keys(LoreAiToolset.EXCLUDED)) {
      expect(owned, name).not.toContain(name);
    }
    // Every tool offered beyond the short list is one the toolset knows.
    const known = new Set(
      toolset.projectScoped.map((entry) => toolset.nameOf(entry)),
    );
    expect(owned.filter((name) => !known.has(name))).toEqual([]);

    // A rank that only reads is offered the reads, no write past its gates.
    await createReaderRank(alepha, project.id, owner.id);
    const account = await entities.users.create({ roles: ["user"] });
    await createTestMember(alepha, project, account.id, { rank: "reader" });
    const reader = await signIn(account.id);
    const read = await offeredTo(reader.user);
    expect(read).toContain("epic_get");
    expect(read).toContain("folio_history");
    for (const name of [
      "epic_update",
      "epic_delete",
      "release_create",
      "folio_row_add",
      "quest_objective_set",
    ]) {
      expect(read, name).not.toContain(name);
    }
    await alepha.stop();
  });

  it("offers a tool gated on sign-in alone only from a known set, a write among them only feedback_submit (#Q4631)", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    // A gate the generator could not read is an empty list too: a new one
    // here is a tool to check by hand before it is offered to any member.
    const gateless = toolset.projectScoped
      .map((entry) => toolset.nameOf(entry))
      .filter((name) => assistantToolGates[name]?.length === 0)
      .sort();
    expect(gateless).toEqual([
      "event_catalog",
      "event_list",
      "feedback_submit",
      "feedback_targets",
      "subscription_list",
      "threshold_get",
    ]);
    await alepha.stop();
  });

  it("puts every delete and remove beyond the short list behind a card, whatever its annotations say (#Q4631)", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    const deletes = toolset.extended.filter((entry) =>
      /_(delete|remove)$/.test(toolset.nameOf(entry)),
    );
    expect(deletes.length).toBeGreaterThan(5);
    for (const entry of deletes) {
      expect(entry.confirm, toolset.nameOf(entry)).toBe(true);
    }
    await alepha.stop();
  });

  it("puts a tool beyond the short list that declares it destroys something behind a card, and runs the others at once (#Q4631)", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    const waits = (name: string) =>
      toolset.needsConfirmation({ name, method: "TOOL" });
    for (const name of [
      "epic_delete",
      "release_delete",
      "area_delete",
      "folio_row_delete",
      "folio_column_set",
      "dashboard_card_remove",
    ]) {
      expect(waits(name), name).toBe(true);
    }
    for (const name of [
      "epic_update",
      "release_create",
      "quest_objective_set",
      "epic_get",
    ]) {
      expect(waits(name), name).toBe(false);
    }
    await alepha.stop();
  });

  it("offers deploys, rollbacks and workflow runs behind a card, and keeps host tools and credentials out (#Q4631)", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const toolset = alepha.inject(LoreAiToolset);
    const extended = toolset.extended.map((entry) => toolset.nameOf(entry));
    for (const name of [
      "deploy_start",
      "deploy_rollback",
      "stack_deploy",
      "stack_rollback",
      "workflow_run",
      "workflow_rerun",
      "workflow_cancel",
    ]) {
      expect(extended, name).toContain(name);
      expect(toolset.needsConfirmation({ name, method: "TOOL" }), name).toBe(
        true,
      );
      // Never on the short list a small model is offered.
      expect(
        toolset.shortList.map((entry) => toolset.nameOf(entry)),
        name,
      ).not.toContain(name);
    }
    for (const name of [
      "agent_hosts",
      "host_default_deploy",
      "host_jobs",
      "host_stats",
      "job_cancel",
      "job_poke",
      "stack_logs",
      "app_instance_create",
      "app_instance_update",
      "app_instance_delete",
      "sigil_create",
      "sigil_rotate",
      "sigil_list",
      "sigil_delete",
      "persona_signin_url",
    ]) {
      expect(extended, name).not.toContain(name);
      expect(LoreAiToolset.EXCLUDED[name], name).toBeDefined();
    }
    await alepha.stop();
  });

  it("offers nothing project-scoped in a project the user is not a member of", async ({
    expect,
  }) => {
    const { alepha, signIn } = await boot();
    const stranger = await signIn();
    const other = await createTestProject(alepha, { title: "Other" });
    const offered = await alepha.inject(LoreAiToolAccess).offered({
      user: stranger.user,
      context: { data: { projectId: other.id } },
    });
    expect(offered).toEqual([]);
    await alepha.stop();
  });

  it("runs a $tool through its action's $ownsProject: a call on a project the user is not in is refused", async ({
    expect,
  }) => {
    const { alepha, controller, owner, project, context, read, ai } =
      await boot();
    const other = await createTestProject(alepha, { title: "Elsewhere" });
    ai.script([
      {
        type: "tool_call",
        id: "call-1",
        name: "quest_list",
        input: { project: other.id },
      },
    ]);
    ai.script([{ type: "text", text: "Not found." }]);

    const events = await read(
      await controller.chat.fetch({
        headers: owner.headers,
        body: { message: "list quests", context: context(project.id) },
      }),
    );
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({
      name: "quest_list",
      isError: true,
    });
    const toolMessage = ai.last!.messages.find((m) => m.role === "tool")!;
    expect(toolMessage.content).toMatch(/not found|forbidden|denied/i);
    await alepha.stop();
  });

  it("runs a read tool as the turn's user on their own project", async ({
    expect,
  }) => {
    const { alepha, controller, owner, project, context, read, ai } =
      await boot();
    ai.script([
      {
        type: "tool_call",
        id: "call-1",
        name: "project_info",
        input: { project: project.id },
      },
    ]);
    ai.script([{ type: "text", text: "It is Acme." }]);
    const events = await read(
      await controller.chat.fetch({
        headers: owner.headers,
        body: { message: "which project?", context: context(project.id) },
      }),
    );
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({
      name: "project_info",
      isError: false,
    });
    const toolMessage = ai.last!.messages.find((m) => m.role === "tool")!;
    expect(toolMessage.content).toContain("Acme");
    await alepha.stop();
  });
});
