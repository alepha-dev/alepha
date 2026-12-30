import type { TraceLoreCard } from "@lore/core/schemas";

export type LoreWritingPlace = "title" | "text" | "objectives";

/**
 * What a card shows of a call being written.
 */
export interface LoreWritten {
  title: string;
  text: string;
  objectives: string[];
  /**
   * Where the pen is.
   */
  at: LoreWritingPlace;
}

/**
 * Reads a call the agent is writing as one run of letters, its title, its
 * text, then its objectives (#Q6591): what arrives comes a few times a
 * second, in pieces, and the card writes it letter by letter in between.
 */
export class LoreWriting {
  /**
   * How many letters of the call there are to show.
   */
  public static total(card: TraceLoreCard): number {
    return (
      (card.title ?? "").length +
      LoreWriting.lengthOf(card) +
      LoreWriting.objectivesOf(card).length
    );
  }

  /**
   * The call as it stood `typed` letters in. The card carries only the end
   * of a long text: a place before it shows that end's start.
   */
  public static cut(card: TraceLoreCard, typed: number): LoreWritten {
    const title = card.title ?? "";
    const tail = card.writing?.tail ?? "";
    const length = LoreWriting.lengthOf(card);
    const objectives = LoreWriting.objectivesOf(card);
    const inText = typed - title.length;
    const inObjectives = inText - length;
    const shown = objectives.slice(0, Math.max(0, inObjectives));
    return {
      title: title.slice(0, Math.max(0, typed)),
      text: LoreWriting.plain(
        tail.slice(0, Math.max(0, inText - (length - tail.length))),
      ),
      objectives: shown ? shown.split("\n") : [],
      at:
        inText < 0
          ? "title"
          : inObjectives < 0
            ? "text"
            : LoreWriting.placeOf(card),
    };
  }

  /**
   * Where the agent is, once all it sent is shown: the field it writes, or
   * the last one it wrote when it is on one the card does not show.
   */
  protected static placeOf(card: TraceLoreCard): LoreWritingPlace {
    const at = card.writing?.at;
    if (at && at !== "fields") return at;
    if (card.objectives?.length) return "objectives";
    return LoreWriting.lengthOf(card) > 0 ? "text" : "title";
  }

  protected static lengthOf(card: TraceLoreCard): number {
    return card.writing?.length ?? card.writing?.tail?.length ?? 0;
  }

  protected static objectivesOf(card: TraceLoreCard): string {
    return (card.objectives ?? []).join("\n");
  }

  /**
   * Markdown as the words it holds, a line kept a line.
   */
  public static plain(text: string): string {
    return text
      .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
      .replace(/\*\*|`/g, "")
      .replace(/\[\[([^\]\n]*)\]\]/g, "$1")
      .replace(/\n{2,}/g, "\n")
      .replace(/^\n/, "");
  }
}
