import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action, BadRequestError, okSchema, readRawBody } from "alepha/server";

import {
  ChatTelegramService,
  type TelegramUpdate,
} from "../services/ChatTelegramService.ts";

/**
 * Telegram chat gateway endpoints (#E202, #Q4902):
 *
 * - Project settings (`chat:manage`): configure/remove the project's sealed
 *   Telegram bot token and default agent.
 * - Member Account dialog (`$secure()`): list linkable projects, generate a
 *   short-lived one-time link code, toggle prompt-reply forwarding, or unlink.
 * - Public webhook (`POST /api/webhooks/telegram/:projectId`): verifies
 *   `X-Telegram-Bot-Api-Secret-Token` in constant time before parsing updates.
 */
export class ChatTelegramController {
  protected readonly telegram = $inject(ChatTelegramService);

  protected readonly botConfigResponseSchema = z.object({
    configured: z.boolean(),
    enabled: z.boolean(),
    botUsername: z.text({ maxLength: 64 }).optional(),
    defaultAgent: z.text({ maxLength: 40 }).optional(),
    webhookUrl: z.text({ maxLength: 500 }).optional(),
  });

  protected readonly myLinkSchema = z.object({
    projectId: z.integer(),
    projectTitle: z.text({ maxLength: 200 }),
    projectSlug: z.text({ maxLength: 100 }),
    botUsername: z.text({ maxLength: 64 }).optional(),
    defaultAgent: z.text({ maxLength: 40 }).optional(),
    canChat: z.boolean(),
    linked: z.boolean(),
    telegramUsername: z.text({ maxLength: 64 }).optional(),
    linkedAt: z.string().optional(),
    linkCode: z.text({ maxLength: 32 }).optional(),
    linkCodeExpiresAt: z.string().optional(),
    forwardPromptReplies: z.boolean(),
  });

  getChatTelegramBot = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "chat",
        requires: "chat:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/chat/telegram",
    group: "chat",
    description:
      "Read the project's Telegram bot settings (never returns the bot token or webhook secret).",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: this.botConfigResponseSchema,
    },
    handler: ({ params }) => this.telegram.getBotConfig(params.projectId),
  });

  saveChatTelegramBot = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "chat",
        requires: "chat:manage",
      }),
    ],
    method: "PUT",
    path: "/projects/:projectId/chat/telegram",
    group: "chat",
    description:
      "Configure or update the project's Telegram bot token, default agent and switch.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        botToken: z.string().min(1).max(256).optional(),
        defaultAgent: z.string().max(40).nullable().optional(),
        enabled: z.boolean().optional(),
      }),
      response: this.botConfigResponseSchema,
    },
    handler: ({ params, body, user }) =>
      this.telegram.configureBot(params.projectId, user, body),
  });

  deleteChatTelegramBot = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "chat",
        requires: "chat:manage",
      }),
    ],
    method: "DELETE",
    path: "/projects/:projectId/chat/telegram",
    group: "chat",
    description:
      "Remove the project's Telegram bot and clear all member links for this project.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params }) => {
      await this.telegram.removeBot(params.projectId);
      return { ok: true };
    },
  });

  listMyTelegramLinks = $action({
    use: [$secure()],
    method: "GET",
    path: "/me/chat/telegram",
    group: "chat",
    description:
      "List projects with a Telegram bot configured and the caller's link status.",
    schema: {
      response: z.object({ items: z.array(this.myLinkSchema) }),
    },
    handler: async ({ user }) => ({
      items: await this.telegram.listMyLinks(user),
    }),
  });

  createMyTelegramLinkCode = $action({
    use: [$secure()],
    method: "POST",
    path: "/me/chat/telegram/:projectId/code",
    group: "chat",
    description:
      "Generate a short-lived one-time `/start <code>` linking code for a project's Telegram bot.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        code: z.text({ maxLength: 32 }),
        expiresAt: z.string(),
        botUsername: z.text({ maxLength: 64 }).optional(),
      }),
    },
    handler: ({ params, user }) =>
      this.telegram.createLinkCode(params.projectId, user),
  });

  updateMyTelegramLink = $action({
    use: [$secure()],
    method: "PATCH",
    path: "/me/chat/telegram/:projectId",
    group: "chat",
    description:
      "Update the caller's Telegram link preferences (such as forwarding prompt replies).",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({ forwardPromptReplies: z.boolean() }),
      response: z.object({ forwardPromptReplies: z.boolean() }),
    },
    handler: ({ params, body, user }) =>
      this.telegram.updateMyLink(params.projectId, user, body),
  });

  deleteMyTelegramLink = $action({
    use: [$secure()],
    method: "DELETE",
    path: "/me/chat/telegram/:projectId",
    group: "chat",
    description: "Unlink the caller's Telegram chat from a project.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.telegram.unlink(params.projectId, user.id);
      return { ok: true };
    },
  });

  /**
   * Public Telegram webhook receiver (`POST /api/webhooks/telegram/:projectId`).
   *
   * No body schema on purpose: `X-Telegram-Bot-Api-Secret-Token` is verified
   * in constant time BEFORE reading or parsing any update payload.
   */
  receiveTelegramWebhook = $action({
    method: "POST",
    path: "/webhooks/telegram/:projectId",
    group: "chat",
    description:
      "Receive Telegram Bot API updates, verified with X-Telegram-Bot-Api-Secret-Token.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      headers: z.object({
        "x-telegram-bot-api-secret-token": z.string().optional(),
      }),
      response: okSchema,
    },
    handler: async (request) => {
      const { bot, token } = await this.telegram.verifyWebhookSecret(
        request.params.projectId,
        request.headers["x-telegram-bot-api-secret-token"],
      );
      const raw = (await readRawBody(request.raw)) ?? new Uint8Array();
      if (raw.byteLength === 0) {
        return { ok: true };
      }
      let update: TelegramUpdate;
      try {
        update = JSON.parse(new TextDecoder().decode(raw)) as TelegramUpdate;
      } catch {
        throw new BadRequestError("Invalid JSON payload");
      }
      await this.telegram.handleUpdate(bot, token, update);
      return { ok: true };
    },
  });
}
