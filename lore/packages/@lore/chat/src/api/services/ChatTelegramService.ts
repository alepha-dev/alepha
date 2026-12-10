import { randomBytes, timingSafeEqual } from "node:crypto";

import {
  CredentialSealService,
  LorePermissions,
  ProjectSecurityService,
} from "@lore/core/api";
import { projects, users } from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from "alepha/server";

import { chatAgents } from "../entities/chatAgents.ts";
import type { ChatMessage } from "../entities/chatMessages.ts";
import {
  type ChatPendingCall,
  chatPendingCalls,
} from "../entities/chatPendingCalls.ts";
import type { ChatRoom } from "../entities/chatRooms.ts";
import {
  type ChatTelegramBot,
  chatTelegramBots,
} from "../entities/chatTelegramBots.ts";
import {
  type ChatTelegramLink,
  chatTelegramLinks,
} from "../entities/chatTelegramLinks.ts";
import { ChatGatewayRegistry, TelegramBotTransport } from "./ChatGateway.ts";
import { ChatPersonalRoomService } from "./ChatPersonalRoomService.ts";

export interface TelegramBotConfigResource {
  configured: boolean;
  enabled: boolean;
  botUsername?: string;
  defaultAgent?: string;
  webhookUrl?: string;
}

export interface MyTelegramLinkResource {
  projectId: number;
  projectTitle: string;
  projectSlug: string;
  botUsername?: string;
  defaultAgent?: string;
  canChat: boolean;
  linked: boolean;
  telegramUsername?: string;
  linkedAt?: string;
  linkCode?: string;
  linkCodeExpiresAt?: string;
  forwardPromptReplies: boolean;
}

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    chat?: { id: number | string; type?: string };
    from?: { id: number | string; username?: string; first_name?: string };
    text?: string;
  };
  callback_query?: {
    id: string;
    from?: { id: number | string; username?: string };
    message?: {
      message_id?: number;
      chat?: { id: number | string; type?: string };
    };
    data?: string;
  };
}

/**
 * Telegram chat gateway (#E202, #Q4902): one bot per project, linked to
 * project members via short-lived one-time codes from Lore's Account dialog.
 *
 * - Bot tokens and webhook `secret_token`s are sealed at rest via
 *   `CredentialSealService.TELEGRAM_BOT_PURPOSE` and never returned after save.
 * - Incoming webhook deliveries on `POST /api/webhooks/telegram/:projectId`
 *   verify `X-Telegram-Bot-Api-Secret-Token` in constant time before parsing.
 * - Linked members' messages run in their personal room with the default agent
 *   (or `/agent <handle>`), sharing #Q4893 sessions, #Q4895 permissions and
 *   #Q4896 confirmation cards (Approve / Deny inline keyboard buttons verified
 *   against `mentionerId`).
 * - Final turn replies and #Q4900 prompt-run personal room posts send back to
 *   Telegram chunked at 4096 characters.
 */
export class ChatTelegramService {
  /**
   * Short-lived link code TTL (15 minutes).
   */
  public static readonly LINK_CODE_TTL_MS = 15 * 60 * 1000;

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly bots = $repository(chatTelegramBots);
  protected readonly links = $repository(chatTelegramLinks);
  protected readonly agents = $repository(chatAgents);
  protected readonly pendingCalls = $repository(chatPendingCalls);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly auth = $inject(SecurityProvider);
  protected readonly personalRooms = $inject(ChatPersonalRoomService);
  protected readonly transport = $inject(TelegramBotTransport);
  protected readonly gateways = $inject(ChatGatewayRegistry);
  protected readonly dateTime = $inject(DateTimeProvider);

  constructor() {
    this.gateways.register({
      onPendingCard: (room, pending) => this.onPendingCard(room, pending),
      onTurnFinished: (room, answer) => this.onTurnFinished(room, answer),
      onPromptPosted: (room, message) => this.onPromptPosted(room, message),
    });
  }

  // -------------------------------------------------------------------------
  // Project bot configuration (`chat:manage`)
  // -------------------------------------------------------------------------

