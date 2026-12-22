import { signedBotSchema } from "../../api/schemas/signedBotSchema.ts";

/**
 * The bot behind a write, as an MCP read names it (#E251) beside the account
 * it used. No sprite, which draws nothing here, and no job.
 */
export const writtenByBotSchema = signedBotSchema
  .pick({ handle: true, name: true })
  .describe(
    "The bot that did this with the account's rights: one of Lore's (`triager`, `worker`...) or the project's own. Signed by Lore from the bot's own key, never self-reported. Absent when a person, or a member's own agent, did it. `handle` is what mentions it, absent once the bot is deleted.",
  );
