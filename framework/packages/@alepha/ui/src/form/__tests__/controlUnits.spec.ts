import { describe, expect, it } from "vitest";

import { bestUnitStep, formatUnitValue } from "../controlUnits.ts";

describe("controlUnits", () => {
  const tr = (_key: string, options?: { default?: string }) =>
    options?.default ?? "";

  it.each([
    ["ms", 2_592_000_000, "30 days"],
    ["ms", 86_400_000, "1 day"],
    ["ms", 900_000, "15 minutes"],
    ["ms", 5_400_000, "90 minutes"],
    ["ms", 1500, "1500 ms"],
    ["s", 7200, "2 hours"],
    ["s", 90, "90 seconds"],
    ["bytes", 67_108_864, "64 MB"],
    ["bytes", 1_073_741_824, "1 GB"],
    ["bytes", 1000, "1000 bytes"],
  ] as const)("reads %s %d as %s", (unit, value, text) => {
    expect(formatUnitValue(unit, value, tr)).toBe(text);
  });

  it("starts an empty or a zero field on a unit a person would pick", () => {
    expect(bestUnitStep("ms", undefined).id).toBe("minute");
    expect(bestUnitStep("s", 0).id).toBe("minute");
    expect(bestUnitStep("bytes", undefined).id).toBe("mb");
  });
});
