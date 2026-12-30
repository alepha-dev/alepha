import { describe, expect, it } from "bun:test";

import { planLatest } from "../scripts/latest-version.ts";

describe("the version of a push's build (#Q6579)", () => {
  it("is the next patch, numbered by the commits since the release", () => {
    expect(planLatest("1.8.0-42-g2fe3123b9e", undefined)).toMatchObject({
      version: "1.8.1-latest.42",
      publish: true,
    });
    expect(planLatest("1.9.3-1-g2fe3123b9e", "1.8.1-latest.90")).toMatchObject({
      version: "1.9.4-latest.1",
      publish: true,
    });
  });

  it("publishes nothing at a release's own commit", () => {
    expect(planLatest("1.9.0-0-g2fe3123b9e", "1.8.1-latest.90")).toEqual({
      version: "",
      publish: false,
      reason: "1.9.0 is this very commit: the release is the build",
    });
  });

  it("never moves npm's tag back, nor publishes the same build twice", () => {
    for (const published of [
      "1.8.1-latest.42",
      "1.8.1-latest.100",
      "1.9.1-latest.1",
    ]) {
      expect(planLatest("1.8.0-42-g2fe3123b9e", published)).toMatchObject({
        publish: false,
      });
    }
    // By number, not as text: 9 is before 10.
    expect(planLatest("1.8.0-10-g2fe3123b9e", "1.8.1-latest.9").publish).toBe(
      true,
    );
  });

  it("fails on what names no build", () => {
    expect(() => planLatest("", undefined)).toThrow("names no build");
    expect(() => planLatest("1.8.0-4-g2fe3123b9e", "canary")).toThrow(
      "cannot be compared",
    );
  });
});
