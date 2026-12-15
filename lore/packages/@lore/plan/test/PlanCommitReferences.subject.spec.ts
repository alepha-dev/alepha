import { describe, it } from "vitest";

import { PlanCommitReferences } from "../src/api/services/PlanCommitReferences.ts";

/**
 * What a quest's commit trail keeps of a message (#Q5159): the first line,
 * 500 characters at most, still naming every quest the message names.
 */
describe("PlanCommitReferences.subjectOf", () => {
  it("keeps a short subject as it is", ({ expect }) => {
    expect(
      PlanCommitReferences.subjectOf("fix(api): the login #Q12\n\nbody"),
    ).toBe("fix(api): the login #Q12");
  });

  it("keeps the reference a long subject ends on, within 500 characters", ({
    expect,
  }) => {
    const long = `feat(club): ${"a long subject ".repeat(50)}(#Q1300)`;
    const kept = PlanCommitReferences.subjectOf(long);
    expect(long.length).toBeGreaterThan(500);
    expect(kept.length).toBeLessThanOrEqual(500);
    expect(kept.endsWith(" (#Q1300)")).toBe(true);
    expect(kept).toContain("…");
  });

  it("appends a reference only the body names", ({ expect }) => {
    expect(
      PlanCommitReferences.subjectOf("fix: the login\n\nCloses #Q7 and #Q8."),
    ).toBe("fix: the login (#Q7, #Q8)");
  });

  it("never keeps a reference the shortening cut in two, nor drops one it had", ({
    expect,
  }) => {
    const message = `${"x".repeat(485)} #Q5159 and more words here #Q5160`;
    const kept = PlanCommitReferences.subjectOf(message);
    expect(kept.length).toBeLessThanOrEqual(500);
    expect(PlanCommitReferences.prototype.references.call(null, kept)).toEqual(
      expect.arrayContaining([5159, 5160]),
    );
    expect(kept).not.toMatch(/#Q51(?!\d)/);
    expect(kept).not.toMatch(/#Q515(?!\d)/);
  });

  it("does not leave a reference cut by the 500-character limit", ({
    expect,
  }) => {
    const kept = PlanCommitReferences.subjectOf(`${"y".repeat(496)} #Q5159`);
    expect(kept.length).toBeLessThanOrEqual(500);
    expect(kept.endsWith("(#Q5159)")).toBe(true);
    expect(kept).not.toMatch(/#Q5(?!\d)|#Q51(?!\d)/);
  });

  it("does not repeat a reference the subject already holds", ({ expect }) => {
    expect(
      PlanCommitReferences.subjectOf("fix: #Q7 the login\n\nSee #Q7."),
    ).toBe("fix: #Q7 the login");
  });
});
