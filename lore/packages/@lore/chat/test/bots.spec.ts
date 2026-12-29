import {
  AgentAccountService,
  AgentJobs,
  type AgentJobRequest,
  type HostJobSummary,
  LorePermissions,
  ProjectBotDirectory,
  ProjectRankPresets,
} from "@lore/core/api";
import { BotSprites } from "@lore/core/schemas";
import { createTestMachine } from "@lore/core/testing/machines";
import { HttpError, ValidationError } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  BotController,
  BotRunner,
  ChatMessageController,
  ChatRoomController,
} from "../src/api/index.ts";
import { ChatRows, ChatTestKit, RecordingChatLive } from "./chatTestKit.ts";

/**
 * A project's bots (#E170, #Q4196, #Q4891, #Q4899): the `bot:manage`
 * permission, the handle rules, the soft delete, and `@handle` resolved from
 * the database to the project's Agent host engine, never with no engine.
 */
describe("bots", () => {
  let kit: ChatTestKit;

  afterEach(async () => {
    await kit.stop();
  });

  const boot = async (engineOn = true) => {
    kit = await ChatTestKit.boot();
    const rows = kit.alepha.inject(ChatRows);
    const startedJobs: AgentJobRequest[] = [];
    if (engineOn) {
      const host = await createTestMachine(kit.alepha, {
        projectId: kit.projectId,
        slug: "dev-host",
        createdBy: kit.owner.id,
        runners: {
          lanes: { write: 1, read: 1, chat: 4 },
          tools: [
            {
              name: "claude",
              kind: "agent",
              found: true,
              signedIn: true,
              version: "2",
              messages: true,
            },
          ],
        },
      });
      kit.alepha.inject(AgentJobs).register({
        start: async (request): Promise<HostJobSummary> => {
          startedJobs.push(request);
          return {
            id: crypto.randomUUID(),
            machineId: host.id,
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
        writeRules: async () => [],
        runBuiltin: async () => ({}),
      });
      await kit.alepha.inject(AgentAccountService).create(
        kit.projectId,
        {
          name: "claude-main",
          agent: "claude",
          kind: "subscription",
          secret: "sk-ant-oat01-bots-spec-token-0123456789",
        },
        kit.owner,
      );
    }
    return {
      agents: kit.alepha.inject(BotController),
      messages: kit.alepha.inject(ChatMessageController),
      rooms: kit.alepha.inject(ChatRoomController),
      runner: kit.alepha.inject(BotRunner),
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
    agents: BotController,
    user: { id: string; roles: string[] },
    body: {
      name: string;
      prePrompt?: string;
      model?: string;
      sprite?: string;
    },
  ) =>
    agents.createBot.fetch(
      {
        params: { projectId: kit.projectId },
        body: { prePrompt: "Check things.", ...body },
      },
      { user },
    );

  it("lets bot:manage create, edit and delete, and every reader list and read", async ({
    expect,
  }) => {
    const { agents } = await boot();
    const params = { projectId: kit.projectId };

    // A Member writes chat, and does not hold bot:manage.
    expect(await status(create(agents, kit.member, { name: "Jarvis" }))).toBe(
      403,
    );
    const { data: jarvis } = await create(agents, kit.owner, {
      name: "Jarvis",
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
    const listed = await agents.listBots.fetch(
      { params },
      { user: kit.viewer },
    );
    expect(listed.data.enabled).toBe(true);
    expect(listed.data.items.map((it) => it.handle)).toEqual([
      "lore",
      "jarvis",
    ]);
    const read = await agents.getBot.fetch(
      { params: { ...params, botId: jarvis.id } },
      { user: kit.viewer },
    );
    expect(read.data.prePrompt).toBe("Check things.");
    expect(
      await status(
        agents.getBot.fetch(
          { params: { ...params, botId: jarvis.id } },
          { user: kit.stranger },
        ),
      ),
    ).not.toBe(200);

    expect(
      await status(
        agents.updateBot.fetch(
          { params: { ...params, botId: jarvis.id }, body: { name: "Jay" } },
          { user: kit.member },
        ),
      ),
    ).toBe(403);
    const edited = await agents.updateBot.fetch(
      {
        params: { ...params, botId: jarvis.id },
        body: { name: "Friday", model: null },
      },
      { user: kit.owner },
    );
    // Its name is what a mention holds: renaming it renames its handle.
    expect(edited.data).toMatchObject({ name: "Friday", handle: "friday" });
    expect(edited.data.model).toBeUndefined();

    expect(
      await status(
        agents.deleteBot.fetch(
          { params: { ...params, botId: jarvis.id } },
          { user: kit.member },
        ),
      ),
    ).toBe(403);
  });

  it("gives bot:manage to the Admin by default, not a Member or a Viewer", async ({
    expect,
  }) => {
    await boot();
    const [admin, viewer] = kit.alepha
      .inject(ProjectRankPresets)
      .presetsFor(["chat"]);

    expect(admin!.permissions).toContain("bot:manage");
    expect(viewer!.permissions).not.toContain("bot:manage");
    expect(LorePermissions.MEMBER_DEFAULT).not.toContain("bot:manage");
    expect(LorePermissions.OWNER_TODAY).toContain("bot:manage");
  });

  it("refuses a name on its field: its shape, lore, a live agent's, a member's, in any case", async ({
    expect,
  }) => {
    const { agents } = await boot();
    await create(agents, kit.owner, { name: "Jarvis" });

    const refusal = async (name: string) => {
      const error = await create(agents, kit.owner, { name }).catch((it) => it);
      expect(error).toBeInstanceOf(ValidationError);
      return (error as ValidationError).data.issues?.[0];
    };

    expect((await refusal("J_"))?.path).toBe("/name");
    expect((await refusal("no spaces"))?.path).toBe("/name");
    await expect(
      create(agents, kit.owner, { name: "x".repeat(33) }),
    ).rejects.toThrow("32");
    expect((await refusal("lore"))?.message).toContain("built-in");
    // A built-in or a taken name, written in another case, is the same name.
    expect((await refusal("LoRe"))?.message).toContain("built-in");
    expect((await refusal("JARVIS"))?.message).toContain("Another agent");
    expect(
      (await refusal(kit.member.username.toLowerCase()))?.message,
    ).toContain("member");
  });

  it("gives a bot the sprite its handle hashes to, or the one it picks, and refuses any other (#Q5811)", async ({
    expect,
  }) => {
    const { agents } = await boot();
    const hashed = await create(agents, kit.owner, { name: "Jarvis" });
    expect(hashed.data.sprite).toBe(BotSprites.fromSeed("jarvis"));
    expect(BotSprites.isGallery(hashed.data.sprite)).toBe(true);

    const picked = await create(agents, kit.owner, {
      name: "Friday",
      sprite: "quack",
    });
    expect(picked.data.sprite).toBe("quack");

    const refusal = async (call: Promise<unknown>) => {
      const error = await call.catch((it) => it);
      expect(error).toBeInstanceOf(ValidationError);
      return (error as ValidationError).data.issues?.[0];
    };
    // A built-in's sprite is not a project bot's to take, nor a made-up one.
    for (const sprite of ["lore", "dragon"]) {
      const issue = await refusal(
        create(agents, kit.owner, { name: `bot-${sprite}`, sprite }),
      );
      expect(issue?.path).toBe("/sprite");
      expect(issue?.message).toContain(BotSprites.NAMES.join(", "));
    }

    const updated = await agents.updateBot.fetch(
      {
        params: { projectId: kit.projectId, botId: picked.data.id },
        body: { sprite: "pip" },
      },
      { user: kit.owner },
    );
    expect(updated.data.sprite).toBe("pip");
    const issue = await refusal(
      agents.updateBot.fetch(
        {
          params: { projectId: kit.projectId, botId: picked.data.id },
          body: { sprite: "runner" },
        },
        { user: kit.owner },
      ),
    );
    expect(issue?.path).toBe("/sprite");
  });

  it("frees a deleted agent's handle and keeps its row for its past answers", async ({
    expect,
  }) => {
    const { agents, rows } = await boot();
    const params = { projectId: kit.projectId };
    const { data: first } = await create(agents, kit.owner, {
      name: "Jarvis",
    });

    await agents.deleteBot.fetch(
      { params: { ...params, botId: first.id } },
      { user: kit.owner },
    );

    const listed = await agents.listBots.fetch({ params }, { user: kit.owner });
    expect(listed.data.items.map((it) => it.handle)).toEqual(["lore"]);
    expect(
      await status(
        agents.getBot.fetch(
          { params: { ...params, botId: first.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);
    const { data: second } = await create(agents, kit.owner, {
      name: "Jarvis",
    });
    expect(second.id).not.toBe(first.id);
    const kept = (await rows.agents.findById(first.id, { force: true }))!;
    expect(kept.handle ?? undefined).toBeUndefined();
    expect(kept.deletedAt).toBeDefined();
    expect(kept.name).toBe("Jarvis");
  });

  it("answers core the bots that signed a write by id, renamed and deleted ones included (#E251)", async ({
    expect,
  }) => {
    const { agents } = await boot();
    const params = { projectId: kit.projectId };
    const make = async (name: string) =>
      (await create(agents, kit.owner, { name })).data;
    const jarvis = await make("Jarvis");
    const friday = await make("Friday");
    await agents.updateBot.fetch(
      { params: { ...params, botId: friday.id }, body: { name: "Monday" } },
      { user: kit.owner },
    );
    await agents.deleteBot.fetch(
      { params: { ...params, botId: jarvis.id } },
      { user: kit.owner },
    );

    const directory = kit.alepha.inject(ProjectBotDirectory);
    const byId = new Map(
      (await directory.byIds([jarvis.id, friday.id])).map((it) => [it.id, it]),
    );
    expect(byId.get(jarvis.id)?.name).toBe("Jarvis");
    expect(byId.get(jarvis.id)?.handle).toBeUndefined();
    expect(byId.get(friday.id)).toMatchObject({
      name: "Monday",
      handle: "monday",
      sprite: friday.sprite,
    });
    expect((await directory.live(kit.projectId)).map((it) => it.name)).toEqual([
      "Monday",
    ]);
  });

  it("resolves @handle to the project's agent and starts its host run", async ({
    expect,
  }) => {
    const { agents, messages, rooms, runner, rows, startedJobs } = await boot();
    const { data: jarvis } = await create(agents, kit.owner, {
      name: "Jarvis",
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
    await agents.updateBot.fetch(
      {
        params: { projectId: kit.projectId, botId: jarvis.id },
        body: { name: "Edwin" },
      },
      { user: kit.owner },
    );
    await agents.deleteBot.fetch(
      { params: { projectId: kit.projectId, botId: jarvis.id } },
      { user: kit.owner },
    );
    const page = await messages.listChatMessages.fetch(
      { params: { projectId: kit.projectId, roomId: general.id }, query: {} },
      { user: kit.member },
    );
    expect(page.data.items.find((it) => it.agent)).toMatchObject({
      agentId: jarvis.id,
      agentName: "Edwin",
    });

    // The room's members panel lists it beside the people, once, by the
    // same name (#Q4268).
    const panel = await rooms.listChatRoomMembers.fetch(
      { params: { projectId: kit.projectId, roomId: general.id } },
      { user: kit.member },
    );
    expect(panel.data.agents).toEqual([
      {
        handle: "jarvis",
        agentId: jarvis.id,
        name: "Edwin",
        sprite: BotSprites.fromSeed("jarvis"),
      },
    ]);

    // Another project's agent is plain text here.
    const elsewhere = await kit.projects.createProject.fetch(
      { body: { title: "Other", capabilities: [{ key: "chat" }] } },
      { user: kit.owner },
    );
    await agents.createBot.fetch(
      {
        params: { projectId: elsewhere.data.id },
        body: { name: "Friday" },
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

  it("starts the bot a reply answers, found by its row, one bot at most, none when silent (#Q5991)", async ({
    expect,
  }) => {
    const { agents, messages, rooms, runner, rows, startedJobs } = await boot();
    const { data: jarvis } = await create(agents, kit.owner, {
      name: "Jarvis",
    });
    await create(agents, kit.owner, { name: "Friday" });
    const { data: dm } = await rooms.openDirectChatRoom.fetch(
      { params: { projectId: kit.projectId }, body: { userId: kit.owner.id } },
      { user: kit.member },
    );
    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.member },
      )
    ).data.items.find((it) => it.name === "general")!;
    const answerIn = (roomId: string) =>
      rows.messages.create({
        roomId,
        agent: "jarvis",
        agentId: jarvis.id,
        body: "Checked.",
        references: [],
      });
    const answer = await answerIn(general.id);
    // Renamed since: its old answers still reach it.
    await agents.updateBot.fetch(
      {
        params: { projectId: kit.projectId, botId: jarvis.id },
        body: { name: "Edwin" },
      },
      { user: kit.owner },
    );
    const started = async (body: string, ping?: boolean) => {
      const before = startedJobs.length;
      const { data } = await messages.sendChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId: general.id },
          body: { body, replyTo: answer.id, ping },
        },
        { user: kit.member },
      );
      await kit.alepha.inject(RecordingChatLive).created(data.id);
      await runner.settled();
      expect(data.replyTo).toMatchObject({
        id: answer.id,
        agentName: "Edwin",
        excerpt: "Checked.",
      });
      return {
        jobs: startedJobs.slice(before).map((it) => it.startedBy),
        bots: (
          await rows.mentions.findMany({
            where: { messageId: { eq: data.id } },
          })
        ).map((it) => it.agent),
      };
    };

    // As the member who replied.
    expect(await started("And now?")).toEqual({
      jobs: [kit.member.id],
      bots: ["edwin"],
    });
    expect(await started("Thanks", false)).toEqual({ jobs: [], bots: [] });
    expect((await started("@friday what do you think?")).bots).toEqual([
      "friday",
    ]);

    // In a direct message too. Not settled: a direct message waits before it
    // notifies the other member.
    const before = startedJobs.length;
    await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: dm.id },
        body: { body: "And here?", replyTo: (await answerIn(dm.id)).id },
      },
      { user: kit.member },
    );
    await expect.poll(() => startedJobs.length).toBe(before + 1);

    await agents.deleteBot.fetch(
      { params: { projectId: kit.projectId, botId: jarvis.id } },
      { user: kit.owner },
    );
    expect(await started("Still there?")).toEqual({ jobs: [], bots: [] });
  });

  it("keeps @lore for the built-in with no engine, so enabling one finds no impostor", async ({
    expect,
  }) => {
    const { agents } = await boot(false);

    const error = await create(agents, kit.owner, { name: "Lore" }).catch(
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
    await create(agents, kit.owner, { name: "Jarvis" });
    const listed = await agents.listBots.fetch(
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
