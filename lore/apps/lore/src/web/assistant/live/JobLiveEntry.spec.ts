import type { ChatMessageResource } from "@lore/chat/schemas";
import { JobLiveView } from "@lore/core/web";
import { describe, it } from "vitest";

import { JobLiveEntry } from "./JobLiveEntry.ts";

/**
 * What the lists say of a running job (#Q6544).
 */
describe("JobLiveEntry (#Q6544)", () => {
  const start = Date.parse("2026-12-30T10:00:00.000Z");
  const message = (
    status: "running" | "done",
    filesDone = 43,
    failed = 0,
  ): ChatMessageResource =>
    ({
      roomId: "room",
      agentRun: {
        status,
        jobId: "job",
        mentionerId: "m",
        tools: [
          {
            name: "Bash",
            state: "running",
            card: {
              type: "shell",
              command: "yarn v",
              outputTail: [],
              outputLines: 0,
              run: {
                checks: [
                  {
                    run: "v1",
                    command: "alepha verify",
                    state: "running",
                    startedAt: new Date(start).toISOString(),
                    steps: [
                      {
                        name: "yarn test",
                        state: "running",
                        startedAt: new Date(start).toISOString(),
                        tests: {
                          shards: [
                            {
                              run: "w1",
                              state: "running",
                              startedAt: new Date(start).toISOString(),
                              files: 100,
                              filesDone,
                              filesFailed: 0,
                              passed: 9,
                              failed,
                              skipped: 0,
                            },
                          ],
                          failures: [],
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
    }) as unknown as ChatMessageResource;

  it("reads the step a job is at, and forgets it once it ended", ({
    expect,
  }) => {
    const entries = JobLiveEntry.merge({}, message("running"), start);
    expect(
      JobLiveView.of(entries, { status: "running", jobId: "job" }, start),
    ).toEqual({ tone: "live", step: "test", percent: 43, progress: 43 });
    // The same thing a moment later is not worth a render.
    expect(JobLiveEntry.merge(entries, message("running"), start + 2_000)).toBe(
      entries,
    );
    const red = JobLiveEntry.merge(entries, message("running", 44, 1), start);
    expect(
      JobLiveView.of(red, { status: "running", roomId: "room" }, start)?.tone,
    ).toBe("bad");
    expect(JobLiveEntry.merge(red, message("done"), start)).toEqual({});
  });

  it("says a job is silent instead, unless it was just seen moving", ({
    expect,
  }) => {
    const entries = JobLiveEntry.merge({}, message("running"), start);
    const ref = {
      status: "running",
      roomId: "room",
      lastEventAt: new Date(start).toISOString(),
    };
    const later = start + 17 * 60_000 + 20_000;
    expect(JobLiveView.of(entries, ref, later)).toEqual({
      tone: "warn",
      silent: "17m",
    });
    const seen = JobLiveEntry.merge(entries, message("running", 50), later);
    expect(JobLiveView.of(seen, ref, later)?.tone).toBe("live");
  });
});
