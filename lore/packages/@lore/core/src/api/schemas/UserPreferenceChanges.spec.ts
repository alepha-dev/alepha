import { describe, it } from "vitest";

import { UserPreferenceChanges } from "./UserPreferenceChanges.ts";
import type { UserPreferenceChange } from "./userPreferenceChangeSchema.ts";

const set = (name: string, status = "todo") => ({ name, values: { status } });

describe("UserPreferenceChanges", () => {
  const start = {
    filters: { search: "a" },
    sort: { field: "rank" },
    savedFilters: [set("A"), set("B")],
  };

  const changes: Array<[string, UserPreferenceChange, UserPreferenceChange]> = [
    [
      "a field set twice",
      { set: { filters: { search: "b" } } },
      { set: { filters: { search: "c" } } },
    ],
    ["a field set then removed", { set: { size: 50 } }, { unset: ["size"] }],
    ["a field removed then set", { unset: ["sort"] }, { set: { sort: "x" } }],
    [
      "an entry added then removed",
      { entries: { savedFilters: { set: [set("C")] } } },
      { entries: { savedFilters: { remove: ["C"] } } },
    ],
    [
      "an entry removed then added again",
      { entries: { savedFilters: { remove: ["A"] } } },
      { entries: { savedFilters: { set: [set("A", "done")] } } },
    ],
    [
      "a list removed whole, then added to",
      { unset: ["savedFilters"] },
      { entries: { savedFilters: { set: [set("D")] } } },
    ],
    [
      "a list added to, then replaced",
      { entries: { savedFilters: { set: [set("D")] } } },
      { set: { savedFilters: [set("E")] } },
    ],
  ];

  for (const [title, older, newer] of changes) {
    it(`merges into one change that does the same: ${title}`, ({ expect }) => {
      const oneByOne = UserPreferenceChanges.apply(
        UserPreferenceChanges.apply(start, older),
        newer,
      );
      const merged = UserPreferenceChanges.merge(older, newer);
      expect(UserPreferenceChanges.apply(start, merged!)).toEqual(oneByOne);
    });
  }

  it("names only the entries that were replaced, added or removed", ({
    expect,
  }) => {
    const [a, b, c] = [set("A"), set("B"), set("C")];
    expect(
      UserPreferenceChanges.betweenEntries(
        [a, b, c],
        [a, set("B", "done"), set("D")],
      ),
    ).toEqual({ set: [set("B", "done"), set("D")], remove: ["C"] });
    expect(UserPreferenceChanges.betweenEntries([a, b], [a, b])).toBe(
      undefined,
    );
    // Saved again as it was: another tab may have removed it since.
    expect(UserPreferenceChanges.betweenEntries([a, b], [a, set("B")])).toEqual(
      { set: [set("B")] },
    );
  });
});
