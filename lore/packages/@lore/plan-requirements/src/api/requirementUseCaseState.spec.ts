import { describe, expect, it } from "vitest";

import { requirementUseCaseState } from "./requirementUseCaseState.ts";

describe("requirementUseCaseState", () => {
  const passed = { state: "passed", stale: false } as const;

  it("is verified when every criterion passed, stale once the run is", () => {
    expect(requirementUseCaseState(["passed", "passed"], passed)).toBe(
      "verified",
    );
    expect(
      requirementUseCaseState(["passed"], { ...passed, stale: true }),
    ).toBe("stale");
  });

  it("fails on one failure, unless the use case is in development", () => {
    const results = ["passed", "failed"] as const;
    expect(
      requirementUseCaseState([...results], { state: "failed", stale: false }),
    ).toBe("failing");
    expect(
      requirementUseCaseState([...results], {
        state: "in_development",
        stale: false,
      }),
    ).toBe("in_development");
  });

  it("was never run while a criterion has no result", () => {
    expect(requirementUseCaseState(["passed", undefined], passed)).toBe(
      "never_run",
    );
  });
});
