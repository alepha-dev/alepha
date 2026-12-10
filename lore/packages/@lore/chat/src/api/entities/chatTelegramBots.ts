import { CredentialSealService } from "@lore/core/api";
import { projects, users } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * A project's Telegram bot configuration (#E202, #Q4902): one bot per project,
 * storing the bot token and webhook `secret_token` sealed with
 * `CredentialSealService.TELEGRAM_BOT_PURPOSE` (never returned after save).
 *
 * Leaf table (no children).
 */
export const chatTelegramBots = $entity({
  name: "chat_telegram_bots",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    botTokenSealed: z.text({ size: "rich" }),
    webhookSecretSealed: z.text({ size: "rich" }),
    credentialKeyVersion: db.default(
      z.integer(),
      CredentialSealService.KEY_VERSION,
    ),
    botUsername: z.text({ maxLength: 64 }).optional(),
    /**
     * Default chat agent handle when a linked member sends a message without
     * switching via `/agent <handle>`; absent means `lore`.
     */
    defaultAgent: z.text({ maxLength: 40 }).optional(),
    enabled: db.default(z.boolean(), true),
    webhookUrl: z.text({ maxLength: 500 }).optional(),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
  }),
  indexes: [{ columns: ["projectId"], unique: true }],
});

export type ChatTelegramBot = Infer<typeof chatTelegramBots.schema>;