  public async getBotConfig(
    projectId: number,
  ): Promise<TelegramBotConfigResource> {
    const bot = await this.bots.findOne({
      where: { projectId: { eq: projectId } },
    });
    if (!bot) {
      return { configured: false, enabled: false };
    }
    return {
      configured: true,
      enabled: bot.enabled,
      ...(bot.botUsername ? { botUsername: bot.botUsername } : {}),
      ...(bot.defaultAgent ? { defaultAgent: bot.defaultAgent } : {}),
      ...(bot.webhookUrl ? { webhookUrl: bot.webhookUrl } : {}),
    };
  }

  public async configureBot(
    projectId: number,
    user: UserAccountToken,
    input: {
      botToken?: string;
      defaultAgent?: string | null;
      enabled?: boolean;
    },
  ): Promise<TelegramBotConfigResource> {
    const existing = await this.bots.findOne({
      where: { projectId: { eq: projectId } },
    });
    const rawToken = input.botToken?.trim();
    if (!existing && !rawToken) {
      throw new BadRequestError("A Telegram bot token is required");
    }

    let defaultAgent: string | null | undefined;
    if (input.defaultAgent !== undefined) {
      const cleaned = input.defaultAgent
        ? input.defaultAgent.trim().replace(/^@/, "").toLowerCase()
        : "";
      if (!cleaned || cleaned === "lore") {
        defaultAgent = null;
      } else {
        const agentRow = await this.agents.findOne({
          where: {
            projectId: { eq: projectId },
            handle: { eq: cleaned },
            deletedAt: { isNull: true },
          },
        });
        if (!agentRow) {
          throw new BadRequestError(
            `No live chat agent '@${cleaned}' in this project`,
          );
        }
        defaultAgent = agentRow.handle;
      }
    }

    const base = String(this.alepha.env.PUBLIC_URL ?? "").replace(/\/+$/, "");
    const webhookUrl = `${base || "https://lore.local"}/api/webhooks/telegram/${projectId}`;

    if (rawToken) {
      const secretToken = randomBytes(32).toString("hex");
      const registered = await this.transport.setWebhook(
        rawToken,
        webhookUrl,
        secretToken,
      );
      if (!registered.ok) {
        throw new BadRequestError(
          registered.error ?? "Could not register Telegram webhook",
        );
      }
      const botTokenSealed = await this.seal.seal(
        rawToken,
        CredentialSealService.TELEGRAM_BOT_PURPOSE,
      );
      const webhookSecretSealed = await this.seal.seal(
        secretToken,
        CredentialSealService.TELEGRAM_BOT_PURPOSE,
      );
      if (existing) {
        await this.bots.updateById(existing.id, {
          botTokenSealed,
          webhookSecretSealed,
          credentialKeyVersion: CredentialSealService.KEY_VERSION,
          webhookUrl,
          ...(registered.botUsername
            ? { botUsername: registered.botUsername }
            : {}),
          ...(defaultAgent === undefined
            ? {}
            : { defaultAgent: defaultAgent as never }),
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        });
      } else {
        await this.bots.create({
          projectId,
          botTokenSealed,
          webhookSecretSealed,
          credentialKeyVersion: CredentialSealService.KEY_VERSION,
          webhookUrl,
          ...(registered.botUsername
            ? { botUsername: registered.botUsername }
            : {}),
          ...(defaultAgent ? { defaultAgent } : {}),
          enabled: input.enabled ?? true,
          createdBy: user.id,
        });
      }
    } else if (existing) {
      const patch: Record<string, unknown> = {};
      if (defaultAgent !== undefined) patch.defaultAgent = defaultAgent;
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      if (Object.keys(patch).length > 0) {
        await this.bots.updateById(existing.id, patch as never);
      }
    }

    return this.getBotConfig(projectId);
  }

  public async removeBot(projectId: number): Promise<void> {
    const existing = await this.bots.findOne({
      where: { projectId: { eq: projectId } },
    });
    if (!existing) return;
    try {
      const token = await this.seal.open(
        existing.botTokenSealed,
        CredentialSealService.TELEGRAM_BOT_PURPOSE,
      );
      await this.transport.deleteWebhook(token);
    } catch (error) {
      this.log.warn("Could not delete Telegram webhook before removing bot", {
        projectId,
        error,
      });
    }
    await this.links.deleteMany({ projectId: { eq: projectId } });
    await this.bots.deleteById(existing.id);
  }

