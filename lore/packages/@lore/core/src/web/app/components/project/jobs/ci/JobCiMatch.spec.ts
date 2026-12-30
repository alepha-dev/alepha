import { describe, it } from "vitest";

import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import type { JobChildCardStep } from "../../../../registries/JobChildCardRegistry.ts";
import { JobCiMatch } from "./JobCiMatch.ts";

const run = (id: string, over: Partial<JobCiRun> = {}): JobCiRun => ({
  ci: "github",
  id,
  jobId: "job",
  name: "Release",
  ref: "main",
  status: "running",
  requestedAt: "2026-12-30T10:00:00.000Z",
  jobs: [],
  ...over,
});

const step = (
  id: string,
  name: string,
  over: Partial<JobChildCardStep> = {},
): JobChildCardStep => ({ id, name, state: "done", ...over });

const read = (runs: JobCiRun[], steps: JobChildCardStep[]) => {
  const { byStep, rest } = JobCiMatch.match(runs, steps);
  return {
    byStep: Object.fromEntries(
      [...byStep].map(([key, items]) => [key, items.map((it) => it.id)]),
    ),
    rest: rest.map((it) => it.id),
  };
};

describe("JobCiMatch (#Q6573)", () => {
  it("knows the tools and the commands that start a run, and on which CI", ({
    expect,
  }) => {
    const ci = (name: string, detail?: string) =>
      JobCiMatch.ciOf(step("a", name, detail ? { detail } : {}));
    expect(ci("workflow_run")).toBe("github");
    expect(ci("mcp__lore__workflow_run")).toBe("github");
    expect(ci("mcp__lore__ci_dispatch")).toBe("lore");
    expect(ci("lore:ci_rerun")).toBe("lore");
    expect(ci("Bash", "cd app && lore ci dispatch release")).toBe("lore");
    expect(ci("Bash", "lore workflow run release.yml")).toBe("github");
    expect(ci("mcp__lore__ci_run_get")).toBeUndefined();
    expect(ci("mcp__lore__workflow_list")).toBeUndefined();
    expect(ci("Bash", "lore ci list")).toBeUndefined();
  });

  it("puts a run under the step that names it, whatever the order", ({
    expect,
  }) => {
    expect(
      read(
        [
          run("run-1", { requestedAt: "2026-12-30T10:00:00.000Z" }),
          run("run-2", { requestedAt: "2026-12-30T10:05:00.000Z" }),
          run("run-3", { ci: "lore", number: 14 }),
        ],
        [
          step("first", "workflow_run", { result: '{"id":"run-2"}' }),
          step("second", "ci_dispatch", { result: '{"runNumber": 14}' }),
          step("third", "workflow_run"),
        ],
      ),
    ).toEqual({
      byStep: { first: ["run-2"], second: ["run-3"], third: ["run-1"] },
      rest: [],
    });
  });

  it("never puts #1 under a step that says #14, nor a run under the other CI's step", ({
    expect,
  }) => {
    expect(
      read(
        [
          run("run-1", { ci: "lore", number: 1, name: "Lint" }),
          run("run-14", { ci: "lore", number: 14, name: "Verify" }),
          run("run-gh"),
        ],
        [step("s", "ci_dispatch", { result: "Started run #14" })],
      ),
    ).toEqual({ byStep: { s: ["run-14"] }, rest: ["run-1", "run-gh"] });
  });

  it("leaves a refused call without a card", ({ expect }) => {
    expect(
      read(
        [run("a")],
        [
          step("refused", "workflow_run", { state: "denied" }),
          step("broken", "workflow_run", { state: "failed" }),
          step("fine", "workflow_run"),
        ],
      ),
    ).toEqual({ byStep: { fine: ["a"] }, rest: [] });
  });
});
