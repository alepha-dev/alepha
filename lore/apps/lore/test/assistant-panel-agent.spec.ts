import { ChatAgentController } from "@lore/chat/api";
import { ProjectSecurityService } from "@lore/core/api";
import {
  createTestMemberByProjectId,
  createTestProject,
} from "@lore/core/testing";
import { RankService } from "alepha/api/organizations";
import { describe, it } from "vitest";

import { bootAssistant } from "./fixtures/bootAssistant.ts";

/**
 * The assistant's panel talking to a project's chat agent (#Q4827): the
 * turn's `persona` is the agent's id, and the server runs the turn as that
 * agent, as a mention in a room does.
 */
describe("a chat agent picked in the assistant's panel", () => {
  const boot = async (
    capabilities: { key: "plan" | "chat" }[] = [
      { key: "plan" },
      { key: "chat" },
    ],
  ) => {
    const ctx = await bootAssistant({ enabled: "1" });
    const project = await createTestProject(ctx.alepha, {
      title: "Acme",
      capabilities,
    });
    const owner = await ctx.signIn(project.createdBy);
    const context = {
      route: `/${project.slug}`,
      page: "project",
      data: { projectId: project.id, projectSlug: project.slug },
    };
    const turn = (body: Record<string, unknown>) =>
      ctx.controller.chat.fetch({
        headers: owner.headers,
        body: { message: "time to check", context, ...body } as any,
      });
    return { ...ctx, project, owner, turn };
  };

  it("runs the turn with the agent's playbook and model, and Lore without one", async ({
    expect,
  }) => {
    const { alepha, project, owner, turn, read, ai } = await boot();
    const mimi = (
      await alepha.inject(ChatAgentController).createChatAgent.fetch(
        {
          params: { projectId: project.id },
          body: {
            handle: "mimi",
            name: "Mimi",
            prePrompt: "You triage the feedback every morning.",
            model: "claude-sonnet-5-5",
          },
        },
        { user: owner.user },
      )
    ).data;

    ai.script([{ type: "text", text: "Checked." }]);
    const events = await read(await turn({ persona: mimi.id }));
    expect(events.at(-1)).toMatchObject({ type: "end" });
    expect(ai.last!.model).toBe("claude-sonnet-5-5");
    expect(ai.last!.system).toContain(
      "In this conversation you answer as Mimi",
    );
    expect(ai.last!.system).toContain("You triage the feedback every morning.");

    ai.script([{ type: "text", text: "Hello." }]);
    await read(await turn({}));
    expect(ai.last!.system).not.toContain("Mimi");
    expect(ai.last!.model).not.toBe("claude-sonnet-5-5");
    await alepha.stop();
  });

  it("records a conversation's project and agent, whatever the body says, and lists one project's conversations per agent (#Q4884)", async ({
    expect,
  }) => {
    const { alepha, project, owner, turn, read, ai, controller } = await boot();
    const mimi = (
      await alepha.inject(ChatAgentController).createChatAgent.fetch(
        {
          params: { projectId: project.id },
          body: { handle: "mimi", name: "Mimi", prePrompt: "You triage." },
        },
        { user: owner.user },
      )
    ).data;
    const started = async (body: Record<string, unknown>) => {
      ai.script([{ type: "text", text: "Ok." }]);
      const events = await read(await turn(body));
      return (events[0] as { conversationId: string }).conversationId;
    };
    // The body's own scope is ignored: the page context's project is it.
    const lore = await started({ scope: "999" });
    const agent = await started({ persona: mimi.id });

    const list = async (query: Record<string, unknown>) =>
      (
        await controller.listConversations.fetch({
          headers: owner.headers,
          query,
        } as never)
      ).data.map((c: { id: string }) => c.id);
    const scope = String(project.id);
    expect(await list({ scope, noPersona: true })).toEqual([lore]);
    expect(await list({ scope, persona: mimi.id })).toEqual([agent]);
    expect(await list({ scope: "999", noPersona: true })).toEqual([]);
    await alepha.stop();
  });

  it("runs nothing for an agent deleted since, nor in a project without Chat", async ({
    expect,
  }) => {
    const { alepha, project, owner, turn, ai, controller } = await boot();
    const listed = async () =>
      (await controller.listConversations.fetch({ headers: owner.headers }))
        .data.length;
    const agents = alepha.inject(ChatAgentController);
    const gone = (
      await agents.createChatAgent.fetch(
        {
          params: { projectId: project.id },
          body: { handle: "gone", name: "Gone", prePrompt: "Nothing." },
        },
        { user: owner.user },
      )
    ).data;
    await agents.deleteChatAgent.fetch(
      { params: { projectId: project.id, agentId: gone.id } },
      { user: owner.user },
    );
    const before = ai.requests.length;
    const conversations = await listed();
    const res = await turn({ persona: gone.id });
    // Refused before the stream opens: no conversation, no model call.
    expect(res.status).toBe(404);
    expect(await listed()).toBe(conversations);
    expect(ai.requests.length).toBe(before);
    await alepha.stop();

    const plain = await boot([{ key: "plan" }]);
    const off = await plain.turn({ persona: gone.id });
    expect(off.status).toBe(400);
    expect(plain.ai.requests).toHaveLength(0);
    await plain.alepha.stop();
  });

  it("refuses a member whose rank cannot write in chat, and an agent of another project", async ({
    expect,
  }) => {
    const { alepha, project, owner, turn, ai, signIn, controller, read } =
      await boot();
    const agents = alepha.inject(ChatAgentController);
    const mimi = (
      await agents.createChatAgent.fetch(
        {
          params: { projectId: project.id },
          body: { handle: "mimi", name: "Mimi", prePrompt: "Triage." },
        },
        { user: owner.user },
      )
    ).data;
    // A rank that reads the chat and writes nothing in it.
    const organizationId = await alepha
      .inject(ProjectSecurityService)
      .organizationIdOf(project.id);
    await alepha.inject(RankService).save(
      organizationId,
      {
        key: "reader",
        name: "Reader",
        permissions: ["project:read", "quest:read", "chat:read"],
      },
      owner.user,
    );
    const reader = await signIn();
    await createTestMemberByProjectId(alepha, project.id, reader.id, {
      rank: "reader",
    });
    const context = {
      route: `/${project.slug}`,
      page: "project",
      data: { projectId: project.id, projectSlug: project.slug },
    };
    const before = ai.requests.length;
    const denied = await controller.chat.fetch({
      headers: reader.headers,
      body: { message: "hello", context, persona: mimi.id } as any,
    });
    expect(denied.status).toBe(403);
    expect(ai.requests.length).toBe(before);
    // The same member talks to Lore: the refusal is the agent's rule.
    ai.script([{ type: "text", text: "Hello." }]);
    const lore = await controller.chat.fetch({
      headers: reader.headers,
      body: { message: "hello", context } as any,
    });
    expect((await read(lore)).at(-1)).toMatchObject({ type: "end" });
    const after = ai.requests.length;

    // An agent of another project the owner also runs: not this project's.
    const other = await createTestProject(alepha, {
      title: "Elsewhere",
      createdBy: project.createdBy,
      capabilities: [{ key: "plan" }, { key: "chat" }],
    });
    const stranger = (
      await agents.createChatAgent.fetch(
        {
          params: { projectId: other.id },
          body: { handle: "stranger", name: "Stranger", prePrompt: "No." },
        },
        { user: owner.user },
      )
    ).data;
    expect((await turn({ persona: stranger.id })).status).toBe(404);
    expect(ai.requests.length).toBe(after);
    await alepha.stop();
  });
});
