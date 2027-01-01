import { PromptController } from "@lore/prompts/api";
import { ApiKeyController } from "alepha/api/keys";
import {
  AlephaBucket,
  FileStorageProvider,
  MemoryFileStorageProvider,
} from "alepha/bucket";
import { OrmRuntimeRules } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";
import { StatementCounter } from "./fixtures/StatementCounter.ts";

/**
 * What cancelling a job that never started costs (#Q6703): one `job_cancel`
 * ran 79 queries, the archive of a log nobody wrote among them. The jobs are
 * prompt runs that change code, so each has a session room, and its end asks
 * whether a branch waits to land.
 */
describe("job_cancel on a job that never started", () => {
  const LIMIT = 45;
  /**
   * What starting the next job adds when it waits in the shared queue
   * (#Q6751, #E274): the project's machines are read to choose one.
   */
  const PLACEMENT = 7;
  /**
   * Whether an exclusive CI job holds a machine's write lane (#Q6816): read to
   * choose the machine, then again under its lock as the next job starts.
   */
  const HOLD = 2;
  let w: AutomationWorld;
  let token: string;

  beforeEach(async () => {
    w = await automationWorld(
      { APP_SECRET: "test-secret-for-the-job-cancel-spec-0123456789" },
      (alepha) => {
        alepha.with({ provide: OrmRuntimeRules, use: StatementCounter });
        alepha.with({
          provide: FileStorageProvider,
          use: MemoryFileStorageProvider,
        });
        alepha.with(AlephaBucket);
      },
    );
    await w.repos.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/api",
    });
    await w.repos.repositories.create({
      projectId: w.projectId,
      installationId: 7,
      repositoryId: 101,
      owner: "acme",
      name: "api",
      fullPath: "acme/api",
      defaultBranch: "main",
      connectedAt: new Date().toISOString(),
    });
    for (const name of ["first", "second", "third"]) {
      await w.controller.createPrompt.run(
        {
          params: { projectId: w.projectId },
          body: { name, title: name, text: `Do ${name}.`, source: "write" },
        },
        { user: w.owner },
      );
    }
    token = (
      await w.alepha
        .inject(ApiKeyController)
        .createApiKey.fetch({ body: { name: "mcp" } }, { user: w.owner })
    ).data.token;
  });

  afterEach(async () => {
    await w.stop();
  });

  const run = async (name: string) => {
    const started = await w.alepha.inject(PromptController).runPrompt.run(
      {
        params: { projectId: w.projectId, name },
        body: {},
      },
      { user: w.owner },
    );
    return { jobId: started.jobId!, roomId: started.roomId! };
  };

  const jobOf = (id: string) => w.repos.jobs.getById(id);

  /**
   * Cancels through the MCP tool; answers the statements the call ran, its
   * sign-in included, by shape.
   */
  const cancel = async (id: string) => {
    const counter = w.alepha.inject(StatementCounter);
    counter.reset();
    const answer = await w.mcp(token, "job_cancel", { id });
    const routes = ["/mcp", "/mcp/tools/job_cancel"];
    return {
      job: JSON.parse(answer.result?.content?.[0]?.text ?? "{}") as {
        status?: string;
        sessionRoomId?: string;
      },
      count: routes.reduce((sum, it) => sum + counter.count(it), 0),
      shapes: routes.flatMap((it) => Object.keys(counter.shapes(it))),
    };
  };

  const endedOf = async (id: string) => {
    const events = await w.repos.events.findMany({
      where: { name: { eq: "agent.job.cancelled" }, jobId: { eq: id } },
    });
    return events.length;
  };

  it("runs few queries on a queued one, stores no log and closes its session", async ({
    expect,
  }) => {
    const running = await run("first");
    const queued = await run("second");
    expect((await jobOf(queued.jobId)).status).toBe("queued");

    const done = await cancel(queued.jobId);

    expect(done.job.status).toBe("cancelled");
    expect(done.job.sessionRoomId).toBe(queued.roomId);
    expect(done.count, JSON.stringify(done.shapes)).toBeLessThanOrEqual(LIMIT);
    expect(done.shapes.filter((it) => /host_job_logs|files/.test(it))).toEqual(
      [],
    );
    const row = await jobOf(queued.jobId);
    expect(row.logFileId).toBeUndefined();
    expect(row.logBytes).toBe(0);
    expect(row.startedAt).toBeUndefined();
    const room = await w.repos.chatRooms.getById(queued.roomId);
    expect(room.pinnedAt).toBeUndefined();
    const [answer] = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: queued.roomId }, agent: { isNotNull: true } },
    });
    expect(answer!.agentRun?.status).toBe("failed");
    expect(answer!.body).toContain("Cancelled before it started");
    expect(await endedOf(queued.jobId)).toBe(1);
    expect((await jobOf(running.jobId)).status).toBe("running");
  });

  it("runs few queries on one its machine has not picked up, and starts the next", async ({
    expect,
  }) => {
    const sent = await run("first");
    const next = await run("second");
    expect(await jobOf(sent.jobId)).toMatchObject({
      status: "running",
      commandId: expect.any(String),
    });

    const done = await cancel(sent.jobId);

    expect(done.job.status).toBe("cancelled");
    expect(done.count, JSON.stringify(done.shapes)).toBeLessThanOrEqual(
      LIMIT + PLACEMENT + HOLD,
    );
    expect(done.shapes.filter((it) => /host_job_logs|files/.test(it))).toEqual(
      [],
    );
    expect((await jobOf(sent.jobId)).logFileId).toBeUndefined();
    expect(await endedOf(sent.jobId)).toBe(1);
    expect((await jobOf(next.jobId)).status).toBe("running");
  });

  it("revokes the key of one its machine read and never ran", async ({
    expect,
  }) => {
    const sent = await run("first");
    await w.keyOf(sent.jobId);
    const open = () =>
      w.repos.jobKeys.count({
        jobId: { eq: sent.jobId },
        revokedAt: { isNull: true },
      });
    expect(await open()).toBe(1);

    await cancel(sent.jobId);

    expect((await jobOf(sent.jobId)).status).toBe("cancelled");
    expect(await open()).toBe(0);
  });

  it("keeps the log of a job queued again after its pull failed", async ({
    expect,
  }) => {
    await run("first");
    const queued = await run("second");
    await w.repos.jobs.updateById(queued.jobId, {
      reason: "Queued again, its first pull failed: no answer",
    });
    await w.repos.logs.create({
      jobId: queued.jobId,
      stream: "stderr",
      offset: 0,
      data: "bay: the job could not be read\n",
    });

    await cancel(queued.jobId);

    const row = await jobOf(queued.jobId);
    expect(row.logFileId).toEqual(expect.any(String));
    expect(row.logBytes).toBeGreaterThan(0);
    expect(await w.repos.logs.count({ jobId: { eq: queued.jobId } })).toBe(0);
  });
});