  // -------------------------------------------------------------------------
  // Member account linking (`AccountDialog` -> Telegram section)
  // -------------------------------------------------------------------------

  public async listMyLinks(
    user: UserAccountToken,
  ): Promise<MyTelegramLinkResource[]> {
    const bots = await this.bots.findMany({
      where: { enabled: { eq: true } },
    });
    if (bots.length === 0) return [];

    const canChat = this.auth.checkUserPermission(
      user,
      LorePermissions.AI_CHAT,
    ).isAuthorized;
    const nowIso = this.dateTime.nowISOString();

    const myLinks = await this.links.findMany({
      where: {
        userId: { eq: user.id },
        projectId: { inArray: bots.map((b) => b.projectId) },
      },
    });
    const linkByProject = new Map(myLinks.map((l) => [l.projectId, l]));

    const results: MyTelegramLinkResource[] = [];
    for (const bot of bots) {
      const caps = await this.security.capabilitiesOf(bot.projectId);
      if (!this.security.hasCapability(caps, "chat")) continue;
      if (!(await this.security.holds(bot.projectId, user.id, "chat:read"))) {
        continue;
      }
      const project = await this.projects.findOne({
        where: { id: { eq: bot.projectId } },
      });
      if (!project) continue;
      const link = linkByProject.get(bot.projectId);
      const validCode =
        link?.linkCode &&
        link.linkCodeExpiresAt &&
        link.linkCodeExpiresAt > nowIso
          ? link.linkCode
          : undefined;
      results.push({
        projectId: project.id,
        projectTitle: project.title,
        projectSlug: project.slug ?? String(project.id),
        ...(bot.botUsername ? { botUsername: bot.botUsername } : {}),
        ...(bot.defaultAgent ? { defaultAgent: bot.defaultAgent } : {}),
        canChat,
        linked: Boolean(link?.telegramChatId && link?.linkedAt),
        ...(link?.telegramUsername
          ? { telegramUsername: link.telegramUsername }
          : {}),
        ...(link?.linkedAt ? { linkedAt: link.linkedAt } : {}),
        ...(validCode ? { linkCode: validCode } : {}),
        ...(validCode && link?.linkCodeExpiresAt
          ? { linkCodeExpiresAt: link.linkCodeExpiresAt }
          : {}),
        forwardPromptReplies: link?.forwardPromptReplies ?? true,
      });
    }
    return results.toSorted((a, b) =>
      a.projectTitle.localeCompare(b.projectTitle),
    );
  }

  public async createLinkCode(
    projectId: number,
    user: UserAccountToken,
  ): Promise<{ code: string; expiresAt: string; botUsername?: string }> {
    const caps = await this.security.capabilitiesOf(projectId);
    if (!this.security.hasCapability(caps, "chat")) {
      throw new NotFoundError("Chat is turned off on this project");
    }
    if (!(await this.security.holds(projectId, user.id, "chat:read"))) {
      throw new ForbiddenError("You are not a member of this project");
    }
    if (
      !this.auth.checkUserPermission(user, LorePermissions.AI_CHAT).isAuthorized
    ) {
      throw new ForbiddenError(
        "Your role does not allow talking to project agents",
      );
    }
    const bot = await this.bots.findOne({
      where: { projectId: { eq: projectId }, enabled: { eq: true } },
    });
    if (!bot) {
      throw new NotFoundError("No Telegram bot is configured for this project");
    }

    const code = randomBytes(6).toString("hex").toUpperCase();
    const expiresAt = new Date(
      this.dateTime.nowMillis() + ChatTelegramService.LINK_CODE_TTL_MS,
    ).toISOString();

    const existing = await this.links.findOne({
      where: { projectId: { eq: projectId }, userId: { eq: user.id } },
    });
    if (existing) {
      await this.links.updateById(existing.id, {
        linkCode: code,
        linkCodeExpiresAt: expiresAt,
      });
    } else {
      await this.links.create({
        projectId,
        userId: user.id,
        linkCode: code,
        linkCodeExpiresAt: expiresAt,
        forwardPromptReplies: true,
      });
    }
    return {
      code,
      expiresAt,
      ...(bot.botUsername ? { botUsername: bot.botUsername } : {}),
    };
  }

