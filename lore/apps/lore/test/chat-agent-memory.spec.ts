import {
  ChatAgentController,
  ChatAgentMemoryService,
  ChatAgentRunner,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import { ChatMemoryTools } from "@lore/chat/mcp";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import {
  FolioController,
  FolioDirectoryService,
  FolioHistoryService,
} from "@lore/remember/api";
import { afterEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A project chat agent's memory (#Q4612, #Q4897, #Q4899): a folio in the
 * `agents` directory, created with the agent, read into every host session
 * preamble after its playbook, and rewritten by its own `memory_update` MCP
 * tool with no card, reaching that folio and no other.
 */
describe("a chat agent's memory", () => {
  let w: AutomationWorld | undefined;

  afterEach(async () => {
    await w?.alepha.stop();
    w = undefined;
  });

  const boot = async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-chat-agent-memory-0123456789abcdef",
    });
    for (const key of ["remember", "chat"] as const) {
      await w.alepha.inject(ProjectCapabilityController).setCapability.run(
        {
          params: { projectId: w.projectId, key },
          body: { enabled: true },
        },
        { user: w.owner },
      );
    }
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
        secret: "sk-ant-oat01-chat-agent-memory-token-0123456789",
      },
      w.owner,
    );
    const rooms = w.alepha.inject(ChatRoomController);
    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      )
    ).data.items.find((it) => it.name === "general")!;
    const agents = w.alepha.inject(ChatAgentController);
    const messages = w.alepha.inject(ChatMessageController);
    const runner = w.alepha.inject(ChatAgentRunner);
    const folios = w.alepha.inject(FolioController);
    const history = w.alepha.inject(FolioHistoryService);

    const readFolio = async (id: string) =>
      folios.get.run({ params: { id } }, { user: w!.owner });

    const create = async (handle: string, name: string) =>
      (
        await agents.createChatAgent.fetch(
          {
            params: { projectId: w!.projectId },
            body: { handle, name, prePrompt: "Answer as a butler." },
          },
          { user: w!.owner },
        )
      ).data;

    const startTurn = async (roomId: string, body: string) => {
      await messages.sendChatMessage.fetch(
        { params: { projectId: w!.projectId, roomId }, body: { body } },
        { user: w!.owner },
      );
      await runner.settled();
      const jobs = await w!.repos.jobs.findMany({
        where: { projectId: { eq: w!.projectId } },
        orderBy: [{ column: "createdAt", direction: "desc" }],
      });
      const job = jobs[0]!;
      await w!.alepha.inject(HostJobService).pump(w!.hostId);
      const dispatched = await w!.repos.jobs.getById(job.id);
      if (dispatched.commandId) {
        await ackMachineCommand(w!.alepha, w!.machineId, {
          id: dispatched.commandId,
          status: "running",
        });
      }
      const token = await w!.keyOf(job.id);
      return { job, token };
    };

    return {
      w,
      rooms,
      general,
      agents,
      folios,
      history,
      readFolio,
      create,
      startTurn,
    };
  };

  it("creates the agent's folio in the agents directory, and reuses the directory", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");
    const friday = await ctx.create("friday", "Friday");

    const root = await ctx.w.alepha
      .inject(FolioDirectoryService)
      .listChildren(ctx.w.projectId, undefined);
    const named = root.filter((it) => it.name === "agents");
    expect(named).toHaveLength(1);
    const jarvisFolio = await ctx.readFolio(jarvis.memoryFolioId!);
    const fridayFolio = await ctx.readFolio(friday.memoryFolioId!);
    expect(jarvisFolio.directoryId).toBe(named[0]!.id);
    expect(fridayFolio.directoryId).toBe(named[0]!.id);
    expect(jarvisFolio.title).toBe("Jarvis");
    expect(fridayFolio.title).toBe("Friday");
    expect(jarvis.memoryFolioShortId).toBe(jarvisFolio.shortId);
    expect(friday.memoryFolioId).not.toBe(jarvisFolio.id);
    const listed = (
      await ctx.agents.listChatAgents.fetch(
        { params: { projectId: ctx.w.projectId } },
        { user: ctx.w.owner },
      )
    ).data.items.find((it) => it.handle === "jarvis");
    expect(listed?.memoryFolioShortId).toBe(jarvisFolio.shortId);
  });

  it("remembers across conversations: written with no card, read after the playbook, kept in the folio's history", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");

    const first = await ctx.startTurn(
      ctx.general.id,
      "@jarvis I prefer short answers",
    );
    expect(first.job.input.prompt).toContain("You have noted nothing yet.");

    const write = await ctx.w.mcp(first.token, "memory_update", {
      content: "- Ada prefers short answers.",
    });
    expect(write.result?.isError).not.toBe(true);

    const folio = await ctx.readFolio(jarvis.memoryFolioId!);
    expect(folio.content).toBe("- Ada prefers short answers.");
    const revisions = await ctx.history.listRevisions(folio.id);
    expect(revisions.length).toBeGreaterThanOrEqual(1);

    // A new conversation, in another room: nothing of the first one reaches
    // the model except the persisted memory after the playbook.
    const random = (
      await ctx.rooms.createChatRoom.fetch(
        {
          params: { projectId: ctx.w.projectId },
          body: { name: "random", private: false },
        },
        { user: ctx.w.owner },
      )
    ).data;
    const second = await ctx.startTurn(random.id, "@jarvis hello again");
    const prompt = second.job.input.prompt ?? "";
    expect(prompt).not.toContain("I prefer short answers");
    const playbook = prompt.indexOf("Answer as a butler.");
    const memory = prompt.indexOf(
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
    const other = await ctx.readFolio(friday.memoryFolioId!);

    const { token } = await ctx.startTurn(
      ctx.general.id,
      "@jarvis note it in Friday's memory",
    );
    const res = await ctx.w.mcp(token, "memory_update", {
      content: "- Noted by Jarvis.",
      id: other.id,
      shortId: other.shortId,
    });
    expect(res.result?.isError).not.toBe(true);
    expect((await ctx.readFolio(friday.memoryFolioId!)).content).toBe("");
    expect((await ctx.readFolio(jarvis.memoryFolioId!)).content).toBe(
      "- Noted by Jarvis.",
    );
  });

  it("refuses a memory past the cap, and leaves the folio as it was", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");

    const { token } = await ctx.startTurn(
      ctx.general.id,
      "@jarvis remember everything",
    );
    const res = await ctx.w.mcp(token, "memory_update", {
      content: "x".repeat(ChatAgentMemoryService.CAP + 1),
    });
    expect(res.result?.isError).toBe(true);
    expect((await ctx.readFolio(jarvis.memoryFolioId!)).content).toBe("");
  });

  it("writes no folio outside an agent's run, and refuses @lore", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");

    const refused = await ctx.w.alepha
      .inject(ChatMemoryTools)
      .memory_update.execute({ content: "Not a run." }, { data: ctx.w.owner })
      .catch((error: Error) => error);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toContain("chat agent's own");

    const { token: loreToken } = await ctx.startTurn(
      ctx.general.id,
      "@lore remember this",
    );
    const loreWrite = await ctx.w.mcp(loreToken, "memory_update", {
      content: "From @lore.",
    });
    expect(loreWrite.result?.isError).toBe(true);
    expect((await ctx.readFolio(jarvis.memoryFolioId!)).content).toBe("");
  });

  it("creates a replacement memory folio when the original was deleted", async ({
    expect,
  }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");
    await ctx.folios.delete.run(
      { params: { id: jarvis.memoryFolioId! } },
      { user: ctx.w.owner },
    );

    const { token } = await ctx.startTurn(
      ctx.general.id,
      "@jarvis we ship on Fridays",
    );
    const res = await ctx.w.mcp(token, "memory_update", {
      content: "- Ship on Fridays.",
    });
    expect(res.result?.isError).not.toBe(true);

    const updated = await ctx.agents.getChatAgent.run(
      { params: { projectId: ctx.w.projectId, agentId: jarvis.id } },
      { user: ctx.w.owner },
    );
    expect(updated.memoryFolioId).toBeDefined();
    expect(updated.memoryFolioId).not.toBe(jarvis.memoryFolioId);
    const folio = await ctx.readFolio(updated.memoryFolioId!);
    expect(folio.content).toBe("- Ship on Fridays.");
  });
});
