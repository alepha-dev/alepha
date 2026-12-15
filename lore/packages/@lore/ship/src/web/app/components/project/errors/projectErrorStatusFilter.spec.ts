import { describe, it } from "vitest";

import { matchesProjectErrorStatus } from "./projectErrorStatusFilter.ts";

const open = { status: "open" };
const resolved = { status: "resolved" };
const forwarded = { status: "quest:12" };
const all = [open, resolved, forwarded];

/**
 * The inbox's Status filter: each choice alone, both, none, and a choice a
 * browser kept from before #Q5198.
 */
describe("matchesProjectErrorStatus", () => {
  const kept = (choices: string[]) =>
    all.filter((error) => matchesProjectErrorStatus(error, choices));

  it("keeps every error when nothing is picked, the forwarded ones included", ({
    expect,
  }) => {
    expect(kept([])).toEqual(all);
  });

  it("narrows to one choice, or to either of two", ({ expect }) => {
    expect(kept(["open"])).toEqual([open]);
    expect(kept(["resolved"])).toEqual([resolved]);
    expect(kept(["open", "resolved"])).toEqual([open, resolved]);
  });

  it("drops a persisted choice it no longer offers, rather than emptying the table", ({
    expect,
  }) => {
    expect(kept(["seenAgain"])).toEqual(all);
    expect(kept(["open", "seenAgain"])).toEqual([open]);
  });
});