  public async updateMyLink(
    projectId: number,
    user: UserAccountToken,
    patch: { forwardPromptReplies?: boolean },
  ): Promise<{ forwardPromptReplies: boolean }> {
    const existing = await this.links.findOne({
      where: { projectId: { eq: projectId }, userId: { eq: user.id } },
    });
    if (!existing) {
      throw new NotFoundError("No Telegram link for this project");
    }
    const updated = await this.links.updateById(
      existing.id,
      patch.forwardPromptReplies === undefined
        ? {}
        : { forwardPromptReplies: patch.forwardPromptReplies },
    );
    return { forwardPromptReplies: updated.forwardPromptReplies };
  }

  public async unlink(projectId: number, userId: string): Promise<void> {
    await this.links.deleteMany({
      projectId: { eq: projectId },
      userId: { eq: userId },
    });
  }

  // -------------------------------------------------------------------------
  // Incoming webhook verification & update dispatch
  // -------------------------------------------------------------------------

  /**
   * Verifies `X-Telegram-Bot-Api-Secret-Token` in constant time BEFORE any
   * update body is parsed. Throws `UnauthorizedError` on missing/invalid
   * secret or missing/disabled bot.
   */
  public async verifyWebhookSecret(
    projectId: number,
    providedHeader: string | undefined,
  ): Promise<{ bot: ChatTelegramBot; token: string }> {
    const bot = await this.bots.findOne({
      where: { projectId: { eq: projectId }, enabled: { eq: true } },
    });
    if (!bot || !providedHeader) {
      throw new UnauthorizedError("Invalid Telegram webhook secret");
    }
    const expected = await this.seal.open(
      bot.webhookSecretSealed,
      CredentialSealService.TELEGRAM_BOT_PURPOSE,
    );
    const a = Buffer.from(providedHeader, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedError("Invalid Telegram webhook secret");
    }
    const token = await this.seal.open(
      bot.botTokenSealed,
      CredentialSealService.TELEGRAM_BOT_PURPOSE,
    );
    return { bot, token };
  }

  public async handleUpdate(
    bot: ChatTelegramBot,
    token: string,
    update: TelegramUpdate,
  ): Promise<void> {
    const caps = await this.security.capabilitiesOf(bot.projectId);
    if (!this.security.hasCapability(caps, "chat")) {
      return;
    }

    if (update.callback_query) {
      await this.handleCallbackQuery(bot, token, update.callback_query);
      return;
    }

    const msg = update.message;
    const chatId =
      msg?.chat?.id !== undefined ? String(msg.chat.id) : undefined;
    const telegramUserId =
      msg?.from?.id !== undefined ? String(msg.from.id) : undefined;
    const text = msg?.text?.trim();
    if (!chatId || !telegramUserId || !text) return;
    // Only private 1:1 DMs may link to or talk in a member's personal room (#Q4902).
    if (msg?.chat?.type !== "private") {
      return;
    }

    // `/start <code>` linking flow.
    const startMatch = /^\/start(?:\s+(\S+))?$/i.exec(text);
    if (startMatch) {
      await this.handleStartCommand(
        bot,
        token,
        chatId,
        telegramUserId,
        msg?.from?.username,
        startMatch[1]?.trim(),
      );
      return;
    }

    const link = await this.findLinkedChat(
      bot.projectId,
      chatId,
      telegramUserId,
    );
    if (!link) {
      await this.transport.sendMessage(
        token,
        chatId,
        "Your Telegram account is not linked to this Lore project. Open your Account dialog in Lore > Telegram, generate a link code, and send `/start <code>` here.",
      );
      return;
    }

    const userToken = await this.verifiedMemberToken(
      bot.projectId,
      link.userId,
    );
    if (!userToken) {
      await this.transport.sendMessage(
        token,
        chatId,
        "You no longer have chat access to this Lore project. Rejoin the project with an account allowed to talk to agents, then link again from your Account dialog > Telegram.",
      );
      return;
    }

    // `/agent <handle>` switch.
    const agentMatch = /^\/agent(?:\s+(@?[a-z0-9-]+))?$/i.exec(text);
    if (agentMatch) {
      await this.handleAgentCommand(
        bot,
        token,
        chatId,
        link,
        agentMatch[1]?.trim(),
      );
      return;
    }

    await this.handleMemberMessage(bot, token, chatId, link, userToken, text);
  }

