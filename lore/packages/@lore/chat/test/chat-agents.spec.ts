import {
  AgentAccountService,
  AgentHostService,
  AgentJobs,
  type AgentJobRequest,
  type HostJobSummary,
  LorePermissions,
  ProjectRankPresets,
} from "@lore/core/api";
import { HttpError, ValidationError } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  ChatAgentController,
  ChatAgentRunner,
  ChatMessageController,
  ChatRoomController,
} from "../src/api/index.ts";
import { ChatRows, ChatTestKit, RecordingChatLive } from "./chatTestKit.ts";

/**
 * A project's chat agents (#E170, #Q4196, #Q4891, #Q4899): the `chat:agent`
 * permission, the handle rules, the soft delete, and `@handle` resolved from
 * the database to the project's Agent host engine, never with no engine.
 */
describe("chat agents", () => {
  let kit: ChatTestKit;

  afterEach(async () => {
    await kit.stop();
  });

  const boot = async (engineOn = true) => {
    kit = await ChatTestKit.boot();
    const rows = kit.alepha.inject(ChatRows);
    const startedJobs: AgentJobRequest[] = [];
    if (engineOn) {
      const host = await rows.hosts.create({
        projectId: kit.projectId,
        ownerUserId: kit.owner.id,
        type: "bay",
        label: "Dev Host",
        slug: "dev-host",
        lastSeenAt: new Date().toISOString(),
        jobsAllowed: true,
        jobsMaxChatJobs: 4,
        jobsSources: true,
        jobsAgentAccounts: true,
        jobsTools: [
          {
            name: "claude",
            kind: "agent",
            found: true,
            version: "2",
            messages: true,
          },
        ],
      });
      await kit.alepha.inject(AgentHostService).setAgentHost(host, true);
      kit.alepha.inject(AgentJobs).register({
        start: async (request): Promise<HostJobSummary> => {
          startedJobs.push(request);
          return {
            id: crypto.randomUUID(),
            hostId: host.id,
            projectId: request.projectId,
            kind: "agent",
            status: "queued",
            queuedAt: new Date().toISOString(),
            startedBy: request.startedBy,
            input: {
              agent: request.agent ?? "claude",
              prompt: request.prompt,
              timeoutSeconds: request.timeoutSeconds ?? 3600,
              lane: request.lane,
            },
          };
        },
        resolve: async () => ({
          host: { id: host.id, slug: host.slug, name: host.label ?? host.slug },
          agent: "claude",
        }),
        choices: async () => [],
      });
      await kit.alepha.inject(AgentAccountService).create(
        kit.projectId,
        {
          name: "claude-main",
          agent: "claude",
          kind: "subscription",
          secret: "sk-ant-oat01-chat-agents-spec-token-0123456789",
        },
        kit.owner,
      );
    }
    return {
      agents: kit.alepha.inject(ChatAgentController),
      messages: kit.alepha.inject(ChatMessageController),
      rooms: kit.alepha.inject(ChatRoomController),
      runner: kit.alepha.inject(ChatAgentRunner),
      rows,
      startedJobs,
    };
  };

  const status = async (call: Promise<unknown>): Promise<number> => {
    try {
      await call;
      return 200;
    } catch (error) {
      if (error instanceof HttpError) return error.status;
      throw error;
    }
  };

  const create = (
    agents: ChatAgentController,
    user: { id: string; roles: string[] },
    body: { handle: string; name?: string; prePrompt?: string; model?: string },
  ) =>
    agents.createChatAgent.fetch(
      {
        params: { projectId: kit.projectId },
        body: { name: "Jarvis", prePrompt: "Check things.", ...body },
      },
      { user },
    );

  it("lets chat:agent create, edit and delete, and every reader list and read", async ({
    expect,
  }) => {
    const { agents } = await boot();
    const params = { projectId: kit.projectId };

    // A Member writes chat, and does not hold chat:agent.
    expect(await status(create(agents, kit.member, { handle: "jarvis" }))).toBe(
      403,
    );
    const { data: jarvis } = await create(agents, kit.owner, {
      handle: "Jarvis",
      model: "claude-haiku-5-5",
    });
    expect(jarvis).toMatchObject({
      handle: "jarvis",
      name: "Jarvis",
      model: "claude-haiku-5-5",
      builtin: false,
      createdBy: kit.owner.id,
    });

    // A Viewer reads the list and the playbook.
    const listed = await agents.listChatAgents.fetch(
      { params },
      { user: kit.viewer },
    );
    expect(listed.data.enabled).toBe(true);
    expect(listed.data.items.map((it) => it.handle)).toEqual([
      "lore",
      "jarvis",
    ]);
    const read = await agents.getChatAgent.fetch(
      { params: { ...params, agentId: jarvis.id } },
      { user: kit.viewer },
    );
    expect(read.data.prePrompt).toBe("Check things.");
    expect(
      await status(
        agents.getChatAgent.fetch(
          { params: { ...params, agentId: jarvis.id } },
          { user: kit.stranger },
        ),
      ),
    ).not.toBe(200);

    expect(
      await status(
        agents.updateChatAgent.fetch(
          { params: { ...params, agentId: jarvis.id }, body: { name: "J" } },
          { user: kit.member },
        ),
      ),
    ).toBe(403);
    const edited = await agents.updateChatAgent.fetch(
      {
        params: { ...params, agentId: jarvis.id },
        body: { name: "J.A.R.V.I.S.", model: null },
      },
      { user: kit.owner },
    );
    expect(edited.data.name).toBe("J.A.R.V.I.S.");
    expect(edited.data.model).toBeUndefined();

    expect(
      await status(
        agents.deleteChatAgent.fetch(
          { params: { ...params, agentId: jarvis.id } },
          { user: kit.member },
        ),
      ),
    ).toBe(403);
  });

  it("gives chat:agent to the Admin by default, not a Member or a Viewer", async ({
    expect,
  }) => {
    await boot();
    const [admin, viewer] = kit.alepha
      .inject(ProjectRankPresets)
      .presetsFor(["chat"]);

    expect(admin!.permissions).toContain("chat:agent");
    expect(viewer!.permissions).not.toContain("chat:agent");
    expect(LorePermissions.MEMBER_DEFAULT).not.toContain("chat:agent");
    expect(LorePermissions.OWNER_TODAY).toContain("chat:agent");
  });

  it("refuses a handle on its field: its shape, lore, a live agent's, a member's", async ({
    expect,
  }) => {
    const { agents } = await boot();
    await create(agents, kit.owner, { handle: "jarvis" });

    const refusal = async (handle: string) => {
      const error = await create(agents, kit.owner, { handle }).catch(
        (it) => it,
      );
      expect(error).toBeInstanceOf(ValidationError);
      return (error as ValidationError).data.issues?.[0];
    };

    expect((await refusal("J"))?.path).toBe("/handle");
    expect((await refusal("no spaces"))?.path).toBe("/handle");
    await expect(
      create(agents, kit.owner, { handle: "x".repeat(33) }),
    ).rejects.toThrow("32");
    expect((await refusal("lore"))?.message).toContain("built-in");
    expect((await refusal("jarvis"))?.message).toContain("Another agent");
    expect(
      (await refusal(kit.member.username.toLowerCase()))?.message,
    ).toContain("member");
  });

  it("frees a deleted agent's handle and keeps its row for its past answers", async ({
    expect,
  }) => {
    const { agents, rows } = await boot();
    const params = { projectId: kit.projectId };
    const { data: first } = await create(agents, kit.owner, {
      handle: "jarvis",
    });

    await agents.deleteChatAgent.fetch(
      { params: { ...params, agentId: first.id } },
      { user: kit.owner },
    );

    const listed = await agents.listChatAgents.fetch(
      { params },
      { user: kit.owner },
    );
    expect(listed.data.items.map((it) => it.handle)).toEqual(["lore"]);
    expect(
      await status(
        agents.getChatAgent.fetch(
          { params: { ...params, agentId: first.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);
    const { data: second } = await create(agents, kit.owner, {
      handle: "jarvis",
    });
    expect(second.id).not.toBe(first.id);
    const kept = (await rows.agents.findById(first.id))!;
    expect(kept.handle ?? undefined).toBeUndefined();
    expect(kept.deletedAt).toBeDefined();
    expect(kept.name).toBe("Jarvis");
  });

  it("resolves @handle to the project's agent and starts its host run", async ({
    expect,
  }) => {
    const { agents, messages, rooms, runner, rows, startedJobs } = await boot();
    const { data: jarvis } = await create(agents, kit.owner, {
      handle: "jarvis",
    });
    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.member },
      )
    ).data.items.find((it) => it.name === "general")!;

    // A Member mentions it: chat:write is enough.
    const { data: sent } = await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: general.id },
        body: { body: "@jarvis time to check" },
      },
      { user: kit.member },
    );
    await kit.alepha.inject(RecordingChatLive).created(sent.id);
    await runner.settled();

    const mentions = await rows.mentions.findMany({
      where: { messageId: { eq: sent.id } },
    });
    expect(mentions).toMatchObject([{ agent: "jarvis", agentId: jarvis.id }]);
    const answer = (
      await rows.messages.findMany({ where: { roomId: { eq: general.id } } })
    ).find((it) => it.agent);
    expect(answer).toMatchObject({
      agent: "jarvis",
      agentId: jarvis.id,
      body: "",
      agentRun: { status: "running", mentionerId: kit.member.id },
    });
    expect(startedJobs).toHaveLength(1);
    expect(startedJobs[0]?.lane).toBe("chat");

    // Renamed, then deleted: its past answer reads with its current name.
    await agents.updateChatAgent.fetch(
      {
        params: { projectId: kit.projectId, agentId: jarvis.id },
        body: { name: "J.A.R.V.I.S." },
      },
      { user: kit.owner },
    );
    await agents.deleteChatAgent.fetch(
      { params: { projectId: kit.projectId, agentId: jarvis.id } },
      { user: kit.owner },
    );
    const page = await messages.listChatMessages.fetch(
      { params: { projectId: kit.projectId, roomId: general.id }, query: {} },
      { user: kit.member },
    );
    expect(page.data.items.find((it) => it.agent)).toMatchObject({
      agentId: jarvis.id,
      agentName: "J.A.R.V.I.S.",
    });

    // The room's members panel lists it beside the people, once, by the
    // same name (#Q4268).
    const panel = await rooms.listChatRoomMembers.fetch(
      { params: { projectId: kit.projectId, roomId: general.id } },
      { user: kit.member },
    );
    expect(panel.data.agents).toEqual([
      { handle: "jarvis", agentId: jarvis.id, name: "J.A.R.V.I.S." },
    ]);

    // Another project's agent is plain text here.
    const elsewhere = await kit.projects.createProject.fetch(
      { body: { title: "Other", capabilities: [{ key: "chat" }] } },
      { user: kit.owner },
    );
    await agents.createChatAgent.fetch(
      {
        params: { projectId: elsewhere.data.id },
        body: { handle: "friday", name: "Friday" },
      },
      { user: kit.owner },
    );
    const { data: plain } = await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: general.id },
        body: { body: "@friday hello" },
      },
      { user: kit.member },
    );
    await kit.alepha.inject(RecordingChatLive).created(plain.id);
    await runner.settled();
    expect(startedJobs).toHaveLength(1);
  });

  it("keeps @lore for the built-in with no engine, so enabling one finds no impostor", async ({
    expect,
  }) => {
    const { agents } = await boot(false);

    const error = await create(agents, kit.owner, { handle: "lore" }).catch(
      (it) => it,
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).data.issues?.[0]?.message).toContain(
      "built-in",
    );
  });

  it("answers no agent when no host engine resolves, the project's own included", async ({
    expect,
  }) => {
    const { agents, messages, rooms, runner, rows } = await boot(false);
    // Agents are still listed and edited without an engine.
    await create(agents, kit.owner, { handle: "jarvis" });
    const listed = await agents.listChatAgents.fetch(
      { params: { projectId: kit.projectId } },
      { user: kit.owner },
    );
    expect(listed.data.enabled).toBe(false);
    expect(listed.data.items.map((it) => it.handle)).toEqual(["jarvis"]);

    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.member },
      )
    ).data.items.find((it) => it.name === "general")!;
    const { data: sent } = await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: general.id },
        body: { body: "@jarvis time to check" },
      },
      { user: kit.member },
    );
    await kit.alepha.inject(RecordingChatLive).created(sent.id);
    await runner.settled();

    expect(
      await rows.mentions.findMany({ where: { messageId: { eq: sent.id } } }),
    ).toEqual([]);
    expect(
      (
        await rows.messages.findMany({ where: { roomId: { eq: general.id } } })
      ).filter((it) => it.agent),
    ).toEqual([]);
  });
});
