import type { Quest } from "../entities/quests.ts";
import type { QuestChange } from "../schemas/questChangeSchema.ts";

/**
 * Tells what an update changed on a quest (#Q6591): the fields its history
 * records, and how much of the ones too long to print, a text's lines and
 * the objectives.
 */
export class QuestChangeSummary {
  /**
   * How long an objective is printed: the only one added or removed, or its
   * new words.
   */
  protected static readonly OBJECTIVE_MAX = 200;

  /**
   * `recorded` is what the update writes to the quest's history.
   */
  public of(
    before: Quest,
    after: Quest,
    recorded: ReadonlyArray<{ field: string; from?: string; to?: string }>,
  ): QuestChange[] {
    const changes = recorded.map((it): QuestChange => {
      if (it.field === "description") {
        return {
          field: it.field,
          ...this.lines(before.description, after.description),
        };
      }
      if (it.field === "title") return { ...it, to: after.title };
      return { ...it };
    });
    const objectives = this.objectives(before.objectives, after.objectives);
    if (objectives) changes.push(objectives);
    if ((before.completionMessage ?? "") !== (after.completionMessage ?? "")) {
      changes.push({
        field: "completionMessage",
        ...this.lines(before.completionMessage, after.completionMessage),
      });
    }
    return changes;
  }

  /**
   * Objectives are matched by their words: a list sent without ids gets new
   * ones, and says nothing of what moved.
   */
  protected objectives(
    before: Quest["objectives"],
    after: Quest["objectives"],
  ): QuestChange | undefined {
    if (before === after) return undefined;
    const removed = [...before];
    const added = after.filter((it) => {
      const same = removed.findIndex((old) => old.title === it.title);
      if (same < 0) return true;
      removed.splice(same, 1);
      return false;
    });
    if (added.length + removed.length === 0) return undefined;
    const print = (it: { title: string } | undefined) =>
      it?.title.slice(0, QuestChangeSummary.OBJECTIVE_MAX);
    // One objective with new words, rather than one lost and one gained.
    if (
      added.length === 1 &&
      removed.length === 1 &&
      added[0]?.id === removed[0]?.id
    ) {
      return {
        field: "objectives",
        from: print(removed[0]),
        to: print(added[0]),
      };
    }
    const one = added.length + removed.length === 1;
    return {
      field: "objectives",
      ...(one && added[0] ? { to: print(added[0]) } : {}),
      ...(one && removed[0] ? { from: print(removed[0]) } : {}),
      ...(added.length ? { added: added.length } : {}),
      ...(removed.length ? { removed: removed.length } : {}),
    };
  }

  /**
   * The lines a text gained and lost, each line counted as often as it is
   * there: what a reader sees beside a word like "Description", not a diff.
   */
  protected lines(
    before: string | null | undefined,
    after: string | null | undefined,
  ): { added?: number; removed?: number } {
    const count = (text: string | null | undefined) => {
      const lines = new Map<string, number>();
      for (const line of (text ?? "").split("\n")) {
        if (line.trim()) lines.set(line, (lines.get(line) ?? 0) + 1);
      }
      return lines;
    };
    const missing = (from: Map<string, number>, to: Map<string, number>) =>
      [...from].reduce(
        (sum, [line, times]) => sum + Math.max(0, times - (to.get(line) ?? 0)),
        0,
      );
    const was = count(before);
    const is = count(after);
    const added = missing(is, was);
    const removed = missing(was, is);
    return {
      ...(added ? { added } : {}),
      ...(removed ? { removed } : {}),
    };
  }
}