  // -------------------------------------------------------------------------
  // Outbound gateway listeners (cards, finished turns, prompt-run posts)
  // -------------------------------------------------------------------------

  public async onPendingCard(
    room: ChatRoom,
    pending: ChatPendingCall,
  ): Promise<void> {
    if (!room.personalOf) return;
    const link = await this.links.findOne({
      where: {
        projectId: { eq: room.projectId },
        userId: { eq: room.personalOf },
        activeAnswerId: { eq: pending.messageId },
      },
    });
    if (!link?.telegramChatId) return;
    const creds = await this.openBot(room.projectId);
    if (!creds) return;

    const summary = this.formatCardText(pending);
    await this.transport.sendMessage(
      creds.token,
      link.telegramChatId,
      summary,
      [
        [
          {
            label: "Approve",
            callbackData: `card:approve:${pending.messageId}`,
          },
          {
            label: "Deny",
            callbackData: `card:deny:${pending.messageId}`,
          },
        ],
      ],
    );
  }

  public async onTurnFinished(
    room: ChatRoom,
    answer: ChatMessage,
  ): Promise<void> {
    if (!room.personalOf) return;
    const link = await this.links.findOne({
      where: {
        projectId: { eq: room.projectId },
        userId: { eq: room.personalOf },
        activeAnswerId: { eq: answer.id },
      },
    });
    if (!link?.telegramChatId) return;

    await this.links.updateById(link.id, { activeAnswerId: null as never });

    const creds = await this.openBot(room.projectId);
    if (!creds) return;

    const text = answer.body.trim() || "_The agent returned an empty reply._";
    await this.transport.sendMessage(creds.token, link.telegramChatId, text);
  }

