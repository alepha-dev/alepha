import { projects, users } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * Links one Lore project member to their Telegram chat with the project's bot
 * (#E202, #Q4902), holding short-lived one-time link codes, `/agent` override,
 * prompt-reply forwarding toggle, and the active Telegram-originated turn id.
 *
 * Leaf table (no children).
 */
export const chatTelegramLinks = $entity({
  name: "chat_telegram_links",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    userId: db.ref(z.uuid(), () => users.cols.id, {
      onDelete: "cascade",
    }),
    telegramChatId: z.text({ maxLength: 64 }).optional(),
    telegramUserId: z.text({ maxLength: 64 }).optional(),
    telegramUsername: z.text({ maxLength: 64 }).optional(),
    linkCode: z.text({ maxLength: 32 }).optional(),
    linkCodeExpiresAt: z.datetime().optional(),
    linkedAt: z.datetime().optional(),
    /**
     * Current `/agent <handle>` override for this member; absent uses the bot's
     * default agent or `lore`.
     */
    activeAgent: z.text({ maxLength: 40 }).optional(),
    /**
     * Forward prompt-run replies posted to this member's personal room (#Q4900)
     * to their linked Telegram chat.
     */
    forwardPromptReplies: db.default(z.boolean(), true),
    /**
     * In-flight chat answer `chat_messages.id` started from Telegram so held
     * write cards and final replies route back to Telegram without in-memory
     * state.
     */
    activeAnswerId: z.uuid().optional(),
  }),
  indexes: [
    { columns: ["projectId", "userId"], unique: true },
    { columns: ["projectId", "telegramChatId"] },
    { columns: ["projectId", "linkCode"] },
    { columns: ["activeAnswerId"] },
  ],
});

export type ChatTelegramLink = Infer<typeof chatTelegramLinks.schema>;
