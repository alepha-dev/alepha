import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";

/**
 * The server verbs that move a quest between statuses.
 */
export type QuestStatusVerb =
  | "ready"
  | "draft"
  | "accept"
  | "stop"
  | "requestReview"
  | "approve"
  | "requestChanges"
  | "complete"
  | "markLanded"
  | "hold"
  | "unhold"
  | "shelve"
  | "unshelve";

/**
 * One verb as a mount offers it: the page's own run, and whether it is off
 * for a reason of its own (a permission, a withheld Accept), with that
 * reason as `title`.
 */
export interface QuestStatusVerbRun {
  run: () => void;
  disabled?: boolean;
  title?: string;
}

export type QuestStatusMoves = Partial<
  Record<QuestStatusVerb, QuestStatusVerbRun>
>;

export interface QuestStatusMove {
  verb: QuestStatusVerb;
  to: QuestResource["metadata"]["status"];
  disabled?: boolean;
  title?: string;
}

/**
 * The statuses a quest may move to from the one it has, forward and back
 * (#Q5187), each through a verb the server has, in the order a quest walks
 * them. The rules are the server's, repeated so no entry is offered only to
 * be refused:
 *
 * - **Draft ↔ To do** on a loose quest only (`readyQuest` / `draftQuest`):
 *   a quest of an epic is a draft while its epic is one.
 * - **To do → In progress** is Accept (or Start, when it is yours);
 *   **In progress → To do** is Stop, `unassignQuest` with `keepAssignee`.
 * - **In progress → Completed** opens the completion dialog: a quest
 *   carrying an open pull request completes as Landing, which the server
 *   decides. **Landing → Completed** is Mark landed. Landing does not go
 *   back to In progress, nor Completed anywhere: reopen was retired (#E48).
 * - **On hold** from To do or In progress, never from a draft or a shelved
 *   quest; lifting it returns the quest to where it was. A held quest is
 *   not shelved: clearing the hold is a verb of its own.
 * - **Shelved** from anything open and not held, as the rail's own rows
 *   offer it; unshelving returns it to To do, or to Draft for a draft.
 *
 * A verb the mount does not pass is not listed.
 */
export const questStatusMoves = (
  quest: Pick<
    QuestResource,
    "metadata" | "epicId" | "acceptedAt" | "draftAt" | "heldAt" | "shelvedAt"
  >,
  verbs: QuestStatusMoves,
): QuestStatusMove[] => {
  const status = quest.metadata.status;
  const loose = quest.epicId == null;
  const moves: Array<Pick<QuestStatusMove, "verb" | "to">> = [];

  switch (status) {
    case "completed":
      break;
    case "landing":
      moves.push({ verb: "markLanded", to: "completed" });
      break;
    case "review":
      moves.push(
        { verb: "approve", to: "landing" },
        { verb: "requestChanges", to: "in_progress" },
      );
      break;
    case "shelved":
      // A draft shelved stays a draft underneath (`draftAt`), and reads
      // Draft again once unshelved.
      moves.push({ verb: "unshelve", to: quest.draftAt ? "draft" : "todo" });
      break;
    case "on_hold":
      moves.push({
        verb: "unhold",
        to: quest.draftAt ? "draft" : quest.acceptedAt ? "in_progress" : "todo",
      });
      break;
    case "draft":
      if (loose) moves.push({ verb: "ready", to: "todo" });
      moves.push({ verb: "shelve", to: "shelved" });
      break;
    case "todo":
      if (loose) moves.push({ verb: "draft", to: "draft" });
      moves.push(
        { verb: "accept", to: "in_progress" },
        { verb: "hold", to: "on_hold" },
        { verb: "shelve", to: "shelved" },
      );
      break;
    case "in_progress":
      moves.push(
        { verb: "stop", to: "todo" },
        { verb: "requestReview", to: "review" },
        { verb: "complete", to: "completed" },
        { verb: "hold", to: "on_hold" },
        { verb: "shelve", to: "shelved" },
      );
      break;
  }

  return moves.flatMap((move) => {
    const verb = verbs[move.verb];
    if (!verb) return [];
    return [
      {
        ...move,
        ...(verb.disabled ? { disabled: true } : {}),
        ...(verb.title ? { title: verb.title } : {}),
      },
    ];
  });
};
