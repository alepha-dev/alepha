import { describe, expect, it } from "vitest";

import { analyticsAxis } from "./analyticsAxis.ts";
import { analyticsHoles } from "./analyticsHoles.ts";
import { analyticsPath } from "./analyticsPath.ts";

const COUNT = { format: "number", rate: false } as const;
const SHARE = { format: "percent", rate: true } as const;

describe("analyticsAxis", () => {
  it("steps a count by whole round numbers from zero", () => {
    expect(analyticsAxis(COUNT, [310, 426]).ticks).toEqual([0, 200, 400, 600]);
    expect(analyticsAxis(COUNT, [1, 3]).ticks).toEqual([0, 1, 2, 3]);
    expect(analyticsAxis(COUNT, [9]).ticks).toEqual([0, 3, 6, 9]);
  });

  it("has a scale when nothing was recorded", () => {
    expect(analyticsAxis(COUNT, [null, null]).ticks).toEqual([0, 1]);
    expect(analyticsAxis(SHARE, []).ticks.length).toBeGreaterThan(1);
  });

  it("reads a percentage near its top against 100%", () => {
    expect(analyticsAxis(SHARE, [0.991, 0.999])).toMatchObject({
      low: 0.95,
      high: 1,
    });
    expect(analyticsAxis(SHARE, [0, 0.9])).toMatchObject({ low: 0, high: 1 });
  });

  it("scales a small percentage, and one above 100%, to its values", () => {
    expect(analyticsAxis(SHARE, [0.021]).high).toBeLessThan(0.05);
    expect(analyticsAxis(SHARE, [1.4]).high).toBeGreaterThanOrEqual(1.4);
  });

  it("goes below zero for a gauge that does", () => {
    const axis = analyticsAxis({ format: "number", rate: true }, [-4, 12]);
    expect(axis.low).toBeLessThanOrEqual(-4);
    expect(axis.high).toBeGreaterThanOrEqual(12);
  });
});

describe("analyticsPath", () => {
  const at = (value: number) => value;

  it("breaks the line on a hole, and keeps a point alone as a dot", () => {
    expect(analyticsPath([1, 2, null, 3, null], at, at)).toBe(
      "M0 1L1 2M3 3L3 3",
    );
    expect(analyticsPath([null, null], at, at)).toBe("");
  });
});

describe("analyticsHoles", () => {
  it("joins the buckets missing in a row", () => {
    expect(analyticsHoles(["a", "b", "c", "d", "e"], ["b", "c", "e"])).toEqual([
      { from: 1, to: 2 },
      { from: 4, to: 4 },
    ]);
  });
});
