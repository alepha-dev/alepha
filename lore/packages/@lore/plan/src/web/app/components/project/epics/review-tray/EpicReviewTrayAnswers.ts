import type { EpicReviewAnswer } from "../../../../../../api/schemas/epicReviewAnswerSchema.ts";
import type { EpicReviewItemResource } from "../../../../../../api/schemas/epicReviewItemResourceSchema.ts";

/**
 * What the member set on one item of the tray (#Q5880): a suggestion (the
 * recommended one to start with), their own words, or a waive.
 */
export interface EpicReviewTrayDraft {
  suggestion?: number;
  text: string;
  waive: boolean;
}

/**
 * The review tray's pure parts (#Q5880): which items it asks, what each
 * starts at, the answer each draft records, and the message that tells the
 * conversation what was recorded.
 */
export class EpicReviewTrayAnswers {
  /**
   * The open blockers, then the open questions, each by number.
   */
  public static openItems(
    items: EpicReviewItemResource[],
  ): EpicReviewItemResource[] {
    const open = items.filter(
      (item) =>
        (item.kind === "blocker" || item.kind === "question") &&
        item.state === "open",
    );
    const rank = (item: EpicReviewItemResource) =>
      item.kind === "blocker" ? 0 : 1;
    return open.sort((a, b) => rank(a) - rank(b) || a.number - b.number);
  }

  /**
   * An item as the tray first shows it: its recommended suggestion picked.
   */
  public static initial(item: EpicReviewItemResource): EpicReviewTrayDraft {
    return {
      ...(item.recommended !== undefined &&
      item.recommended < item.suggestions.length
        ? { suggestion: item.recommended }
        : {}),
      text: "",
      waive: false,
    };
  }

  public static letter(index: number): string {
    return String.fromCharCode(65 + index);
  }

  /**
   * The answer a draft records, or `undefined` when it leaves the item open.
   * A suggestion with words of its own is recorded as words: the service
   * takes exactly one of the three.
   */
  public static answerOf(
    item: EpicReviewItemResource,
    draft: EpicReviewTrayDraft,
    // The word joining a pick to the member's own, in their language.
    joiner = "with",
  ): EpicReviewAnswer | undefined {
    if (draft.waive && item.kind === "question") return { waive: true };
    const text = draft.text.trim();
    const suggestion =
      draft.suggestion !== undefined
        ? item.suggestions[draft.suggestion]
        : undefined;
    if (suggestion && text) {
      return {
        answer: `${EpicReviewTrayAnswers.letter(draft.suggestion!)}. ${suggestion.label}, ${joiner} ${text}`,
      };
    }
    if (suggestion) return { suggestion: draft.suggestion! };
    if (text) return { answer: text };
    return undefined;
  }

  /**
   * One line of the summary message: `1: A`, `2: A, with ...`, `3: waived`,
   * `4: <their words>`.
   */
  public static line(
    item: EpicReviewItemResource,
    draft: EpicReviewTrayDraft,
    waived: string,
    joiner = "with",
  ): string | undefined {
    const answer = EpicReviewTrayAnswers.answerOf(item, draft, joiner);
    if (!answer) return undefined;
    const text = draft.text.trim();
    const said = answer.waive
      ? waived
      : draft.suggestion !== undefined
        ? `${EpicReviewTrayAnswers.letter(draft.suggestion)}${text ? `, ${joiner} ${text}` : ""}`
        : text;
    return `${item.number}: ${said}`;
  }
}
