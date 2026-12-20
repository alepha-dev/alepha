import type { TraceLoreCard, TraceStepCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";

/**
 * What one Lore item card draws (#Q5769).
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
  | { kind: "created"; card: TraceLoreCard }
  | { kind: "folio"; card: TraceLoreCard }
  | { kind: "objective"; card: TraceLoreCard };

/**
 * Maps a job session's calls to Lore's own write tools to the item cards
 * they draw (#E245, #Q5769): a quest's status change, a quest created, a
 * folio edited or created, an objective ticked. Every other Lore tool, and
 * every read, keeps its trace line. A quest's previous status is the one
 * its previous card in the session left: nothing else is fetched.
 */
export class JobLoreItems {
  public static readonly STATUS_TOOLS = new Set([
    "quest_complete",
    "quest_accept",
    "quest_hold",
    "quest_ready",
    "quest_shelve",
  ]);

  public static map(
    steps: ReadonlyArray<JobChildCardStep>,
  ): Map<string, JobLoreItem> {
    const out = new Map<string, JobLoreItem>();
    const lastStatus = new Map<number, string>();
    const lastObjectives = new Map<number, { done: number; total: number }>();
    for (const step of steps) {
      const card = step.card as TraceStepCard | undefined;
      if (card?.type !== "lore" || !step.id || step.state !== "done") continue;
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
      } else if (card.entity === "quest" && card.tool === "quest_create") {
        item = { kind: "created", card };
      } else if (
        card.entity === "folio" &&
        (card.tool === "folio_update" || card.tool === "folio_create")
      ) {
        item = { kind: "folio", card };
      } else if (
        card.tool === "quest_objective_set" &&
        card.objective !== undefined
      ) {
        item = { kind: "objective", card };
      }
      if (card.entity === "quest" && number !== undefined) {
        if (card.status) lastStatus.set(number, card.status);
        if (card.objectivesTotal !== undefined) {
          lastObjectives.set(number, {
            done: card.objectivesDone ?? 0,
            total: card.objectivesTotal,
          });
        }
      }
      if (item) out.set(step.id, item);
    }
    return out;
  }
}
