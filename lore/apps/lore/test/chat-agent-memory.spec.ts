import {
  ChatAgentController,
  ChatAgentRunner,
  chatAgents,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import { createTestProject } from "@lore/core/testing";
import { FolioDirectoryService } from "@lore/remember/api";
import { folioRevisions, folios } from "@lore/remember/schemas";
import { $repository } from "alepha/orm";
import { describe, it } from "vitest";

import { LoreAgentMemory } from "../src/assistant/LoreAgentMemory.ts";
import { LoreAgentMemoryController } from "../src/assistant/LoreAgentMemoryController.ts";
import { bootAssistant } from "./fixtures/bootAssistant.ts";

class Rows {
  public readonly agents = $repository(chatAgents);
  public readonly folios = $repository(folios);
  public readonly revisions = $repository(folioRevisions);
}

/**
 * A project chat agent's memory (#Q4612): a folio in the `agents`
 * directory, created with the agent, read into every run after its
 * playbook, and rewritten by its own `memory_update` with no card, which
 * reaches that folio and no other.
 */
describe("a chat agent's memory", () => {
  const boot = async () => {
    const ctx = await bootAssistant({
      enabled: "1",
      extra: (alepha) => {
        alepha.inject(Rows);
      },
    });
    const rows = ctx.alepha.inject(Rows);
    const project = await createTestProject(ctx.alepha, {
      title: "Acme",
      capabilities: [{ key: "plan" }, { key: "remember" }, { key: "chat" }],
    });
    const owner = await ctx.signIn(project.createdBy);
    const room = (
      await ctx.alepha.inject(ChatRoomController).createChatRoom.fetch(
        {
          params: { projectId: project.id },
          body: { name: "general", private: false },
        },
        { user: owner.user },
      )
    ).data;
    const agents = ctx.alepha.inject(ChatAgentController);
    const messages = ctx.alepha.inject(ChatMessageController);
    const runner = ctx.alepha.inject(ChatAgentRunner);
    const create = async (handle: string, name: string) =>
      (
        await agents.createChatAgent.fetch(
          {
            params: { projectId: project.id },
            body: { handle, name, prePrompt: "Answer as a butler." },
          },
          { user: owner.user },
        )
      ).data;
    const ask = async (body: string) => {
      await messages.sendChatMessage.fetch(
        { params: { projectId: project.id, roomId: room.id }, body: { body } },
        { user: owner.user },
      );
      await runner.settled();
    };
    const answers = async () =>
      (
        await messages.listChatMessages.fetch(
          { params: { projectId: project.id, roomId: room.id }, query: {} },
          { user: owner.user },
        )
      ).data.items.filter((it) => it.agent);
    const requests = () =>
      ctx.ai.requests as Array<{
        system?: string;
        tools?: Array<{ name: string }>;
        messages: Array<{ content: string }>;
      }>;
    const remember = (content: string) =>
      ctx.ai.script([
        {
          type: "tool_call",
          id: `m-${content.length}`,
          name: "memory_update",
          input: { body: { content } },
        },
      ]);
    return {
      ...ctx,
      rows,
      project,
      owner,
      room,
      agents,
      create,
      ask,
      answers,
      requests,
      remember,
    };
  };

  it("creates the agent's folio in the agents directory, and reuses the directory", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");
    const friday = await ctx.create("friday", "Friday");

    const root = await ctx.alepha
      .inject(FolioDirectoryService)
      .listChildren(ctx.project.id, undefined);
    const named = root.filter((it) => it.name === "agents");
    expect(named).toHaveLength(1);
    const memories = await ctx.rows.folios.findMany({
      where: { directoryId: { eq: named[0]!.id } },
    });
    expect(memories.map((it) => it.title).sort()).toEqual(["Friday", "Jarvis"]);
    const folio = memories.find((it) => it.title === "Jarvis")!;
    expect(jarvis.memoryFolioId).toBe(folio.id);
    expect(jarvis.memoryFolioShortId).toBe(folio.shortId);
    expect(friday.memoryFolioId).not.toBe(folio.id);
    // Listed with its link.
    const listed = (
      await ctx.agents.listChatAgents.fetch(
        { params: { projectId: ctx.project.id } },
        { user: ctx.owner.user },
      )
    ).data.items.find((it) => it.handle === "jarvis");
    expect(listed?.memoryFolioShortId).toBe(folio.shortId);
  });

  it("remembers across conversations: written with no card, read after the playbook, kept in the folio's history", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");

    ctx.remember("- Ada prefers short answers.");
    ctx.ai.script([{ type: "text", text: "Noted." }]);
    await ctx.ask("@jarvis I prefer short answers");

    const [first] = ctx.requests();
    expect(first!.tools?.map((it) => it.name)).toContain("memory_update");
    expect(first!.system).toContain("You have noted nothing yet.");
    const [answer] = await ctx.answers();
    expect(answer?.agentRun).toMatchObject({
      status: "done",
      tools: [
        {
          name: "memory_update",
          state: "done",
          summary: `#F${jarvis.memoryFolioShortId}`,
        },
      ],
    });
    const folio = (await ctx.rows.folios.findById(jarvis.memoryFolioId!))!;
    expect(folio.content).toBe("- Ada prefers short answers.");
    const history = await ctx.rows.revisions.findMany({
      where: { folioId: { eq: folio.id } },
    });
    expect(history.length).toBeGreaterThanOrEqual(1);

    // A new conversation, in another room: nothing of the first one
    // reaches the model but the memory.
    const random = (
      await ctx.alepha.inject(ChatRoomController).createChatRoom.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { name: "random", private: false },
        },
        { user: ctx.owner.user },
      )
    ).data;
    ctx.ai.script([{ type: "text", text: "Hello." }]);
    await ctx.alepha.inject(ChatMessageController).sendChatMessage.fetch(
      {
        params: { projectId: ctx.project.id, roomId: random.id },
        body: { body: "@jarvis hello again" },
      },
      { user: ctx.owner.user },
    );
    await ctx.alepha.inject(ChatAgentRunner).settled();
    const second = ctx.requests().at(-1) as {
      system?: string;
      messages: Array<{ content: string }>;
    };
    expect(
      second.messages.some((it) => it.content.includes("I prefer short")),
    ).toBe(false);
    const playbook = second.system!.indexOf("Answer as a butler.");
    const memory = second.system!.indexOf(
      "<agent-memory>\n- Ada prefers short answers.\n</agent-memory>",
    );
    expect(playbook).toBeGreaterThan(0);
    expect(memory).toBeGreaterThan(playbook);
  });

  it("writes its own folio and no other, whatever the model passes", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");
    const friday = await ctx.create("friday", "Friday");
    const other = (await ctx.rows.folios.findById(friday.memoryFolioId!))!;

    ctx.ai.script([
      {
        type: "tool_call",
        id: "m-1",
        name: "memory_update",
        input: {
          body: {
            content: "- Noted by Jarvis.",
            id: other.id,
            shortId: other.shortId,
          },
          params: { id: other.id },
        },
      },
    ]);
    ctx.ai.script([{ type: "text", text: "Noted." }]);
    await ctx.ask("@jarvis note it in Friday's memory");

    expect(
      (await ctx.rows.folios.findById(friday.memoryFolioId!))!.content,
    ).toBe("");
    const [answer] = await ctx.answers();
    const step = answer?.agentRun?.tools?.[0];
    expect(step?.name).toBe("memory_update");
    // The extra keys are dropped: what it wrote is its own memory.
    expect(step?.state).toBe("done");
    expect(
      (await ctx.rows.folios.findById(jarvis.memoryFolioId!))!.content,
    ).toBe("- Noted by Jarvis.");
  });

  it("refuses a memory past the cap, and leaves the folio as it was", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");

    ctx.remember("x".repeat(LoreAgentMemory.CAP + 1));
    ctx.ai.script([{ type: "text", text: "Too long." }]);
    await ctx.ask("@jarvis remember everything");

    const [answer] = await ctx.answers();
    expect(answer?.agentRun?.tools).toEqual([
      { name: "memory_update", state: "failed" },
    ]);
    const folio = (await ctx.rows.folios.findById(jarvis.memoryFolioId!))!;
    expect(folio.content).toBe("");
  });

  it("writes no folio outside an agent's run, and is never offered to @lore", async ({
    expect,
  }) => {
    const ctx = await boot();
    await ctx.create("jarvis", "Jarvis");
    const before = await ctx.rows.folios.findMany({});

    const refused = await ctx.alepha
      .inject(LoreAgentMemoryController)
      .memory_update.run(
        { body: { content: "Not a run." } },
        { user: ctx.owner.user },
      )
      .catch((error: Error) => error);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toContain("chat agent's own");

    ctx.remember("From @lore.");
    ctx.ai.script([{ type: "text", text: "I cannot." }]);
    await ctx.ask("@lore remember this");
    const [lore] = ctx.requests();
    expect(lore!.tools?.map((it) => it.name) ?? []).not.toContain(
      "memory_update",
    );
    const after = await ctx.rows.folios.findMany({});
    expect(after.map((it) => [it.id, it.content])).toEqual(
      before.map((it) => [it.id, it.content]),
    );
  });

  it("creates a missing memory on the agent's first write", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");
    // An agent saved before memories existed.
    await ctx.rows.agents.updateById(jarvis.id, {
      memoryFolioId: null,
    } as never);

    ctx.remember("- Ship on Fridays.");
    ctx.ai.script([{ type: "text", text: "Noted." }]);
    await ctx.ask("@jarvis we ship on Fridays");

    const agent = (await ctx.rows.agents.findById(jarvis.id))!;
    expect(agent.memoryFolioId).toBeDefined();
    expect(agent.memoryFolioId).not.toBe(jarvis.memoryFolioId);
    const folio = (await ctx.rows.folios.findById(agent.memoryFolioId!))!;
    // The first one is still there: a second "Jarvis" is suffixed.
    expect(folio.title).toMatch(/^Jarvis ./);
    expect(folio.content).toBe("- Ship on Fridays.");
  });
});
