import { BotRunner, ChatRoomController } from "@lore/chat/api";
import { BotTools, ChatTools } from "@lore/chat/mcp";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { BotSprites } from "@lore/core/schemas";
import {
  createTestMemberByProjectId,
  createTestProject,
} from "@lore/core/testing";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import { currentUserAtom } from "alepha/security";
import { describe, it } from "vitest";

import { automationWorld } from "./fixtures/automationWorld.ts";
import { bootChatApp } from "./fixtures/bootChatApp.ts";

/**
 * Chat over MCP (#E161, #Q3933): the rooms, a room's messages, a message
 * sent as the caller. The API's rules are the tools' rules: a private room
 * the caller is not in does not exist for them.
 */
describe("chat tools", () => {
  const boot = async () => {
    const ctx = await bootChatApp();
    const project = await createTestProject(ctx.alepha, {
      title: "Acme",
      capabilities: [{ key: "plan" }, { key: "chat" }],
    });
    const owner = await ctx.signIn(project.createdBy);
    const member = await ctx.signIn();
    await createTestMemberByProjectId(ctx.alepha, project.id, member.id);
    const rooms = ctx.alepha.inject(ChatRoomController);
    for (const [name, isPrivate] of [
      ["general", false],
      ["secret", true],
    ] as const) {
      await rooms.createChatRoom.fetch(
        {
          params: { projectId: project.id },
          body: { name, private: isPrivate },
        },
        { user: owner.user as never },
      );
    }
    const tools = ctx.alepha.inject(ChatTools);
    const bots = ctx.alepha.inject(BotTools);
    // As the transport runs a tool: the caller is in the request context.
    const call = <R>(userId: string, fn: () => R): R =>
      ctx.alepha.context.run(() => {
        ctx.alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
        return fn();
      });
    return { ...ctx, project, owner, member, tools, bots, call };
  };

  it("lists the rooms the caller can see, private ones only to their members", async ({
    expect,
  }) => {
    const ctx = await boot();
    const names = async (userId: string) =>
      (
        await ctx.call(userId, () =>
          ctx.tools.chat_room_list.execute({ project: ctx.project.id }),
        )
      ).rooms
        .map((room: { name: string }) => room.name)
        .sort();

    expect(await names(ctx.owner.id)).toEqual(["general", "secret"]);
    expect(await names(ctx.member.id)).toEqual(["general"]);
  });

  it("sends as the caller and reads it back, and finds no private room it is not in", async ({
    expect,
  }) => {
    const ctx = await boot();

    const sent = await ctx.call(ctx.member.id, () =>
      ctx.tools.chat_message_send.execute({
        project: ctx.project.id,
        room: "#general",
        body: "Deployed from CI.",
      }),
    );
    const page = await ctx.call(ctx.owner.id, () =>
      ctx.tools.chat_message_list.execute({
        project: ctx.project.id,
        room: "general",
      }),
    );
    expect(page.messages[0]).toMatchObject({
      id: sent.id,
      author: ctx.member.id,
      body: "Deployed from CI.",
    });

    await expect(
      ctx.call(ctx.member.id, () =>
        ctx.tools.chat_message_send.execute({
          project: ctx.project.id,
          room: "secret",
          body: "let me in",
        }),
      ),
    ).rejects.toThrow(/No room named "secret"/);
  });

  it("replies to a message, silently or not, and lists what a message replies to (#Q5991)", async ({
    expect,
  }) => {
    const ctx = await boot();
    const send = (
      userId: string,
      params: { body: string; reply_to?: string; silent?: boolean },
    ) =>
      ctx.call(userId, () =>
        ctx.tools.chat_message_send.execute({
          project: ctx.project.id,
          room: "general",
          ...params,
        }),
      );
    const original = await send(ctx.member.id, { body: "Any news?" });
    const loud = await send(ctx.owner.id, {
      body: "Yes",
      reply_to: original.id,
    });
    const silent = await send(ctx.owner.id, {
      body: "More later",
      reply_to: original.id,
      silent: true,
    });

    const page = await ctx.call(ctx.member.id, () =>
      ctx.tools.chat_message_list.execute({
        project: ctx.project.id,
        room: "general",
      }),
    );
    expect(page.messages.map((it) => [it.id, it.replyTo])).toEqual([
      [silent.id, original.id],
      [loud.id, original.id],
      [original.id, undefined],
    ]);
    const { rooms } = await ctx.call(ctx.member.id, () =>
      ctx.tools.chat_room_list.execute({ project: ctx.project.id }),
    );
    expect(rooms.find((it) => it.name === "general")?.mentions).toBe(1);

    await expect(
      send(ctx.owner.id, { body: "Yes", silent: true }),
    ).rejects.toThrow(/reply_to/);
  });

  it("reads back a message longer than 255 characters (#Q4334)", async ({
    expect,
  }) => {
    const ctx = await boot();
    const long = `${"A long agent answer. ".repeat(30)}End.`;

    await ctx.call(ctx.member.id, () =>
      ctx.tools.chat_message_send.execute({
        project: ctx.project.id,
        room: "#general",
        body: long,
      }),
    );
    const page = await ctx.call(ctx.owner.id, () =>
      ctx.tools.chat_message_list.execute({
        project: ctx.project.id,
        room: "general",
      }),
    );
    expect(long.length).toBeGreaterThan(255);
    expect(page.messages[0]?.body).toBe(long);
  });

  it("creates, reads, edits and deletes a bot, as bot:manage only", async ({
    expect,
  }) => {
    const ctx = await boot();
    const as = (userId: string) => ({
      run: <R>(fn: () => R) => ctx.call(userId, fn),
    });
    const owner = as(ctx.owner.id);
    // A real playbook runs past z.text()'s 255 characters (#Q4232).
    const playbook = "Check the feedback, then the monitors. "
      .repeat(20)
      .trim();

    await expect(
      as(ctx.member.id).run(() =>
        ctx.bots.bot_create.execute({
          project: ctx.project.id,
          name: "Jarvis",
        }),
      ),
    ).rejects.toThrow();
    const created = await owner.run(() =>
      ctx.bots.bot_create.execute({
        project: ctx.project.id,
        name: "Jarvis",
        pre_prompt: playbook,
        model: "claude-haiku-5-5",
        tools: ["quest_list", "quest_get"],
      }),
    );
    expect(created).toMatchObject({
      name: "Jarvis",
      model: "claude-haiku-5-5",
      // None picked: the one its lowercase name hashes to (#Q5811).
      sprite: BotSprites.fromSeed("jarvis"),
      tools: ["quest_list", "quest_get"],
    });
    // A name the assistant does not have is refused, and the refusal names
    // the ones it has (#Q4430).
    await expect(
      owner.run(() =>
        ctx.bots.bot_update.execute({
          project: ctx.project.id,
          name: "jarvis",
          tools: ["quest_lst"],
        }),
      ),
    ).rejects.toThrow("No tool is named 'quest_lst'");

    // Every chat reader reads the playbook.
    const read = await as(ctx.member.id).run(() =>
      ctx.bots.bot_get.execute({
        project: ctx.project.id,
        // Any case names it (#Q5857).
        name: "@JarVis",
      }),
    );
    expect(read.pre_prompt).toBe(playbook);

    const updated = await owner.run(() =>
      ctx.bots.bot_update.execute({
        project: ctx.project.id,
        name: "Jarvis",
        new_name: "Friday",
        model: "",
        tools: [],
      }),
    );
    expect(updated.name).toBe("Friday");
    expect(updated.model).toBeUndefined();
    // An empty list is every tool again.
    expect(updated.tools).toBeUndefined();

    await owner.run(() =>
      ctx.bots.bot_delete.execute({
        project: ctx.project.id,
        name: "friday",
      }),
    );
    const listed = await owner.run(() =>
      ctx.bots.bot_list.execute({ project: ctx.project.id }),
    );
    expect(listed).toMatchObject({ bots: [], enabled: false });
    // The names a bot may declare, read with the bots.
    expect(listed.tools).toContain("quest_get");
  });

  it("starts the agent's host run from a message sent over MCP", async ({
    expect,
  }) => {
    const w = await automationWorld({
      APP_SECRET: "test-secret-for-chat-tools-mcp-0123456789abcdef",
    });
    try {
      await w.alepha.inject(ProjectCapabilityController).setCapability.run(
        {
          params: { projectId: w.projectId, key: "chat" },
          body: { enabled: true },
        },
        { user: w.owner },
      );
      await setTestRunners(w.alepha, w.machineId, {
        lanes: { write: 1, read: 1, chat: 4 },
        tools: [
          {
            name: "claude",
            kind: "agent",
            found: true,
            version: "2",
            messages: true,
          },
        ],
      });
      await w.alepha.inject(AgentAccountService).create(
        w.projectId,
        {
          name: "claude-main",
          agent: "claude",
          kind: "subscription",
          secret: "sk-ant-oat01-chat-tools-mcp-token-0123456789",
        },
        w.owner,
      );
      const memberRow = await w.entities.users.create({
        roles: ["user"],
        email: "mcp-member@example.app",
      });
      await createTestMemberByProjectId(w.alepha, w.projectId, memberRow.id);
      const tools = w.alepha.inject(ChatTools);
      const bots = w.alepha.inject(BotTools);
      const call = <R>(userId: string, fn: () => R): R =>
        w.alepha.context.run(() => {
          w.alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
          return fn();
        });

      await call(w.owner.id, () =>
        bots.bot_create.execute({
          project: w.projectId,
          name: "Jarvis",
          pre_prompt: "Answer as Jarvis.",
        }),
      );
      await call(memberRow.id, () =>
        tools.chat_message_send.execute({
          project: w.projectId,
          room: "general",
          body: "@jarvis time to check",
        }),
      );
      await w.alepha.inject(BotRunner).settled();

      const jobs = await w.repos.jobs.findMany({
        where: { projectId: { eq: w.projectId } },
        orderBy: [{ column: "createdAt", direction: "desc" }],
      });
      expect(jobs.length).toBeGreaterThanOrEqual(1);
      await w.alepha.inject(HostJobService).pump(w.hostId);
      const dispatched = await w.repos.jobs.getById(jobs[0]!.id);
      if (dispatched.commandId) {
        await ackMachineCommand(w.alepha, w.machineId, {
          id: dispatched.commandId,
          status: "running",
        });
        const machine = await w.repos.machines.getById(w.machineId);
        await w.alepha.inject(HostJobService).appendLog(machine, {
          type: "log",
          id: dispatched.commandId,
          stream: "stdout",
          data: `${JSON.stringify({ type: "result", subtype: "success", result: "At your service." })}\n`,
          offset: 0,
        });
      }

      const page = await call(memberRow.id, () =>
        tools.chat_message_list.execute({
          project: w.projectId,
          room: "general",
        }),
      );
      expect(page.messages[0]).toMatchObject({
        author: "Jarvis",
        body: "At your service.",
      });
    } finally {
      await w.alepha.stop();
    }
  });

  it("lists direct rooms and reads or sends direct messages by member handle via `to` (#Q5588)", async ({
    expect,
  }) => {
    const ctx = await boot();
    try {
      // Reading before a DM exists returns empty without creating a room.
      const empty = await ctx.call(ctx.owner.id, () =>
        ctx.tools.chat_message_list.execute({
          project: ctx.project.id,
          to: ctx.member.id,
        }),
      );
      expect(empty).toEqual({ messages: [], hasMore: false });

      const beforeList = await ctx.call(ctx.owner.id, () =>
        ctx.tools.chat_room_list.execute({ project: ctx.project.id }),
      );
      expect(beforeList.rooms.some((r) => !!r.direct)).toBe(false);

      // Sending with `to` opens the direct room on first send.
      const sent = await ctx.call(ctx.owner.id, () =>
        ctx.tools.chat_message_send.execute({
          project: ctx.project.id,
          to: ctx.member.id,
          body: "Direct hello via MCP",
        }),
      );
      expect(sent.id).toBeTruthy();

      const afterList = await ctx.call(ctx.owner.id, () =>
        ctx.tools.chat_room_list.execute({ project: ctx.project.id }),
      );
      const directRow = afterList.rooms.find((r) => !!r.direct);
      expect(directRow?.direct).toBeTruthy();

      const readBack = await ctx.call(ctx.member.id, () =>
        ctx.tools.chat_message_list.execute({
          project: ctx.project.id,
          to: ctx.owner.id,
        }),
      );
      expect(readBack.messages).toHaveLength(1);
      expect(readBack.messages[0]?.body).toBe("Direct hello via MCP");
    } finally {
      await ctx.alepha.stop();
    }
  });
});
