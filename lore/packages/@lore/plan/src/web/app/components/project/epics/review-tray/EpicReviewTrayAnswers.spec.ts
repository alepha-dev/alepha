import { describe, expect, it } from "vitest";

import type { EpicReviewItemResource } from "../../../../../../api/schemas/epicReviewItemResourceSchema.ts";
import { EpicReviewTrayAnswers } from "./EpicReviewTrayAnswers.ts";

const item = (over: Partial<EpicReviewItemResource>): EpicReviewItemResource =>
  ({
    id: 1,
    reviewId: 1,
    epicId: 1,
    number: 1,
    kind: "question",
    title: "Which table?",
    context: "",
    suggestions: [{ label: "A new table" }, { label: "A column" }],
    recommended: 0,
    state: "open",
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    ...over,
  }) as EpicReviewItemResource;

describe("EpicReviewTrayAnswers (#Q5880)", () => {
  it("asks the open blockers first, then the open questions, by number", () => {
    const open = EpicReviewTrayAnswers.openItems([
      item({ number: 3 }),
      item({ number: 2, kind: "blocker" }),
      item({ number: 1, state: "answered" }),
      item({ number: 4, kind: "decision", state: undefined }),
      item({ number: 5, kind: "blocker" }),
    ]);
    expect(open.map((it) => it.number)).toEqual([2, 5, 3]);
  });

  it("starts at the recommended suggestion, and records a pick, words, both or a waive", () => {
    const question = item({});
    const start = EpicReviewTrayAnswers.initial(question);
    expect(start).toEqual({ suggestion: 0, text: "", waive: false });
    expect(EpicReviewTrayAnswers.answerOf(question, start)).toEqual({
      suggestion: 0,
    });
    expect(EpicReviewTrayAnswers.line(question, start, "waived")).toBe("1: A");
    const both = { ...start, text: "an index on it" };
    expect(EpicReviewTrayAnswers.answerOf(question, both)).toEqual({
      answer: "A. A new table, with an index on it",
    });
    expect(EpicReviewTrayAnswers.line(question, both, "waived")).toBe(
      "1: A, with an index on it",
    );
    const words = { text: "Neither", waive: false };
    expect(EpicReviewTrayAnswers.answerOf(question, words)).toEqual({
      answer: "Neither",
    });
    const waive = { text: "", waive: true };
    expect(EpicReviewTrayAnswers.answerOf(question, waive)).toEqual({
      waive: true,
    });
    expect(EpicReviewTrayAnswers.line(question, waive, "waived")).toBe(
      "1: waived",
    );
  });

  it("leaves an untouched item open, and never waives a blocker", () => {
    const bare = item({ recommended: undefined });
    expect(EpicReviewTrayAnswers.initial(bare)).toEqual({
      text: "",
      waive: false,
    });
    expect(
      EpicReviewTrayAnswers.answerOf(bare, { text: " ", waive: false }),
    ).toBeUndefined();
    expect(
      EpicReviewTrayAnswers.answerOf(item({ kind: "blocker" }), {
        text: "",
        waive: true,
      }),
    ).toBeUndefined();
  });
});
