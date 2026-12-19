import type { QuestResource } from "../../../../api/schemas/questResourceSchema.ts";
import type { ColumnDescriptor, ColumnKind } from "./KanbanColumn.tsx";

/**
 * Places each quest of a board into the column that should hold it.
 *
 * Extracted from `KanbanBoard`'s render so the placement rules can be
 * asserted directly: they encode a lifecycle, and getting one wrong moves a
 * card under the user rather than throwing.
 *
 * Since quest #1227 the frame is not `New | subs | Completed` any more — a
 * project can name its own columns and say which lifecycle state each one
 * collapses to, including two done-ish ones. So the rule generalized: a
 * quest belongs to the column that both matches its STATUS and is named by
 * its `kanbanColumn`, falling back to the first column carrying that
 * status. The quest's lifecycle is still the truth; columns only map onto
 * it.
 *
 * Since #E178 a draft has a lane of its own, Draft, which the frame always
 * carries (`KanbanColumnConfig.resolve` synthesizes it first when no column
 * is configured for it).
 */
export class KanbanGrouping {
  /**
   * Returns one bucket per descriptor, keyed by `ColumnDescriptor.key`.
   * Every descriptor gets an entry, so a column with nothing in it still
   * renders its header and its count.
   */
  group(
    quests: QuestResource[],
    columns: ColumnDescriptor[],
  ): Record<string, QuestResource[]> {
    const byKey: Record<string, QuestResource[]> = {};
    for (const col of columns) byKey[col.key] = [];

    for (const quest of quests) {
      const lane = this.laneOf(quest);
      if (!lane) continue;

      const candidates = columns.filter((col) => col.kind === lane);
      if (candidates.length === 0) continue;

      // The named column when it still exists and still carries this
      // status; otherwise the first lane that does. A quest whose column
      // was renamed or deleted lands somewhere visible rather than being
      // lost off the board.
      const home =
        candidates.find((col) => col.subColumn === quest.kanbanColumn) ??
        candidates[0];

      byKey[home.key]?.push(quest);
    }

    // Most-recently-touched first in a done column, so it reads as a log of
    // what was finished rather than whatever order the server returned.
    for (const col of columns) {
      if (col.kind !== "completed" && col.kind !== "landing") continue;
      byKey[col.key]?.sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );
    }

    return byKey;
  }

  /**
   * The lifecycle lane a quest sits in on the board, or `undefined` for a
   * quest the board does not show.
   *
   * Public because the drop handler asks the same question of the card it
   * picked up and of the card it landed on: a held card reads `on_hold`,
   * which no column carries, so reading its status directly would find no
   * column and make the drop a no-op or a wrong transition.
   */
  laneOf(quest: QuestResource): ColumnKind | undefined {
    const status = quest.metadata.status;

    // Shelving means "I am not doing this", so the card leaves the board
    // rather than falling through to a fallback below — which read as the
    // card moving *forward* into In progress. `getBoard` already filters
    // `shelvedAt IS NULL`, so this only has to agree with the server for
    // the window between the mutation and the next load.
    if (status === "shelved") return undefined;

    // Landing (#Q5099) has a lane of its own, before the done ones (#Q5103).
    if (status === "landing") return "landing";

    // Review (#E241) sits in the active in-progress lane until a dedicated
    // review column is configured.
    if (status === "review") return "in_progress";

    if (status !== "on_hold") return status;

    // ⚠️ A held quest keeps the lane it was in, because a hold suspends
    // work rather than moving it. `on_hold` is a derived status with no
    // column of its own, so without this it matches no descriptor and
    // falls into the `candidates.length === 0` branch of `group` - which
    // does not park the card anywhere, it drops it off the board entirely,
    // silently, while `getBoard` is still returning it.
    //
    // The test mirrors `QuestResourceMapper.questStatus`, where `heldAt`
    // sits above `acceptedAt` and `draftAt`: lift the hold and this is
    // exactly the status that comes back. A held draft (a held quest of an
    // epic sent back to draft carries `draftAt` under its hold, #E178) has
    // no `acceptedAt` either way, so testing `acceptedAt` alone sent it to
    // To do: it is a draft, and it waits in Draft like the others.
    if (quest.acceptedAt) return "in_progress";
    return quest.draftAt ? "draft" : "todo";
  }
}
