import { describe, it } from "vitest";

import type { CodeBranch } from "../../../../../../api/schemas/codeBranchSchema.ts";
import { codeBranchGroups, codeBranchRefs } from "./codeBranchGroups.ts";

const branch = (name: string, more: Partial<CodeBranch> = {}): CodeBranch => ({
  name,
  sha: "a".repeat(40),
  isDefault: false,
  ahead: 0,
  behind: 0,
  aheadCapped: false,
  behindCapped: false,
  indexing: false,
  quests: [],
  landed: false,
  ...more,
});
const owner = (
  kind: "quest" | "epic" | "run",
  number: number,
  title: string,
) => ({
  owner: { kind, number, title, status: "in_progress", done: false },
});

describe("branches by what they are for", () => {
  const all = [
    branch("feature"),
    branch("q/12", owner("quest", 12, "Search the logbook")),
    branch("lore/land", {
      quests: [{ number: 12, title: "Search", status: "in_progress" }],
    }),
    branch("e/3", owner("epic", 3, "Logbook")),
    branch("main", { isDefault: true }),
    branch("b/0a1b2c3d", owner("run", 0, "Two fixes")),
  ];

  it("groups them, in one order", ({ expect }) => {
    expect(
      codeBranchGroups(all, "").map((it) => [
        it.key,
        it.branches.map((row) => row.name),
      ]),
    ).toEqual([
      ["default", ["main"]],
      ["landing", ["lore/land"]],
      ["epics", ["e/3"]],
      ["quests", ["q/12"]],
      ["runs", ["b/0a1b2c3d"]],
      ["others", ["feature"]],
    ]);
  });

  it("finds one by its name, its title or its number", ({ expect }) => {
    const found = (query: string) =>
      codeBranchGroups(all, query).flatMap((it) =>
        it.branches.map((row) => row.name),
      );
    expect(found("logbook")).toEqual(["e/3", "q/12"]);
    expect(found("#e3")).toEqual(["e/3"]);
    expect(found("#Q12")).toEqual(["lore/land", "q/12"]);
    expect(found("nothing")).toEqual([]);
    expect(codeBranchRefs(all[2]!)).toEqual(["#Q12"]);
  });
});
