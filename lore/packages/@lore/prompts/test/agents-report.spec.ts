import { hostJobs, type ReportsQuery } from "@lore/core/schemas";
import { CoreTestEntities, createTestProject } from "@lore/core/testing";
import { createTestMachine } from "@lore/core/testing/machines";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LorePromptsApi } from "../src/api/index.ts";
import { ProjectAgentsReportService } from "../src/api/services/ProjectAgentsReportService.ts";

class JobRows {
  public readonly jobs = $repository(hostJobs);
}

describe("ProjectAgentsReportService", () => {
  const minute = 60_000;
  const day = 1440 * minute;

  let alepha: Alepha;
  let rows: JobRows;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePromptsApi);
    alepha.inject(CoreTestEntities);
    rows = alepha.inject(JobRows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const seed = async () => {
    const project = await createTestProject(alepha);
    const now = alepha.inject(DateTimeProvider).nowMillis();
    const iso = (at: number) => new Date(at).toISOString();
    return {
      project,
      iso: (daysAgo: number) => iso(now - daysAgo * day),
      /** A job queued `daysAgo`, that ran `minutes` when given. */
      job: (daysAgo: number, patch: object, minutes?: number) => {
        const at = now - daysAgo * day;
        return rows.jobs.create({
          projectId: project.id,
          kind: "agent",
          status: "succeeded",
          input: { prompt: "work", timeoutSeconds: 60 },
          queuedAt: iso(at),
          ...(minutes === undefined
            ? {}
            : { startedAt: iso(at), endedAt: iso(at + minutes * minute) }),
          ...patch,
        });
      },
      report: (query: ReportsQuery = {}) =>
        alepha.inject(ProjectAgentsReportService).report(project.id, query),
    };
  };

  it("counts results, the run time and the tokens, period against period", async ({
    expect,
  }) => {
    const { job, iso, report } = await seed();
    await job(1, { outputTokens: 100 }, 10);
    await job(2, { status: "timed_out", outputTokens: 50 }, 30);
    await job(3, { status: "cancelled" });
    await job(1, { status: "queued" });
    await job(9, { outputTokens: 40 }, 5);
    await job(1, { kind: "ci", status: "failed" }, 500);

    const data = await report({ from: iso(6), compare: true });

    expect(data.jobs).toMatchObject({ value: 4, previous: 1 });
    // Of the three that ended, one succeeded: the queued one is not counted.
    expect(data.succeeded.value).toBeCloseTo(100 / 3);
    expect(data).toMatchObject({ failed: 1, cancelled: 1 });
    expect(data.runTime.value).toBeCloseTo(20);
    expect(data.runMinutes).toBeCloseTo(40);
    expect(data.tokens).toMatchObject({ value: 150, previous: 40 });
    expect(data.since).toBeUndefined();
  });

  it("starts its lines at the first job, and says since when", async ({
    expect,
  }) => {
    const { job, iso, report } = await seed();
    await job(2, {});

    const data = await report({ from: iso(20), grain: "day" });

    expect(data.since).toBe(iso(2).slice(0, 10));
    expect(data.jobs.series?.[0]).toEqual({ date: data.since, value: 1 });
    expect(data.results.failed).toHaveLength(data.jobs.series!.length);
  });

  it("groups by prompt, machine and who started them, and filters on each", async ({
    expect,
  }) => {
    const { project, job, report } = await seed();
    const machine = await createTestMachine(alepha, {
      slug: "ovh",
      projectId: project.id,
    });
    await job(1, {
      prompt: "land-pull-requests",
      machineId: machine.id,
      cause: { kind: "landing" },
    });
    await job(1, { prompt: "land", cause: { kind: "chain" } });
    await job(1, { prompt: "triage", cause: { kind: "hand" } });
    await job(1, { subjectType: "chat" });

    const { by, options } = await report();

    const keys = (list: Array<{ key: string; jobs: number }>) =>
      Object.fromEntries(list.map((row) => [row.key, row.jobs]));
    expect(keys(by.prompt)).toEqual({ land: 2, triage: 1, chat: 1 });
    expect(keys(by.machine)).toEqual({ ovh: 1, "": 3 });
    expect(keys(by.startedBy)).toEqual({
      landing: 1,
      job: 1,
      member: 1,
      chat: 1,
    });

    const filtered = await report({ prompt: "land", machine: "ovh" });
    expect(filtered.jobs.value).toBe(1);
    // The options stay whole: a filter does not hide the others' values.
    expect(filtered.options).toEqual(options);
    expect((await report({ startedBy: "member" })).jobs.value).toBe(1);
    expect((await report({ result: "failed" })).jobs.value).toBe(0);
  });

  it("lists the last failed jobs with the first line of why", async ({
    expect,
  }) => {
    const { job, report } = await seed();
    await job(3, { status: "failed", prompt: "triage", reason: "old" });
    const last = await job(1, {
      status: "failed",
      prompt: "land",
      reason: "Verify is red\nat step 4",
    });
    await job(1, { reason: "fine" });

    const { failures } = await report();

    expect(failures.map((row) => row.reason)).toEqual(["Verify is red", "old"]);
    expect(failures[0]).toMatchObject({ id: last.id, prompt: "land" });
  });
});
