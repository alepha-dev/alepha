import { AlephaError } from "alepha";
import type { ReactNode } from "react";

import type { CardBlock } from "../../../schemas/index.ts";

/**
 * An input card a bot asked the reader and nobody answered yet (#Q5923),
 * with where its answer goes.
 */
export interface ComposerTrayCard {
  /**
   * The room's message that holds the card, and the card's place in it.
   */
  messageId: string;
  cardIndex: number;
  title?: string;
  /**
   * The block of the card that asks.
   */
  block: CardBlock;
  /**
   * Who asks: the bot's name, as the conversation shows it.
   */
  botName: string;
}

/**
 * What a conversation's tray knows about it (#Q5880): what each registered
 * kind of pending input reads to decide whether it has something to ask.
 */
export interface ComposerTrayContext {
  projectId: number;
  projectSlug: string;
  /**
   * The conversation's room (`chat_rooms.id`), when it has one.
   */
  roomId?: string;
  /**
   * The epics the conversation is about: a `review-epic` job's epic, or the
   * epics the last bot answer of a chat room names.
   */
  epicNumbers: number[];
  /**
   * The input cards open for the reader, oldest first. Absent where the
   * conversation answers none from its tray.
   */
  cards?: ComposerTrayCard[];
  /**
   * Posts a message in the conversation, as the member, so the transcript
   * keeps what the tray recorded. Absent where the member cannot write.
   */
  send?: (text: string) => void;
}

export interface ComposerTrayEntry {
  key: string;
  order: number;
  /**
   * A HOOK called once per conversation by the tray: the input it docks
   * above the composer, or `null` when it has nothing pending.
   */
  useTray: (context: ComposerTrayContext) => ReactNode;
}

/**
 * Pending input docked above a conversation's composer (#Q5880): the input
 * cards a bot asked the reader (`@lore/chat`), then an epic's open review
 * questions (`@lore/plan`), and any later kind of input a module registers,
 * in `order`. Mounted by the Agents session and the chat
 * room, so neither imports the module that fills it.
 *
 * Frozen once first read: every shell registers at boot from its constructor.
 */
export class ComposerTrayRegistry {
  protected readonly items: ComposerTrayEntry[] = [];
  protected frozen = false;

  public register(entry: ComposerTrayEntry): void {
    if (this.frozen) {
      throw new AlephaError(
        `Composer tray '${entry.key}' registered after the registry was first read`,
      );
    }
    if (this.items.some((it) => it.key === entry.key)) {
      throw new AlephaError(`Composer tray '${entry.key}' is registered twice`);
    }
    this.items.push(entry);
    this.items.sort((a, b) => a.order - b.order);
  }

  /**
   * Registered entries in ascending `order`.
   */
  public entries(): ReadonlyArray<ComposerTrayEntry> {
    this.frozen = true;
    return this.items;
  }
}
