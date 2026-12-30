import { describe, it } from "vitest";

import type { JobCiRun } from "../../../api/schemas/jobCiRunSchema.ts";
import { JobLiveView } from "./JobLiveView.ts";

const NOW = Date.parse("2026-12-30T10:01:00.000Z");

const run = (over: Partial<JobCiRun> = {}): JobCiRun => ({
  ci: "github",
  id: "run",
  jobId: "job-1",
  name: "Release (dry run)",
  ref: "main",
  status: "running",
  requestedAt: "2026-12-30T10:00:00.000Z",
  startedAt: "2026-12-30T10:00:00.000Z",
  usualMs: 120_000,
  jobs: [
    {
      id: "1",
      name: "release",
      state: "running",
      steps: [
        { name: "Set up", state: "passed" },
        { name: "Build", state: "running" },
      ],
    },
  ],
  ...over,
});

const entry = {
  jobId: "job-1",
  running: false,
  failed: false,
  at: NOW,
};

/**
 * What a list says of a job that waits on CI (#Q6574).
 */
describe("JobLiveView, of a job that waits on a CI run", () => {
  const ref = { status: "running" as const, jobId: "job-1" };

  it("says the run and how much of it ended", ({ expect }) => {
    expect(JobLiveView.of({}, ref, NOW, [run()])).toEqual({
      tone: "live",
      step: "release",
      count: "1/2",
      progress: 50,
    });
    expect(
      JobLiveView.of({}, ref, NOW, [run({ status: "queued", jobs: [] })]),
    ).toEqual({ tone: "live", step: "release" });
  });

  it("finds the job of a session by its last answer", ({ expect }) => {
    expect(
      JobLiveView.of(
        { room: entry },
        { status: "running", roomId: "room" },
        NOW,
        [run()],
      )?.count,
    ).toBe("1/2");
  });

  it("says nothing of another job's run, nor of one that ended", ({
    expect,
  }) => {
    expect(
      JobLiveView.of({}, ref, NOW, [
        run({ jobId: "job-2" }),
        run({ status: "passed" }),
      ]),
    ).toBeUndefined();
  });

  it("says the check the job runs itself first", ({ expect }) => {
    expect(
      JobLiveView.of(
        { room: { ...entry, running: true, step: "test", percent: 43 } },
        ref,
        NOW,
        [run()],
      ),
    ).toEqual({ tone: "live", step: "test", percent: 43 });
  });
});
