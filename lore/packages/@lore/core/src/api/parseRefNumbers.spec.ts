import { describe, it } from "vitest";

import { MAX_REF_NUMBER, parseRefNumbers } from "./parseRefNumbers.ts";

describe("parseRefNumbers", () => {
  it("keeps the numbers an integer column can hold, once each", ({
    expect,
  }) => {
    expect(
      parseRefNumbers(`3,12,12,x,0,-1,1.5,${MAX_REF_NUMBER},99999999999`),
    ).toEqual([3, 12, MAX_REF_NUMBER]);
  });

  it("names none for an empty query", ({ expect }) => {
    expect(parseRefNumbers("")).toBeUndefined();
    expect(parseRefNumbers(undefined)).toBeUndefined();
  });
});
