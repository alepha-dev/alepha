import {
  BotController,
  BotMemoryService,
  BotRunner,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  AgentJobs,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import { FolioController, FolioHistoryService } from "@lore/remember/api";
import { ApiKeyController } from "alepha/api/keys";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * `memory_update` MCP tool for host-backed bots (#E202, #Q4897, #Q5993):
 * - Visible in `tools/list` ONLY to a job key naming a bot, a project's or a
 *   built-in, in a chat or a job (even when the bot's declared tools narrow
 *   the others).
 * - Hidden from `tools/list` and refused on `tools/call` for a job no bot
 *   runs and member API keys.
 * - Never takes a bot in arguments; writes only its own bot's memory
 *   folio, enforcing the 8,000-character cap and preserving folio history.
 */
describe("memory_update MCP tool (#Q4897)", () => {
  let w: AutomationWorld;
  let generalRoomId: string;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-memory-mcp-0123456789",
    });
    for (const key of ["chat", "remember", "prompts"] as const) {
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
        secret: "sk-ant-oat01-chat-memory-mcp-token-0123456789",
      },
      w.owner,
    );
    const rooms = await w.alepha
      .inject(ChatRoomController)
      .listChatRooms.fetch(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      );
    generalRoomId = rooms.data.items.find((it) => it.name === "general")!.id;
  });

  afterEach(async () => {
    await w.stop();
  });

  const listTools = async (token: string): Promise<string[]> => {
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const response = await fetch(`${w.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: cursor ? { cursor } : {},
        }),
      });
      const json = (await response.json()) as {
        result?: {
          tools?: Array<{ name: string }>;
          nextCursor?: string;
        };
      };
      for (const tool of json.result?.tools ?? []) {
        names.push(tool.name);
      }
      cursor = json.result?.nextCursor;
    } while (cursor);
    return names;
  };

  const startMentionJob = async (
    body: string,
    user: UserAccountToken = w.owner,
  ) => {
    await w.alepha.inject(ChatMessageController).sendChatMessage.run(
      {
        params: { projectId: w.projectId, roomId: generalRoomId },
        body: { body },
      },
      { user },
    );
    await w.alepha.inject(BotRunner).settled();
    const jobs = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    const job = jobs[0]!;
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(job.id);
    if (dispatched.commandId) {
      await ackMachineCommand(w.alepha, w.machineId, {
        id: dispatched.commandId,
        status: "running",
      });
    }
    const token = await w.keyOf(job.id);
    return { job, token };
  };

  it("exposes memory_update to project bot job keys, writes only that agent's folio with history, and enforces the 8000-char cap", async ({
    expect,
  }) => {
    const jarvis = await w.alepha.inject(BotController).createBot.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "Jarvis",
          prePrompt: "Be concise.",
          // Narrowed tools: `memory_update` stays available automatically.
          tools: ["quest_list"],
        },
      },
      { user: w.owner },
    );
    const friday = await w.alepha.inject(BotController).createBot.run(
      {
        params: { projectId: w.projectId },
        body: { name: "Friday", prePrompt: "Track bugs." },
      },
      { user: w.owner },
    );
    expect(jarvis.memoryFolioId).toBeDefined();
    expect(friday.memoryFolioId).toBeDefined();

    const { token: jarvisToken } = await startMentionJob(
      "@jarvis remember we ship on Fridays",
    );

    // Visible in tools/list for Jarvis (alongside declared `quest_list`).
    const jarvisTools = await listTools(jarvisToken);
    // `chat_attachment_get` is every chat's (#Q5160), `card_show` too (#E249).
    expect(jarvisTools.sort()).toEqual([
      "card_show",
      "chat_attachment_get",
      "memory_update",
      "quest_list",
    ]);

    // First write succeeds with no confirmation card (even if extra bogus agent fields are passed).
    const first = await w.mcp(jarvisToken, "memory_update", {
      content: "- Ship on Fridays.",
      agent: friday.id,
      folioId: friday.memoryFolioId,
    });
    expect(first.result?.isError).not.toBe(true);
    const parsedFirst = JSON.parse(
      first.result?.content?.[0]?.text ?? "{}",
    ) as {
      id: string;
      shortId: number;
      length: number;
      version: number;
    };
    expect(parsedFirst.id).toBe(jarvis.memoryFolioId);
    expect(parsedFirst.length).toBe("- Ship on Fridays.".length);

    // Friday's folio is untouched; Jarvis's folio has the new text.
    const jarvisFolio = await w.alepha
      .inject(FolioController)
      .get.run({ params: { id: jarvis.memoryFolioId! } }, { user: w.owner });
    const fridayFolio = await w.alepha
      .inject(FolioController)
      .get.run({ params: { id: friday.memoryFolioId! } }, { user: w.owner });
    expect(jarvisFolio.content).toBe("- Ship on Fridays.");
    expect(fridayFolio.content).toBe("");

    // Second write by another member preserves revision history (distinct author does not coalesce).
    const otherUser = await w.entities.users.create({
      roles: ["user"],
      email: "teammate@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, otherUser.id, {
      rank: "member",
    });
    const teammate: UserAccountToken = {
      id: otherUser.id,
      email: otherUser.email,
      name: otherUser.username,
      roles: ["user"],
    };
    const { token: teammateJarvisToken } = await startMentionJob(
      "@jarvis remember to keep replies brief",
      teammate,
    );
    const second = await w.mcp(teammateJarvisToken, "memory_update", {
      content: "- Ship on Fridays.\n- Keep replies brief.",
      version: parsedFirst.version,
    });
    expect(second.result?.isError).not.toBe(true);
    const revisions = await w.alepha
      .inject(FolioHistoryService)
      .listRevisions(jarvis.memoryFolioId!);
    expect(revisions.length).toBeGreaterThanOrEqual(2);
    expect(
      revisions.some((it) => it.contentSnapshot === "- Ship on Fridays."),
    ).toBe(true);

    // Past the 8000-char cap is refused and leaves the folio unchanged.
    const tooLong = await w.mcp(jarvisToken, "memory_update", {
      content: "x".repeat(BotMemoryService.CAP + 1),
    });
    expect(tooLong.result?.isError).toBe(true);
    expect(tooLong.result?.content?.[0]?.text).toContain(
      String(BotMemoryService.CAP),
    );
    const afterRefusal = await w.alepha
      .inject(FolioController)
      .get.run({ params: { id: jarvis.memoryFolioId! } }, { user: w.owner });
    expect(afterRefusal.content).toBe(
      "- Ship on Fridays.\n- Keep replies brief.",
    );
  });

  it("shows memory_update to a built-in's key, and hides and refuses it for a job of no bot and a member API key", async ({
    expect,
  }) => {
    // 1. A built-in's, in a chat and in a job with declared tools.
    const { token: loreToken } = await startMentionJob("@lore remember this");
    expect(await listTools(loreToken)).toContain("memory_update");
    const review = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Review",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "mem-review",
      bot: "reviewer",
      allowedTools: ["quest_list"],
    });
    expect((await listTools(await w.keyOf(review.id))).sort()).toEqual([
      "chat_attachment_get",
      "memory_update",
      "quest_list",
    ]);

    // 2. Non-bot job key (prompt job).
    const nonChatJob = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Non-chat job",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "mem-test",
    });
    const nonChatToken = await w.keyOf(nonChatJob.id);
    expect(await listTools(nonChatToken)).not.toContain("memory_update");
    const nonChatCall = await w.mcp(nonChatToken, "memory_update", {
      content: "From prompt job",
    });
    expect(nonChatCall.result?.isError).toBe(true);
    expect(nonChatCall.result?.content?.[0]?.text).toContain(
      "this job runs as no bot",
    );

    // 3. Member's own API key token.
    const { token: memberToken } = await w.alepha
      .inject(ApiKeyController)
      .createApiKey.run({ body: { name: "member-key" } }, { user: w.owner });
    expect(await listTools(memberToken)).not.toContain("memory_update");
    const memberCall = await w.mcp(memberToken, "memory_update", {
      content: "From member token",
    });
    expect(memberCall.result?.isError).toBe(true);
    expect(memberCall.result?.content?.[0]?.text).toContain(
      "not with a member token",
    );
  });
});
