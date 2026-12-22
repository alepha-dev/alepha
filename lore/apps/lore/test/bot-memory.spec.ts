import {
  BotController,
  BotMemoryService,
  BotRunner,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import { BotMemoryTools } from "@lore/chat/mcp";
import {
  AgentAccountService,
  AgentJobs,
  HostJobService,
  LorePermissions,
  ProjectCapabilityController,
  ProjectSecurityService,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import {
  FolioController,
  FolioDirectoryService,
  FolioHistoryService,
} from "@lore/remember/api";
import { RankService } from "alepha/api/organizations";
import { afterEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A bot's memory (#Q4612, #Q4897, #Q4899, #Q5993): a folio in the `agents`
 * directory, read into the preamble of each of its chats and jobs after its
 * playbook, and rewritten by its own `memory_update` MCP tool with no card,
 * reaching that folio and no other. A project bot's is created with it, a
 * built-in's by its first write.
 */
describe("a bot's memory", () => {
  let w: AutomationWorld | undefined;

  afterEach(async () => {
    await w?.alepha.stop();
    w = undefined;
  });

  const boot = async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-bot-memory-0123456789abcdef",
    });
    for (const key of ["remember", "chat", "prompts"] as const) {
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
        secret: "sk-ant-oat01-bot-memory-token-0123456789",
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
    const agents = w.alepha.inject(BotController);
    const messages = w.alepha.inject(ChatMessageController);
    const runner = w.alepha.inject(BotRunner);
    const folios = w.alepha.inject(FolioController);
    const history = w.alepha.inject(FolioHistoryService);

    const readFolio = async (id: string) =>
      folios.get.run({ params: { id } }, { user: w!.owner });

    const create = async (handle: string, name: string) =>
      (
        await agents.createBot.fetch(
          {
            params: { projectId: w!.projectId },
            body: { name, prePrompt: "Answer as a butler." },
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

    // What a run of a built-in is given, and the key it holds.
    const startJob = async (
      bot: string,
      allowedTools?: string[],
      startedBy = w!.owner.id,
    ) => {
      const job = await w!.alepha.inject(AgentJobs).start({
        projectId: w!.projectId,
        prompt: "Look at the open quests.",
        source: { mode: "none" },
        startedBy,
        subjectType: "prompt",
        subjectId: "look",
        bot,
        ...(allowedTools ? { allowedTools } : {}),
      });
      const { input } = await w!.repos.jobs.getById(job.id);
      return { prompt: input.prompt ?? "", token: await w!.keyOf(job.id) };
    };

    const remember = async (
      token: string,
      content: string,
      version?: number,
    ) => {
      const res = await w!.mcp(token, "memory_update", {
        content,
        ...(version === undefined ? {} : { version }),
      });
      const text = res.result?.content?.[0]?.text ?? "";
      return {
        refused: res.result?.isError === true,
        text,
        saved: (res.result?.isError ? {} : JSON.parse(text)) as {
          id: string;
          shortId: number;
          version: number;
        },
      };
    };

    const builtin = async (handle: string) =>
      (
        await agents.listBots.fetch(
          { params: { projectId: w!.projectId } },
          { user: w!.owner },
        )
      ).data.items.find((it) => it.handle === handle)!;

    return {
      w,
      startJob,
      remember,
      builtin,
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
      await ctx.agents.listBots.fetch(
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
      content: "x".repeat(BotMemoryService.CAP + 1),
    });
    expect(res.result?.isError).toBe(true);
    expect((await ctx.readFolio(jarvis.memoryFolioId!)).content).toBe("");
  });

  it("writes no folio outside a bot's run", async ({ expect }) => {
    const ctx = await boot();
    const jarvis = await ctx.create("jarvis", "Jarvis");

    const refused = await ctx.w.alepha
      .inject(BotMemoryTools)
      .memory_update.execute({ content: "Not a run." }, { data: ctx.w.owner })
      .catch((error: Error) => error);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toContain("bot's own");
    expect((await ctx.readFolio(jarvis.memoryFolioId!)).content).toBe("");
  });

  it("gives @lore a memory of its own, read in its next conversation", async ({
    expect,
  }) => {
    const ctx = await boot();
    const first = await ctx.startTurn(
      ctx.general.id,
      "@lore remember that we ship on Fridays",
    );
    expect(first.job.input.prompt).toContain("You have noted nothing yet.");
    expect(first.job.input.prompt).toContain("`version: 0`");

    const write = await ctx.remember(first.token, "- Ship on Fridays.", 0);
    expect(write.refused).toBe(false);
    const folio = await ctx.readFolio(write.saved.id);
    expect(folio).toMatchObject({
      title: "Lore",
      content: "- Ship on Fridays.",
    });
    expect(
      (
        await ctx.w.alepha
          .inject(FolioDirectoryService)
          .listChildren(ctx.w.projectId, undefined)
      ).find((it) => it.id === folio.directoryId)?.name,
    ).toBe("agents");

    // Its version goes on from the call: no reading in between.
    const again = await ctx.remember(
      first.token,
      "- Ship on Fridays, before noon.",
      write.saved.version,
    );
    expect(again).toMatchObject({ refused: false });
    expect(again.saved.id).toBe(folio.id);

    const random = (
      await ctx.rooms.createChatRoom.fetch(
        {
          params: { projectId: ctx.w.projectId },
          body: { name: "random", private: false },
        },
        { user: ctx.w.owner },
      )
    ).data;
    const second = await ctx.startTurn(random.id, "@lore when do we ship?");
    expect(second.job.input.prompt).toContain(
      "<agent-memory>\n- Ship on Fridays, before noon.\n</agent-memory>",
    );
    expect(second.job.input.prompt).toContain(
      `\`version: ${again.saved.version}\``,
    );
  });

  it("gives a job-mode built-in a memory, whatever its declared tools, read by its next run and no other bot's", async ({
    expect,
  }) => {
    const ctx = await boot();
    const first = await ctx.startJob("reviewer", ["quest_list"]);
    expect(first.prompt).toContain("## Your memory");
    expect(first.prompt).toContain("What this run did is not a memory");
    expect(first.prompt).toContain("Look at the open quests.");
    const refused = await ctx.w.mcp(first.token, "quest_get", { shortId: 1 });
    expect(refused.result?.isError).toBe(true);

    const write = await ctx.remember(first.token, "- Specs run on SQLite.", 0);
    expect(write.refused).toBe(false);
    expect((await ctx.readFolio(write.saved.id)).title).toBe("Reviewer");

    const notes = "<agent-memory>\n- Specs run on SQLite.\n</agent-memory>";
    expect((await ctx.startJob("reviewer")).prompt).toContain(notes);
    expect((await ctx.startJob("triager")).prompt).not.toContain(notes);
    expect(
      (await ctx.startTurn(ctx.general.id, "@lore hello")).job.input.prompt,
    ).not.toContain(notes);
  });

  it("keeps a built-in's memory through Reset to defaults, and does not mark it customized", async ({
    expect,
  }) => {
    const ctx = await boot();
    const { token } = await ctx.startJob("reviewer");
    const { saved } = await ctx.remember(token, "- Specs run on SQLite.");
    expect(await ctx.builtin("reviewer")).toMatchObject({
      overridden: false,
      memoryFolioId: saved.id,
      memoryFolioShortId: saved.shortId,
    });
    expect((await ctx.builtin("triager")).memoryFolioShortId).toBeUndefined();

    const params = { projectId: ctx.w.projectId, botId: "reviewer" };
    const as = { user: ctx.w.owner };
    const changed = await ctx.agents.updateBot.run(
      { params, body: { prePrompt: "Be strict." } },
      as,
    );
    expect(changed).toMatchObject({
      overridden: true,
      memoryFolioShortId: saved.shortId,
    });
    await ctx.agents.resetBot.run({ params }, as);
    expect(await ctx.builtin("reviewer")).toMatchObject({
      overridden: false,
      memoryFolioShortId: saved.shortId,
    });
    expect((await ctx.startJob("reviewer")).prompt).toContain(
      "- Specs run on SQLite.",
    );
  });

  it("refuses a rewrite of a memory that changed since, and gives it to merge", async ({
    expect,
  }) => {
    const ctx = await boot();
    const [one, two] = [
      await ctx.startJob("reviewer"),
      await ctx.startJob("reviewer"),
    ];
    // Both read an empty memory.
    const first = await ctx.remember(one.token, "- From the first run.", 0);
    const late = await ctx.remember(two.token, "- From the second run.", 0);
    expect(late.refused).toBe(true);
    expect(late.text).toContain("- From the first run.");
    expect(late.text).toContain(`version: ${first.saved.version}`);
    // A call that names no version saw none.
    expect((await ctx.remember(two.token, "- Blind.")).refused).toBe(true);
    expect((await ctx.readFolio(first.saved.id)).content).toBe(
      "- From the first run.",
    );

    const merged = await ctx.remember(
      two.token,
      "- From the first run.\n- From the second run.",
      first.saved.version,
    );
    expect(merged.refused).toBe(false);
    // A member's edit counts as well.
    await ctx.folios.update.run(
      {
        params: { id: first.saved.id },
        body: { content: "- Corrected by Ada." },
      },
      { user: ctx.w.owner },
    );
    const stale = await ctx.remember(one.token, "- Old.", merged.saved.version);
    expect(stale.refused).toBe(true);
    expect(stale.text).toContain("- Corrected by Ada.");
  });

  it("gives nothing of a memory to a run whose member may not read folios, or with Remember off", async ({
    expect,
  }) => {
    const ctx = await boot();
    const { alepha, projectId, owner } = ctx.w;
    const noted = await ctx.startJob("reviewer");
    await ctx.remember(noted.token, "- The vault is in Lyon.", 0);

    const security = alepha.inject(ProjectSecurityService);
    const organizationId = (await security.organizationIdOf(projectId))!;
    const blind = await ctx.w.entities.users.create({ roles: ["user"] });
    await createTestMemberByProjectId(alepha, projectId, blind.id);
    await alepha.inject(RankService).save(
      organizationId,
      {
        key: "blind",
        name: "blind",
        permissions: [...LorePermissions.FLOOR, "folio:write"].filter(
          (it) => it !== "folio:read",
        ),
      },
      owner,
    );
    await createTestMemberByProjectId(alepha, projectId, blind.id, {
      rank: "blind",
    });
    const theirs = await ctx.startJob("reviewer", undefined, blind.id);
    for (const version of [undefined, 0]) {
      const refused = await ctx.remember(theirs.token, "- Mine.", version);
      expect(refused.refused).toBe(true);
      expect(refused.text).toContain("folio:read");
      expect(refused.text).not.toContain("Lyon");
    }

    const before = await ctx.startJob("reviewer");
    await alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId, key: "remember" },
        body: { enabled: false },
      },
      { user: owner },
    );
    const off = await ctx.remember(before.token, "- Mine.");
    expect(off.refused).toBe(true);
    expect(off.text).not.toContain("Lyon");
  });

  it("loses nothing when two runs write a first memory at once", async ({
    expect,
  }) => {
    const ctx = await boot();
    const runs = [
      await ctx.startJob("reviewer"),
      await ctx.startJob("reviewer"),
    ];
    const results = await Promise.all(
      runs.map((run, i) => ctx.remember(run.token, `- Run ${i}.`, 0)),
    );
    const written = results.filter((it) => !it.refused);
    expect(written).toHaveLength(1);
    const kept = await ctx.builtin("reviewer");
    expect(kept.memoryFolioId).toBe(written[0]!.saved.id);
    expect((await ctx.readFolio(kept.memoryFolioId!)).content).toBe(
      `- Run ${results.indexOf(written[0]!)}.`,
    );
    // No second folio left behind that nobody reads.
    const listed = await ctx.folios.list.run(
      { query: { projectId: ctx.w.projectId } },
      { user: ctx.w.owner },
    );
    expect(listed.filter((it) => it.title.startsWith("Reviewer"))).toHaveLength(
      1,
    );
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

    const updated = await ctx.agents.getBot.run(
      { params: { projectId: ctx.w.projectId, botId: jarvis.id } },
      { user: ctx.w.owner },
    );
    expect(updated.memoryFolioId).toBeDefined();
    expect(updated.memoryFolioId).not.toBe(jarvis.memoryFolioId);
    const folio = await ctx.readFolio(updated.memoryFolioId!);
    expect(folio.content).toBe("- Ship on Fridays.");
  });
});
