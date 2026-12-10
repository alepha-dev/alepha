import { $logger } from "alepha/logger";

import type { ChatMessage } from "../entities/chatMessages.ts";
import type { ChatPendingCall } from "../entities/chatPendingCalls.ts";
import type { ChatRoom } from "../entities/chatRooms.ts";

/**
 * One interactive button attached to an outbound gateway message (e.g. Approve
 * / Deny on a held confirmation card). Designed to fit Telegram, Slack, or
 * Discord gateways (#E202, #Q4902).
 */
export interface ChatGatewayInlineButton {
  label: string;
  callbackData: string;
}

/**
 * Lifecycle listener registered by an external chat gateway (`ChatTelegramService`,
 * or a future Slack/Discord gateway) to receive held write cards, finalized
 * turns, and prompt-run personal-room posts without coupling core chat services
 * to a specific provider (#Q4902).
 */
export interface ChatGatewayListener {
  onPendingCard?(room: ChatRoom, pending: ChatPendingCall): Promise<void>;
  onTurnFinished?(room: ChatRoom, answer: ChatMessage): Promise<void>;
  onPromptPosted?(room: ChatRoom, message: ChatMessage): Promise<void>;
}

/**
 * Fan-out registry inside `@lore/chat` for external chat gateways (#Q4902).
 */
export class ChatGatewayRegistry {
  protected readonly log = $logger();
  protected readonly listeners: ChatGatewayListener[] = [];

  public register(listener: ChatGatewayListener): void {
    this.listeners.push(listener);
  }

  public async notifyPendingCard(
    room: ChatRoom,
    pending: ChatPendingCall,
  ): Promise<void> {
    for (const listener of this.listeners) {
      await listener.onPendingCard?.(room, pending).catch((error) =>
        this.log.warn("Chat gateway failed to deliver pending card", {
          roomId: room.id,
          pendingId: pending.id,
          error,
        }),
      );
    }
  }

  public async notifyTurnFinished(
    room: ChatRoom,
    answer: ChatMessage,
  ): Promise<void> {
    for (const listener of this.listeners) {
      await listener.onTurnFinished?.(room, answer).catch((error) =>
        this.log.warn("Chat gateway failed to deliver finished turn", {
          roomId: room.id,
          answerId: answer.id,
          error,
        }),
      );
    }
  }

  public async notifyPromptPosted(
    room: ChatRoom,
    message: ChatMessage,
  ): Promise<void> {
    for (const listener of this.listeners) {
      await listener.onPromptPosted?.(room, message).catch((error) =>
        this.log.warn("Chat gateway failed to forward prompt post", {
          roomId: room.id,
          messageId: message.id,
          error,
        }),
      );
    }
  }
}

/**
 * Outbound transport contract for a Telegram Bot API gateway (#Q4902).
 * Substituted in specs with a fake transport via Alepha DI.
 */
export class TelegramBotTransport {
  public static readonly BASE_URL = "https://api.telegram.org";
  public static readonly MAX_MESSAGE_LENGTH = 4096;

  /**
   * Splits a long Markdown reply into chunks at most `maxLength` characters
   * each (4096 for Telegram `sendMessage`), preferring paragraph or line
   * boundaries.
   */
  public static chunkText(text: string, maxLength = 4096): string[] {
    const trimmed = text.trim();
    if (!trimmed) return [];
    if (trimmed.length <= maxLength) return [trimmed];
    const chunks: string[] = [];
    let rest = trimmed;
    while (rest.length > maxLength) {
      let cut = rest.lastIndexOf("\n\n", maxLength);
      if (cut < maxLength * 0.4) {
        cut = rest.lastIndexOf("\n", maxLength);
      }
      if (cut < maxLength * 0.4) {
        cut = rest.lastIndexOf(" ", maxLength);
      }
      if (cut <= 0) {
        cut = maxLength;
      }
      chunks.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    if (rest) chunks.push(rest);
    return chunks;
  }

  public async setWebhook(
    token: string,
    url: string,
    secretToken: string,
  ): Promise<{ ok: boolean; botUsername?: string; error?: string }> {
    const me = await this.call<{ username?: string }>(token, "getMe", {});
    if (!me.ok) {
      return {
        ok: false,
        error: me.description ?? "Invalid Telegram bot token",
      };
    }
    const set = await this.call(token, "setWebhook", {
      url,
      secret_token: secretToken,
      allowed_updates: ["message", "callback_query"],
    });
    if (!set.ok) {
      return {
        ok: false,
        error: set.description ?? "Failed to register Telegram webhook",
      };
    }
    return {
      ok: true,
      ...(me.result?.username ? { botUsername: me.result.username } : {}),
    };
  }

  public async deleteWebhook(token: string): Promise<void> {
    await this.call(token, "deleteWebhook", {}).catch(() => {});
  }

  public async sendMessage(
    token: string,
    chatId: string,
    text: string,
    buttons?: ChatGatewayInlineButton[][],
  ): Promise<{ messageId?: string }> {
    const chunks = TelegramBotTransport.chunkText(
      text,
      TelegramBotTransport.MAX_MESSAGE_LENGTH,
    );
    if (chunks.length === 0) return {};
    let lastId: string | undefined;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const response = await this.call<{ message_id?: number }>(
        token,
        "sendMessage",
        {
          chat_id: chatId,
          text: chunks[i]!,
          ...(isLast && buttons?.length
            ? {
                reply_markup: {
                  inline_keyboard: buttons.map((row) =>
                    row.map((btn) => ({
                      text: btn.label,
                      callback_data: btn.callbackData,
                    })),
                  ),
                },
              }
            : {}),
        },
      );
      if (response.result?.message_id !== undefined) {
        lastId = String(response.result.message_id);
      }
    }
    return lastId ? { messageId: lastId } : {};
  }

  public async answerCallbackQuery(
    token: string,
    callbackQueryId: string,
    text?: string,
  ): Promise<void> {
    await this.call(token, "answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    }).catch(() => {});
  }

  public async clearButtons(
    token: string,
    chatId: string,
    messageId: string,
  ): Promise<void> {
    await this.call(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: Number(messageId) || messageId,
      reply_markup: { inline_keyboard: [] },
    }).catch(() => {});
  }

  protected async call<T = unknown>(
    token: string,
    method: string,
    body: Record<string, unknown>,
  ): Promise<{ ok: boolean; result?: T; description?: string }> {
    const response = await fetch(
      `${TelegramBotTransport.BASE_URL}/bot${encodeURIComponent(token)}/${method}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return (await response.json()) as {
      ok: boolean;
      result?: T;
      description?: string;
    };
  }
}
