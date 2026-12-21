import { BotSignatures } from "@lore/core/api";
import { $inject } from "alepha";

import type { Quest } from "../entities/quests.ts";

/**
 * One entry of `quests.history`.
 */
export type QuestHistoryEntry = Quest["history"][number];

/**
 * The one maker of `quests.history` entries (#E251), for a push on a loaded
 * row, a spread and an SQL append alike: every entry is either {@link signed}
 * by the bot whose request it is, or Lore's {@link own}, and its writer says
 * which. `quest-bot-signatures.spec.ts` refuses an entry built anywhere else.
 */
export class QuestHistoryEntries {
  protected readonly signatures = $inject(BotSignatures);

  /**
   * What somebody did: signed when the current request is a bot's.
   */
  public async signed(
    entry: Omit<QuestHistoryEntry, "bot">,
  ): Promise<QuestHistoryEntry> {
    const bot = await this.signatures.current();
    return { ...entry, ...(bot ? { bot } : {}) };
  }

  /**
   * What Lore did by itself (an ended job's hand back, a reminder, a dated
   * hold lifted), which may run inside a bot's request: never signed.
   */
  public own(entry: Omit<QuestHistoryEntry, "bot">): QuestHistoryEntry {
    return { ...entry };
  }
}