  public async onPromptPosted(
    room: ChatRoom,
    message: ChatMessage,
  ): Promise<void> {
    if (!room.personalOf) return;
    const link = await this.links.findOne({
      where: {
        projectId: { eq: room.projectId },
        userId: { eq: room.personalOf },
      },
    });
    if (!link?.telegramChatId || !link.linkedAt || !link.forwardPromptReplies) {
      return;
    }
    // Verify member still has chat access before forwarding.
    const userToken = await this.verifiedMemberToken(
      room.projectId,
      link.userId,
    );
    if (!userToken) return;

    const creds = await this.openBot(room.projectId);
    if (!creds) return;

    const body = message.body.trim();
    if (!body) return;
    await this.transport.sendMessage(creds.token, link.telegramChatId, body);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  protected async handleStartCommand(
    bot: ChatTelegramBot,
    token: string,
    chatId: string,
    telegramUserId: string | undefined,
    telegramUsername: string | undefined,
    rawCode: string | undefined,
  ): Promise<void> {
    const code = rawCode?.toUpperCase();
    if (!code) {
      await this.transport.sendMessage(
        token,
        chatId,
        "To link your Lore account, open your Account dialog in Lore > Telegram, generate a link code, and send `/start <code>` here.",
      );
      return;
    }
    const nowIso = this.dateTime.nowISOString();
    const link = await this.links.findOne({
      where: { projectId: { eq: bot.projectId }, linkCode: { eq: code } },
    });
    if (!link || !link.linkCodeExpiresAt || link.linkCodeExpiresAt <= nowIso) {
      await this.transport.sendMessage(
        token,
        chatId,
        "That link code is invalid or expired. Generate a fresh code from your Account dialog in Lore > Telegram and send `/start <code>`.",
      );
      return;
    }

    const userToken = await this.verifiedMemberToken(
      bot.projectId,
      link.userId,
    );
    if (!userToken) {
      await this.links.updateById(link.id, {
        linkCode: null as never,
        linkCodeExpiresAt: null as never,
      });
      await this.transport.sendMessage(
        token,
        chatId,
        "Your Lore account does not have chat access to this project. Ask an admin for access, then generate a new code in your Account dialog > Telegram.",
      );
      return;
    }

    // Detach any other member in this project previously pointing at the same Telegram chat.
    const previous = await this.links.findMany({
      where: {
        projectId: { eq: bot.projectId },
        telegramChatId: { eq: chatId },
      },
    });
    for (const row of previous) {
      if (row.id !== link.id) {
        await this.links.updateById(row.id, {
          telegramChatId: null as never,
          telegramUserId: null as never,
          telegramUsername: null as never,
          linkedAt: null as never,
          activeAnswerId: null as never,
        });
      }
    }

    await this.links.updateById(link.id, {
      telegramChatId: chatId,
      ...(telegramUserId ? { telegramUserId } : {}),
      ...(telegramUsername ? { telegramUsername } : {}),
      linkedAt: nowIso,
      linkCode: null as never,
      linkCodeExpiresAt: null as never,
    });

    const handle = link.activeAgent ?? bot.defaultAgent ?? "lore";
    await this.transport.sendMessage(
      token,
      chatId,
      `Linked to Lore! Send any message here to talk to @${handle}, or use \`/agent <handle>\` to switch agents.`,
    );
  }

  protected async handleAgentCommand(
    bot: ChatTelegramBot,
    token: string,
    chatId: string,
    link: ChatTelegramLink,
    rawHandle: string | undefined,
  ): Promise<void> {
    const cleaned = rawHandle?.replace(/^@/, "").toLowerCase();
    if (!cleaned || cleaned === "lore") {
      await this.links.updateById(link.id, { activeAgent: null as never });
      await this.transport.sendMessage(token, chatId, "Switched to @lore.");
      return;
    }
    const agent = await this.agents.findOne({
      where: {
        projectId: { eq: bot.projectId },
        handle: { eq: cleaned },
        deletedAt: { isNull: true },
      },
    });
    if (!agent) {
      await this.transport.sendMessage(
        token,
        chatId,
        `No chat agent '@${cleaned}' exists in this project.`,
      );
      return;
    }
    await this.links.updateById(link.id, { activeAgent: agent.handle });
    await this.transport.sendMessage(
      token,
      chatId,
      `Switched to @${agent.handle} (${agent.name}).`,
    );
  }

  protected async handleMemberMessage(
    bot: ChatTelegramBot,
    token: string,
    chatId: string,
    link: ChatTelegramLink,
    userToken: UserAccountToken,
    text: string,
  ): Promise<void> {
    const handle = link.activeAgent ?? bot.defaultAgent ?? "lore";
    const agentRow =
      handle === "lore"
        ? undefined
        : await this.agents.findOne({
            where: {
              projectId: { eq: bot.projectId },
              handle: { eq: handle },
              deletedAt: { isNull: true },
            },
          });

    const room = await this.personalRooms.defaultRoom(
      bot.projectId,
      userToken.id,
      agentRow?.id,
    );
    try {
      await this.personalRooms.send(bot.projectId, userToken, {
        roomId: room.id,
        ...(agentRow ? { agentId: agentRow.id } : {}),
        body: text,
        beforeStart: async (answerId) => {
          await this.links.updateById(link.id, {
            activeAnswerId: answerId,
          });
        },
      });
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Could not start chat turn";
      await this.transport.sendMessage(token, chatId, `Error: ${reason}`);
    }
  }

  protected async handleCallbackQuery(
    bot: ChatTelegramBot,
    token: string,
    query: NonNullable<TelegramUpdate["callback_query"]>,
  ): Promise<void> {
    const data = query.data ?? "";
    const match = /^card:(approve|deny):([0-9a-f-]{36})$/i.exec(data);
    if (!match) {
      await this.transport.answerCallbackQuery(token, query.id);
      return;
    }
    const decision = match[1] as "approve" | "deny";
    const messageId = match[2]!;
    const chatId =
      query.message?.chat?.id !== undefined
        ? String(query.message.chat.id)
        : undefined;
    const telegramUserId =
      query.from?.id !== undefined ? String(query.from.id) : undefined;
    if (!chatId || !telegramUserId || query.message?.chat?.type !== "private") {
      await this.transport.answerCallbackQuery(
        token,
        query.id,
        "Decisions are only accepted in private chats",
      );
      return;
    }

    const link = await this.findLinkedChat(
      bot.projectId,
      chatId,
      telegramUserId,
    );
    if (!link) {
      await this.transport.answerCallbackQuery(
        token,
        query.id,
        "Account not linked",
      );
      return;
    }
    const userToken = await this.verifiedMemberToken(
      bot.projectId,
      link.userId,
    );
    if (!userToken) {
      await this.transport.answerCallbackQuery(
        token,
        query.id,
        "Chat access denied",
      );
      return;
    }

    const pending = await this.pendingCalls.findOne({
      where: {
        projectId: { eq: bot.projectId },
        messageId: { eq: messageId },
        status: { eq: "pending" },
      },
    });
    if (!pending) {
      await this.transport.answerCallbackQuery(
        token,
        query.id,
        "Already decided",
      );
      return;
    }
    // Strict mentionerId match: only the member who triggered the turn may decide.
    if (pending.userId !== link.userId) {
      await this.transport.answerCallbackQuery(
        token,
        query.id,
        "Only the member who started this turn may decide",
      );
      return;
    }

    try {
      await this.personalRooms.decide(
        bot.projectId,
        pending.roomId,
        messageId,
        userToken,
        decision,
      );
      await this.transport.answerCallbackQuery(
        token,
        query.id,
        decision === "approve" ? "Approved" : "Denied",
      );
      if (query.message?.message_id !== undefined) {
        await this.transport.clearButtons(
          token,
          chatId,
          String(query.message.message_id),
        );
      }
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Could not record decision";
      await this.transport.answerCallbackQuery(token, query.id, reason);
    }
  }

  protected async findLinkedChat(
    projectId: number,
    chatId: string,
    telegramUserId: string,
  ): Promise<ChatTelegramLink | undefined> {
    const row = await this.links.findOne({
      where: {
        projectId: { eq: projectId },
        telegramChatId: { eq: chatId },
      },
    });
    if (!row?.linkedAt) return undefined;
    if (row.telegramUserId !== telegramUserId) return undefined;
    return row;
  }

  protected async verifiedMemberToken(
    projectId: number,
    userId: string,
  ): Promise<UserAccountToken | undefined> {
    const isMember = await this.security.holds(projectId, userId, "chat:read");
    if (!isMember) return undefined;
    const account = await this.users.findById(userId);
    if (!account || account.enabled === false) return undefined;
    const token: UserAccountToken = {
      id: account.id,
      email: account.email ?? undefined,
      username: account.username ?? undefined,
      name:
        [account.firstName, account.lastName].filter(Boolean).join(" ") ||
        account.username ||
        undefined,
      roles: account.roles ?? [],
    };
    const allowed = this.auth.checkUserPermission(
      token,
      LorePermissions.AI_CHAT,
    ).isAuthorized;
    return allowed ? token : undefined;
  }

  protected async openBot(
    projectId: number,
  ): Promise<{ bot: ChatTelegramBot; token: string } | undefined> {
    const bot = await this.bots.findOne({
      where: { projectId: { eq: projectId }, enabled: { eq: true } },
    });
    if (!bot) return undefined;
    const token = await this.seal.open(
      bot.botTokenSealed,
      CredentialSealService.TELEGRAM_BOT_PURPOSE,
    );
    return { bot, token };
  }

  protected formatCardText(pending: ChatPendingCall): string {
    const argsText = JSON.stringify(pending.arguments ?? {});
    const preview =
      argsText.length > 400 ? `${argsText.slice(0, 397)}...` : argsText;
    return `Confirmation required for ${pending.tool}\n\n${preview}`;
  }
}
