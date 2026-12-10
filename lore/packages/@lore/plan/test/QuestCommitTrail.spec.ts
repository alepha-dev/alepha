import { describe, expect, it } from "vitest";

import type { QuestCommit } from "../src/api/schemas/questCommitSchema.ts";
import { QuestCommitTrail } from "../src/api/services/QuestCommitTrail.ts";

const at = "2026-12-09T21:31:10.216Z";
const full = "e3e9b7a090e51595f410ab36fab2fa5f2100c9dc";
const make = (commit: { sha: string; message?: string }): QuestCommit => ({
  sha: commit.sha,
  ...(commit.message ? { message: commit.message } : {}),
  at,
});

/**
 * A quest's commit trail is deduped on the commit, not on the sha as
 * written (#Q4876).
 */
describe("QuestCommitTrail", () => {
  it("collapses a trail that already lists one commit twice, on its next write", () => {
    const trail = new QuestCommitTrail();
    const existing: QuestCommit[] = [
      { sha: full, message: "feat: the long subject GitHub recorded", at },
      { sha: "e3e9b7a090", message: "feat: short", at },
    ];

    const { trail: merged, changed } = trail.merge(existing, [], make);

    expect(changed).toBe(true);
    expect(merged).toEqual([
      { sha: full, message: "feat: the long subject GitHub recorded", at },
    ]);
  });

  it("changes nothing when a commit it holds comes again with less", () => {
    const trail = new QuestCommitTrail();
    const existing: QuestCommit[] = [{ sha: full, message: "feat: x", at }];

    const { changed, trail: merged } = trail.merge(
      existing,
      [{ sha: "E3E9B7A" }],
      make,
    );

    expect(changed).toBe(false);
    expect(merged).toEqual(existing);
  });

  it("tells two commits apart when neither sha starts the other", () => {
    const trail = new QuestCommitTrail();
    expect(trail.same("e3e9b7a", full)).toBe(true);
    expect(trail.same(full.toUpperCase(), "e3e9b7a090")).toBe(true);
    expect(trail.same("e3e9b7b", full)).toBe(false);
  });

  it("changes nothing for a short sha several recorded commits start with", () => {
    const trail = new QuestCommitTrail();
    const existing: QuestCommit[] = [
      { sha: "abcdef1111111111111111111111111111111111", at },
      { sha: "abcdef1222222222222222222222222222222222", at },
    ];

    const { changed, trail: merged } = trail.merge(
      existing,
      [{ sha: "abcdef1", message: "which one?" }],
      make,
    );

    expect(changed).toBe(false);
    expect(merged).toEqual(existing);
  });

  it("keeps commits of two repositories apart, whatever their prefix", () => {
    const trail = new QuestCommitTrail();
    const existing: QuestCommit[] = [{ sha: full, repo: "acme/api", at }];

    const { trail: merged } = trail.merge(
      existing,
      [{ sha: "e3e9b7a090", repo: "acme/web" }],
      make,
    );

    expect(merged.map((it) => it.sha)).toEqual([full, "e3e9b7a090"]);
  });
});
