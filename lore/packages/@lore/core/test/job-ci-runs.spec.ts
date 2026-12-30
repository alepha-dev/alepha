import { describe, it } from "vitest";

import { JobCiRuns } from "../src/api/schemas/JobCiRuns.ts";
import type { JobCiJob, JobCiRun } from "../src/api/schemas/jobCiRunSchema.ts";

const job = (
  name: string,
  state: JobCiJob["state"],
  over: Partial<JobCiJob> = {},
): JobCiJob => ({ id: name, name, state, steps: [], ...over });

const run = (over: Partial<JobCiRun> = {}): JobCiRun => ({
  ci: "github",
  id: "run",
  jobId: "job",
  name: "Release",
  ref: "main",
  status: "running",
  requestedAt: "2026-12-30T09:59:55.000Z",
  startedAt: "2026-12-30T10:00:00.000Z",
  jobs: [],
  ...over,
});

const NOW = Date.parse("2026-12-30T10:01:00.000Z");

describe("JobCiRuns (#Q6571)", () => {
  it("counts the only job by its steps and tasks, several jobs by themselves", ({
    expect,
  }) => {
    const steps: JobCiJob["steps"] = [
      { name: "Install", state: "passed" },
      {
        name: "Build",
        state: "running",
        tasks: [
          { name: "client", state: "passed" },
          { name: "server", state: "running" },
        ],
      },
      { name: "Push", state: "pending" },
    ];
    const one = run({ jobs: [job("release", "running", { steps })] });
    expect(JobCiRuns.counts(one)).toEqual({
      total: 4,
      ended: 2,
      failed: 0,
      running: 1,
    });
    expect(JobCiRuns.current(one)).toBe("server");
    const many = run({
      jobs: [job("a", "failed"), job("b", "skipped"), job("c", "running")],
    });
    expect(JobCiRuns.counts(many)).toEqual({
      total: 3,
      ended: 2,
      failed: 1,
      running: 1,
    });
    expect(JobCiRuns.current(many)).toBeUndefined();
    expect(JobCiRuns.failed(many)).toBe(true);
  });

  it("tells how far it is by its usual time, never done before it is, else by what ended", ({
    expect,
  }) => {
    expect(JobCiRuns.progress(run({ usualMs: 120_000 }), NOW)).toBe(0.5);
    expect(JobCiRuns.leftMs(run({ usualMs: 120_000 }), NOW)).toBe(60_000);
    expect(JobCiRuns.progress(run({ usualMs: 30_000 }), NOW)).toBe(0.96);
    expect(JobCiRuns.leftMs(run({ usualMs: 30_000 }), NOW)).toBeUndefined();
    expect(
      JobCiRuns.progress(
        run({ jobs: [job("a", "passed"), job("b", "running")] }),
        NOW,
      ),
    ).toBe(0.5);
    expect(JobCiRuns.progress(run({ status: "queued" }), NOW)).toBeUndefined();
    expect(JobCiRuns.progress(run({ status: "passed" }), NOW)).toBe(1);
  });

  it("groups a matrix, and leaves a name in brackets nobody shares", ({
    expect,
  }) => {
    const groups = JobCiRuns.groups([
      job("test (1)", "passed"),
      job("gate (docs)", "pending"),
      job("test (2)", "pending"),
    ]);
    expect(groups.map((it) => [it.name, it.state, it.jobs.length])).toEqual([
      ["test", "running", 2],
      ["gate (docs)", "pending", 1],
    ]);
  });

  it("names a switch that is on and drops one that is off", ({ expect }) => {
    expect(
      JobCiRuns.inputs({ dry_run: true, force: "false", bump: "minor" }),
    ).toEqual(["dry_run", "minor"]);
  });
});
