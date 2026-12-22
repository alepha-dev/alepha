import {
  BotRunner,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import type { ChatMessageResource } from "@lore/chat/schemas";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import type { Alepha } from "alepha";
import type { UserAccountToken } from "alepha/security";

import { type AutomationWorld, automationWorld } from "./automationWorld.ts";

/**
 * A project with Chat on and an Agent host that answers chat turns, for the
 * card specs (#E249): a member mentions a bot in `general`, the bot's turn
 * starts a job, and its chat-scoped key calls `card_show`.
 */
export interface CardWorld extends AutomationWorld {
  generalRoomId: string;
  /**
   * The tool names `tools/list` answers to `token`.
   */
  listTools: (token: string) => Promise<string[]>;
  /**
   * `body` sent in `general` by `user`, and the job and key of the bot turn
   * it started.
   */
  mention: (
    body: string,
    user?: UserAccountToken,
  ) => Promise<{ jobId: string; token: string }>;
  /**
   * The room's messages, oldest first, as the owner reads them.
   */
  messages: (user?: UserAccountToken) => Promise<ChatMessageResource[]>;
}

export const cardWorld = async (
  /** Substitutions of the spec's own, made before anything boots. */
  configure?: (alepha: Alepha) => void,
): Promise<CardWorld> => {
  const w = await automationWorld(
    { APP_SECRET: "test-secret-for-sealing-chat-cards-0123456789abcdef" },
    configure,
  );
  for (const key of ["chat", "remember", "prompts"] as const) {
    await w.alepha
      .inject(ProjectCapabilityController)
      .setCapability.run(
        { params: { projectId: w.projectId, key }, body: { enabled: true } },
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
      secret: "sk-ant-oat01-chat-cards-token-0123456789abcdef",
    },
    w.owner,
  );
  const rooms = await w.alepha
    .inject(ChatRoomController)
    .listChatRooms.fetch(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
  const generalRoomId = rooms.data.items.find(
    (it) => it.name === "general",
  )!.id;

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
        result?: { tools?: Array<{ name: string }>; nextCursor?: string };
      };
      for (const tool of json.result?.tools ?? []) names.push(tool.name);
      cursor = json.result?.nextCursor;
    } while (cursor);
    return names;
  };

  const mention = async (body: string, user: UserAccountToken = w.owner) => {
    const before = new Set(
      (
        await w.repos.jobs.findMany({
          where: { projectId: { eq: w.projectId } },
        })
      ).map((it) => it.id),
    );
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
    const job = jobs.find((it) => !before.has(it.id)) ?? jobs[0]!;
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(job.id);
    if (dispatched.commandId) {
      await ackMachineCommand(w.alepha, w.machineId, {
        id: dispatched.commandId,
        status: "running",
      });
    }
    return { jobId: job.id, token: await w.keyOf(job.id) };
  };

  const messages = async (user: UserAccountToken = w.owner) => {
    const page = await w.alepha
      .inject(ChatMessageController)
      .listChatMessages.run(
        {
          params: { projectId: w.projectId, roomId: generalRoomId },
          query: {},
        },
        { user },
      );
    return page.items.toReversed();
  };

  return { ...w, generalRoomId, listTools, mention, messages };
};
