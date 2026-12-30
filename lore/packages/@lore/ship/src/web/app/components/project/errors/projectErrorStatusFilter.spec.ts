import { describe, it } from "vitest";

import { normalizeProjectErrorStatuses } from "./projectErrorStatusFilter.ts";

describe("normalizeProjectErrorStatuses", () => {
  it("drops a choice a browser kept from before #Q5198, and keeps the others", ({
    expect,
  }) => {
    expect(normalizeProjectErrorStatuses(["seenAgain"])).toEqual([]);
    expect(
      normalizeProjectErrorStatuses(["open", "seenAgain", "resolved"]),
    ).toEqual(["open", "resolved"]);
  });
});
