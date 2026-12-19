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

  it("parses nested ::substep:: markers inside a ::group:: block (#Q5708)", ({
    expect,
  }) => {
    const stdout = [
      "::group::0:Verify",
      "::substep::start:alepha lint",
      "Starting 'alepha lint' ...",
      "Finished 'alepha lint' after 0.4s",
      "::substep::end:0:412",
      "::substep::start:alepha test",
      "Starting 'alepha test' ...",
      "FAIL src/foo.spec.ts",
      "::substep::end:1:920",
      "Total time: 1.3s",
      "::endgroup::0:1:1350",
      "",
    ].join("\n");

    const parsed = parseCiStepLogs(stdout);
    expect(parsed.steps).toHaveLength(1);
    expect(parsed.steps[0]?.lines).toEqual(["Total time: 1.3s"]);
    expect(parsed.steps[0]?.subSteps).toEqual([
      {
        index: 0,
        name: "alepha lint",
        lines: [
          "Starting 'alepha lint' ...",
          "Finished 'alepha lint' after 0.4s",
        ],
        status: "succeeded",
        exitCode: 0,
        durationMs: 412,
      },
      {
        index: 1,
        name: "alepha test",
        lines: ["Starting 'alepha test' ...", "FAIL src/foo.spec.ts"],
        status: "failed",
        exitCode: 1,
        durationMs: 920,
      },
    ]);
  });

  it("formats durations cleanly", ({ expect }) => {
    expect(formatCiDuration(null)).toBe("—");
    expect(formatCiDuration(350)).toBe("350ms");
    expect(formatCiDuration(4200)).toBe("4.2s");
    expect(formatCiDuration(135000)).toBe("2m 15s");
  });
});
