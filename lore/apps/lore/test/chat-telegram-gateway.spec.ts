import {
  ChatAgentRunner,
  ChatAgentService,
  type ChatGatewayInlineButton,
  ChatHostSessions,
  ChatPersonalRoomService,
  ChatTelegramController,
  TelegramBotTransport,
  chatTelegramBots,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostCommandService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { PromptRunService } from "@lore/prompts/api";
import { RepositoryProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

interface SentTelegramMessage {
  token: string;
  chatId: string;
  text: string;
  buttons?: ChatGatewayInlineButton[][];
}

class FakeTelegramTransport extends TelegramBotTransport {
  public webhooks: Array<{ token: string; url: string; secretToken: string }> =
    [];
  public deletedTokens: string[] = [];
  public sent: SentTelegramMessage[] = [];
  public callbackAnswers: Array<{ id: string; text?: string }> = [];
  public clearedButtons: Array<{ chatId: string; messageId: string }> = [];

  public override async setWebhook(
    token: string,
    url: string,
    secretToken: string,
  ): Promise<{ ok: boolean; botUsername?: string; error?: string }> {
    this.webhooks.push({ token, url, secretToken });
    return { ok: true, botUsername: "acme_lore_bot" };
  }

  public override async deleteWebhook(token: string): Promise<void> {
    this.deletedTokens.push(token);
  }

  public override async sendMessage(
    token: string,
    chatId: string,
    text: string,
    buttons?: ChatGatewayInlineButton[][],
  ): Promise<{ messageId?: string }> {
    const chunks = TelegramBotTransport.chunkText(
      text,
      TelegramBotTransport.MAX_MESSAGE_LENGTH,
    );
    for (let i = 0; i < chunks.length; i++) {
      this.sent.push({
        token,
        chatId,
        text: chunks[i]!,
        ...(i === chunks.length - 1 && buttons ? { buttons } : {}),
      });
    }
    return { messageId: String(this.sent.length) };
  }

  public override async answerCallbackQuery(
    _token: string,
    callbackQueryId: string,
    text?: string,
  ): Promise<void> {
    this.callbackAnswers.push({ id: callbackQueryId, text });
  }

  public override async clearButtons(
    _token: string,
    chatId: string,
    messageId: string,
  ): Promise<void> {
    this.clearedButtons.push({ chatId, messageId });
  }
}

/**
 * Telegram chat gateway (#E202, #Q4902):
 * - Sealed bot token & webhook secret, constant-time header check on
 *   `POST /api/webhooks/telegram/:projectId`.
 * - Short-lived one-time code linking/unlinking from Account dialog, refusing
 *   unlinked or unauthorized senders.
 * - Linked messages run in personal room with default agent or `/agent`,
 *   held write cards send Approve/Deny inline buttons (verified against
 *   `mentionerId`), final replies post back chunked <= 4096 chars.
 * - Prompt-run personal room posts (#Q4900) forward when enabled.
 */
describe("Telegram chat gateway (#Q4902)", () => {
  let w: AutomationWorld;
  let fakeTransport: FakeTelegramTransport;

  beforeEach(async () => {
    fakeTransport = new FakeTelegramTransport();
    w = await automationWorld({
      APP_SECRET: "test-secret-for-telegram-gateway-0123456789",
      PUBLIC_URL: "https://lore.example.app",
    });
    // Swap transport implementation on the booted container.
    Object.setPrototypeOf(
      w.alepha.inject(TelegramBotTransport),
      FakeTelegramTransport.prototype,
    );
    const transport = w.alepha.inject(
      TelegramBotTransport,
    ) as unknown as FakeTelegramTransport;
    transport.webhooks = fakeTransport.webhooks;
    transport.deletedTokens = fakeTransport.deletedTokens;
    transport.sent = fakeTransport.sent;
    transport.callbackAnswers = fakeTransport.callbackAnswers;
    transport.clearedButtons = fakeTransport.clearedButtons;
    fakeTransport = transport;

    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    await w.repos.hosts.updateById(w.hostId, {
      jobsMaxChatJobs: 4,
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
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        name: "team-claude",
        kind: "api_key",
        secret: "sk-ant-test-key-0123456789",
      },
      w.owner,
    );
  });

  afterEach(async () => {
    await w.stop();
  });

  const postWebhook = (
    projectId: number,
    secret: string | undefined,
    body: unknown,
  ) =>
    fetch(`${w.baseUrl}/api/webhooks/telegram/${projectId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(secret ? { "X-Telegram-Bot-Api-Secret-Token": secret } : {}),
      },
      body: JSON.stringify(body),
    });

  const configureBot = async (defaultAgent?: string) => {
    const controller = w.alepha.inject(ChatTelegramController);
    const saved = await controller.saveChatTelegramBot.run(
      {
        params: { projectId: w.projectId },
        body: {
          botToken: "123456789:TEST_TELEGRAM_BOT_TOKEN",
          ...(defaultAgent ? { defaultAgent } : {}),
        },
      },
      { user: w.owner },
    );
    const secretToken = fakeTransport.webhooks.at(-1)!.secretToken;
    return { saved, secretToken };
  };

  it("seals bot token and webhook secret, never returns them, and verifies X-Telegram-Bot-Api-Secret-Token in constant time", async ({
    expect,
  }) => {
    const { saved, secretToken } = await configureBot();
    expect(saved).toMatchObject({
      configured: true,
      enabled: true,
      botUsername: "acme_lore_bot",
      webhookUrl: `https://lore.example.app/api/webhooks/telegram/${w.projectId}`,
    });
    expect(JSON.stringify(saved)).not.toContain("TEST_TELEGRAM_BOT_TOKEN");
    expect(JSON.stringify(saved)).not.toContain(secretToken);

    const botRow = await w.alepha
      .inject(RepositoryProvider)
      .getRepository(chatTelegramBots)
      .findOne({
        where: { projectId: { eq: w.projectId } },
      });
    expect(botRow?.botTokenSealed).not.toContain("TEST_TELEGRAM_BOT_TOKEN");
    expect(botRow?.webhookSecretSealed).not.toContain(secretToken);

    // Missing secret -> 401.
    const missing = await postWebhook(w.projectId, undefined, {
      message: { chat: { id: 42 }, text: "hi" },
    });
    expect(missing.status).toBe(401);

    // Wrong secret -> 401.
    const wrong = await postWebhook(w.projectId, "wrong-secret", {
      message: { chat: { id: 42 }, text: "hi" },
    });
    expect(wrong.status).toBe(401);

    // Exact secret -> 200 and unlinked sender receives instructions.
    const ok = await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: 42, type: "private" },
        from: { id: 42 },
        text: "hi",
      },
    });
    expect(ok.status).toBe(200);
    expect(fakeTransport.sent.at(-1)?.text).toContain("Account dialog");

    // Group chat messages are silently ignored (#Q4902).
    const beforeGroup = fakeTransport.sent.length;
    const groupRes = await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: -100123, type: "group" },
        from: { id: 42 },
        text: "/start SOMECODE",
      },
    });
    expect(groupRes.status).toBe(200);
    expect(fakeTransport.sent.length).toBe(beforeGroup);
  });

  it("links a member with /start <code>, runs turns in their personal room with /agent, delivers chunked replies and Approve/Deny cards", async ({
    expect,
  }) => {
    const agents = w.alepha.inject(ChatAgentService);
    const ops = await agents.create(w.projectId, w.owner, {
      handle: "ops",
      name: "Ops Bot",
      prePrompt: "Assist with ops.",
    });

    const { secretToken } = await configureBot();
    const controller = w.alepha.inject(ChatTelegramController);

    // 1. Account dialog lists the bot & generates a one-time code.
    const beforeLinks = await controller.listMyTelegramLinks.run(
      {},
      { user: w.owner },
    );
    expect(beforeLinks.items).toHaveLength(1);
    expect(beforeLinks.items[0]).toMatchObject({
      projectId: w.projectId,
      linked: false,
      canChat: true,
      botUsername: "acme_lore_bot",
    });

    const generated = await controller.createMyTelegramLinkCode.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(generated.code).toMatch(/^[A-F0-9]{12}$/);

    // Invalid code rejected.
    await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: 7001, type: "private" },
        from: { id: 9001 },
        text: "/start BADCODE",
      },
    });
    expect(fakeTransport.sent.at(-1)?.text).toContain("invalid or expired");

    // Valid `/start <code>` links the account.
    await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: 7001, type: "private" },
        from: { id: 9001, username: "alice_tg" },
        text: `/start ${generated.code}`,
      },
    });
    expect(fakeTransport.sent.at(-1)?.text).toContain("Linked to Lore");

    const afterLinks = await controller.listMyTelegramLinks.run(
      {},
      { user: w.owner },
    );
    expect(afterLinks.items[0]).toMatchObject({
      linked: true,
      telegramUsername: "alice_tg",
    });
    expect(afterLinks.items[0]?.linkCode).toBeUndefined();

    // Another Telegram user id on the same chatId is refused.
    await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: 7001, type: "private" },
        from: { id: 999999 },
        text: "spoofed sender",
      },
    });
    expect(fakeTransport.sent.at(-1)?.text).toContain("not linked");

    // 2. Switch agent via `/agent ops`.
    await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: 7001, type: "private" },
        from: { id: 9001 },
        text: "/agent ops",
      },
    });
    expect(fakeTransport.sent.at(-1)?.text).toContain("@ops");

    // 3. Send a message -> starts host turn in member's personal room with @ops.
    fakeTransport.sent.length = 0;
    await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: 7001, type: "private" },
        from: { id: 9001 },
        text: "Please delete quest 1",
      },
    });
    await w.alepha.inject(ChatAgentRunner).settled();

    const personalRoom = await w.alepha
      .inject(ChatPersonalRoomService)
      .defaultRoom(w.projectId, w.owner.id, ops.id);
    const [chatJob] = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
    });
    expect(chatJob).toBeDefined();
    expect(chatJob!.input.lane).toBe("chat");

    await w.alepha.inject(HostJobService).pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(chatJob!.id);
    await w.alepha.inject(HostCommandService).ack(w.hostId, {
      id: dispatched.commandId!,
      status: "running",
    });
    const chatKey = await w.keyOf(chatJob!.id);

    // 4. Held write card sends Telegram message with Approve/Deny inline buttons!
    await w.mcp(chatKey, "prompt_create", {
      project: w.projectId,
      name: "tg-skill",
      text: "Check status.",
    });
    const cardMsg = fakeTransport.sent.find((m) => m.buttons?.length);
    expect(cardMsg).toBeDefined();
    expect(cardMsg!.chatId).toBe("7001");
    expect(cardMsg!.buttons![0]!.map((b) => b.label)).toEqual([
      "Approve",
      "Deny",
    ]);
    const approveData = cardMsg!.buttons![0]![0]!.callbackData;

    // Another linked member CANNOT approve this card (`mentionerId` check).
    const bobUser = await w.entities.users.create({
      roles: ["user"],
      email: "bob-tg@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, bobUser.id, {
      rank: "member",
    });
    const bobToken: UserAccountToken = {
      id: bobUser.id,
      roles: ["user"],
      email: bobUser.email,
    };
    const bobCode = await controller.createMyTelegramLinkCode.run(
      { params: { projectId: w.projectId } },
      { user: bobToken },
    );
    await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: 7002, type: "private" },
        from: { id: 9002 },
        text: `/start ${bobCode.code}`,
      },
    });
    await postWebhook(w.projectId, secretToken, {
      callback_query: {
        id: "cb-bob",
        from: { id: 9002 },
        message: { message_id: 99, chat: { id: 7002, type: "private" } },
        data: approveData,
      },
    });
    expect(
      fakeTransport.callbackAnswers.find((a) => a.id === "cb-bob")?.text,
    ).toContain("Only the member");

    // Callback query in a group chat or with mismatched `from.id` is rejected.
    await postWebhook(w.projectId, secretToken, {
      callback_query: {
        id: "cb-group",
        from: { id: 9001 },
        message: { message_id: 99, chat: { id: 7001, type: "group" } },
        data: approveData,
      },
    });
    expect(
      fakeTransport.callbackAnswers.find((a) => a.id === "cb-group")?.text,
    ).toContain("private");
    await postWebhook(w.projectId, secretToken, {
      callback_query: {
        id: "cb-spoof",
        from: { id: 999999 },
        message: { message_id: 99, chat: { id: 7001, type: "private" } },
        data: approveData,
      },
    });
    expect(
      fakeTransport.callbackAnswers.find((a) => a.id === "cb-spoof")?.text,
    ).toContain("not linked");

    // Turn 1 finishes paused on its card; mentioner approves via callback_query.
    const host = await w.repos.hosts.getById(w.hostId);
    const turn1Line = `${JSON.stringify({ type: "result", subtype: "success", result: "Waiting for approval." })}\n`;
    await w.alepha.inject(HostJobService).appendLog(host, {
      type: "log",
      id: dispatched.commandId!,
      stream: "stdout",
      data: turn1Line,
      offset: 0,
    });
    await w.alepha.inject(ChatHostSessions).settled();

    await postWebhook(w.projectId, secretToken, {
      callback_query: {
        id: "cb-owner",
        from: { id: 9001 },
        message: { message_id: 100, chat: { id: 7001, type: "private" } },
        data: approveData,
      },
    });
    expect(
      fakeTransport.callbackAnswers.find((a) => a.id === "cb-owner")?.text,
    ).toBe("Approved");
    expect(fakeTransport.clearedButtons).toContainEqual({
      chatId: "7001",
      messageId: "100",
    });

    // 5. Final long reply (> 4096 chars) is chunked into <= 4096-char Telegram messages!
    fakeTransport.sent.length = 0;
    const longReply = `${"A".repeat(3000)}\n\n${"B".repeat(2500)}`;
    await w.alepha.inject(HostJobService).appendLog(host, {
      type: "log",
      id: dispatched.commandId!,
      stream: "stdout",
      data: `${JSON.stringify({ type: "result", subtype: "success", result: longReply })}\n`,
      offset: Buffer.byteLength(turn1Line, "utf8"),
    });
    await w.alepha.inject(ChatHostSessions).settled();

    const replyMsgs = fakeTransport.sent.filter((m) => m.chatId === "7001");
    expect(replyMsgs.length).toBeGreaterThanOrEqual(2);
    for (const chunk of replyMsgs) {
      expect(chunk.text.length).toBeLessThanOrEqual(4096);
    }
    expect(replyMsgs.map((m) => m.text).join("\n\n")).toContain("AAAA");
    expect(replyMsgs.map((m) => m.text).join("\n\n")).toContain("BBBB");
    expect(personalRoom.id).toBeTruthy();
  });

  it("forwards #Q4900 prompt-run personal room posts to Telegram when enabled, and skips when disabled", async ({
    expect,
  }) => {
    const { secretToken } = await configureBot();
    const controller = w.alepha.inject(ChatTelegramController);
    const code = await controller.createMyTelegramLinkCode.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    await postWebhook(w.projectId, secretToken, {
      message: {
        chat: { id: 8001, type: "private" },
        from: { id: 8001 },
        text: `/start ${code.code}`,
      },
    });
    fakeTransport.sent.length = 0;

    // Run daily-brief into personal room -> forwarded to Telegram.
    const runs = w.alepha.inject(PromptRunService);
    const run1 = await runs.run(w.projectId, w.owner, "daily-brief", {
      args: { room: "personal" },
    });
    const row1 = await w.repos.jobs.getById(run1.jobId!);
    const commands = w.alepha.inject(HostCommandService);
    await commands.ack(row1.hostId, { id: row1.commandId!, status: "running" });
    await commands.ack(row1.hostId, {
      id: row1.commandId!,
      status: "done",
      exitCode: 0,
      result: "Morning brief: 3 quests closed.",
    });
    expect(
      fakeTransport.sent.some(
        (m) => m.chatId === "8001" && m.text.includes("Morning brief"),
      ),
    ).toBe(true);

    // Disable forwarding -> second brief posts in personal room without forwarding to Telegram.
    await controller.updateMyTelegramLink.run(
      {
        params: { projectId: w.projectId },
        body: { forwardPromptReplies: false },
      },
      { user: w.owner },
    );
    fakeTransport.sent.length = 0;
    const run2 = await runs.run(w.projectId, w.owner, "daily-brief", {
      args: { room: "personal" },
    });
    const row2 = await w.repos.jobs.getById(run2.jobId!);
    await commands.ack(row2.hostId, { id: row2.commandId!, status: "running" });
    await commands.ack(row2.hostId, {
      id: row2.commandId!,
      status: "done",
      exitCode: 0,
      result: "Quiet morning.",
    });
    expect(fakeTransport.sent.filter((m) => m.chatId === "8001")).toHaveLength(
      0,
    );
  });
});
