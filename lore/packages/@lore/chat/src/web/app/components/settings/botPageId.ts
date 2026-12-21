import type { BotResource } from "../../../../api/schemas/botResourceSchema.ts";

/**
 * Where a bot's page is (#Q5863): a built-in by its handle, which reads
 * as what it is (`/bots/lore`), the project's own by its id.
 */
export const botPageId = (
  bot: Pick<BotResource, "id" | "handle" | "builtin">,
) => (bot.builtin ? bot.handle : bot.id);
