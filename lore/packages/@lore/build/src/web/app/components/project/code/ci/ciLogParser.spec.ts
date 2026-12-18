import { describe, it } from "vitest";

import { formatCiDuration, parseCiStepLogs } from "./ciLogParser.ts";

describe("ciLogParser (#Q5508)", () => {
  it("parses ::group:: and ::endgroup:: markers into collapsible step blocks", ({
    expect,
  }) => {
    const stdout = [
      "Preparing workspace...",
      "::group::0:Install",
      "yarn install",
      "Done in 1.2s",
      "::endgroup::0:0:1200",
      "::group::1:Test",
      "Running tests...",
      "FAIL src/foo.spec.ts",
      "::endgroup::1:1:450",
      "::group::2:Cleanup",
      "still running...",
      "",
    ].join("\n");

    const parsed = parseCiStepLogs(stdout);
    expect(parsed.preamble).toEqual(["Preparing workspace..."]);
    expect(parsed.steps).toHaveLength(3);
    expect(parsed.steps[0]).toEqual({
      index: 0,
      name: "Install",
      lines: ["yarn install", "Done in 1.2s"],
      status: "succeeded",
      exitCode: 0,
      durationMs: 1200,
    });
    expect(parsed.steps[1]).toEqual({
      index: 1,
      name: "Test",
      lines: ["Running tests...", "FAIL src/foo.spec.ts"],
      status: "failed",
      exitCode: 1,
      durationMs: 450,
    });
    expect(parsed.steps[2]).toEqual({
      index: 2,
      name: "Cleanup",
      lines: ["still running..."],
      status: "running",
      exitCode: null,
      durationMs: null,
    });
  });

  it("formats durations cleanly", ({ expect }) => {
    expect(formatCiDuration(null)).toBe("—");
    expect(formatCiDuration(350)).toBe("350ms");
    expect(formatCiDuration(4200)).toBe("4.2s");
    expect(formatCiDuration(135000)).toBe("2m 15s");
  });
});
