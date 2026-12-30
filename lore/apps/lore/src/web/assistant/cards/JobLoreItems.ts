import type { TraceLoreCard, TraceStepCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";

import type { LoreQuestsRowQuest } from "./lore/LoreQuestsRow.tsx";

/**
 * What one Lore card draws (#Q5769, #Q6591).
 */
export type JobLoreItem =
  | {
      kind: "status";
      card: TraceLoreCard;
      /**
       * The status the previous card of the same quest in the session left,
       * when there is one.
       */
      from?: string;
      objectives?: { done: number; total: number };
    }
  | { kind: "objective"; card: TraceLoreCard }
  | { kind: "comment"; card: TraceLoreCard }
  | { kind: "quest"; card: TraceLoreCard; pending: boolean }
  | { kind: "quests"; quests: LoreQuestsRowQuest[] }
  /**
   * A quest its group's first card shows: it draws nothing itself.
   */
  | { kind: "grouped" }
  | { kind: "update"; card: TraceLoreCard; pending: boolean }
  | { kind: "text"; card: TraceLoreCard; pending: boolean }
  | { kind: "refused"; card: TraceLoreCard };

/**
 * Maps a conversation's calls to Lore's own write tools to the cards they
 * draw (#E245, #Q5769, #E268): a quest filed, several filed one after the
 * other in one card, a quest or an epic updated, a folio or an epic written,
 * each while the agent writes it too; a status change, an objective ticked
 * and a comment, one line each once done. Every other Lore tool, and every
 * read, keeps its trace line. A quest's previous status is the one its
 * previous card in the session left: nothing else is fetched.
 */
export class JobLoreItems {
  public static readonly STATUS_TOOLS = new Set([
    "quest_complete",
    "quest_accept",
    "quest_hold",
    "quest_ready",
    "quest_shelve",
  ]);

  /**
   * The calls drawn from their first letter to Lore's answer, a refusal
   * included.
   */
  public static readonly WRITTEN = new Map<string, "quest" | "update" | "text">(
    [
      ["quest_create", "quest"],
      ["quest_update", "update"],
      ["epic_update", "update"],
      ["epic_create", "text"],
      ["folio_create", "text"],
      ["folio_update", "text"],
    ],
  );

  public static map(
    steps: ReadonlyArray<JobChildCardStep>,
  ): Map<string, JobLoreItem> {
    const out = new Map<string, JobLoreItem>();
    const lastStatus = new Map<number, string>();
    const lastObjectives = new Map<number, { done: number; total: number }>();
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]!;
      const card = JobLoreItems.cardOf(step);
      if (!card || !step.id) continue;
      const written = JobLoreItems.WRITTEN.get(card.tool);
      if (written === "quest") {
        const quests = JobLoreItems.questsFrom(steps, index);
        if (quests.length > 1) {
          out.set(step.id, { kind: "quests", quests });
          for (const quest of quests.slice(1)) {
            out.set(quest.id, { kind: "grouped" });
          }
          for (const quest of quests) JobLoreItems.note(quest.card, lastStatus);
          index += quests.length - 1;
          continue;
        }
      }
      if (written) {
        out.set(
          step.id,
          step.state === "failed"
            ? { kind: "refused", card }
            : { kind: written, card, pending: step.state === "running" },
        );
        if (step.state === "done") JobLoreItems.note(card, lastStatus);
        continue;
      }
      if (step.state !== "done") continue;
      const number = card.number;
      let item: JobLoreItem | undefined;
      if (card.entity === "quest" && JobLoreItems.STATUS_TOOLS.has(card.tool)) {
        const from = number !== undefined ? lastStatus.get(number) : undefined;
        const objectives =
          number !== undefined ? lastObjectives.get(number) : undefined;
        item = {
          kind: "status",
          card,
          ...(from && from !== card.status ? { from } : {}),
          ...(objectives ? { objectives } : {}),
        };
      } else if (
        card.tool === "quest_objective_set" &&
        card.objective !== undefined
      ) {
        item = { kind: "objective", card };
      } else if (card.tool === "quest_comment_add" && card.excerpt) {
        item = { kind: "comment", card };
      }
      JobLoreItems.note(card, lastStatus);
      if (
        card.entity === "quest" &&
        number !== undefined &&
        card.objectivesTotal !== undefined
      ) {
        lastObjectives.set(number, {
          done: card.objectivesDone ?? 0,
          total: card.objectivesTotal,
        });
      }
      if (item) out.set(step.id, item);
    }
    return out;
  }

  /**
   * The call whose card is being written at the end of the conversation.
   */
  public static writing(
    steps: ReadonlyArray<JobChildCardStep>,
  ): string | undefined {
    const step = steps.at(-1);
    const card = step?.state === "running" && JobLoreItems.cardOf(step);
    return card && JobLoreItems.WRITTEN.has(card.tool) ? card.tool : undefined;
  }

  /**
   * What a card says was written in Lore: nothing while a call runs, nor
   * for one Lore refused.
   */
  public static written(item: JobLoreItem): TraceLoreCard[] {
    switch (item.kind) {
      case "quests":
        return item.quests
          .filter((it) => it.state === "done")
          .map((it) => it.card);
      case "grouped":
      case "refused":
        return [];
      case "quest":
      case "update":
      case "text":
        return item.pending ? [] : [item.card];
      default:
        return [item.card];
    }
  }

  /**
   * The Lore card of a step, unless its call was cancelled.
   */
  protected static cardOf(step: JobChildCardStep): TraceLoreCard | undefined {
    const card = step.card as TraceStepCard | undefined;
    return card?.type === "lore" && step.state !== "denied" ? card : undefined;
  }

  /**
   * The quests filed one right after the other from `index` on: no word and
   * no other call between two of them.
   */
  protected static questsFrom(
    steps: ReadonlyArray<JobChildCardStep>,
    index: number,
  ): LoreQuestsRowQuest[] {
    const quests: LoreQuestsRowQuest[] = [];
    for (const step of steps.slice(index)) {
      const card = JobLoreItems.cardOf(step);
      if (
        !step.id ||
        card?.tool !== "quest_create" ||
        step.run !== steps[index]!.run ||
        step.state === "denied"
      ) {
        break;
      }
      quests.push({ id: step.id, card, state: step.state });
    }
    return quests;
  }

  protected static note(
    card: TraceLoreCard,
    lastStatus: Map<number, string>,
  ): void {
    if (card.entity === "quest" && card.number !== undefined && card.status) {
      lastStatus.set(card.number, card.status);
    }
  }
}
