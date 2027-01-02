import {
  HostJobService,
  MachineCommandService,
  MachineService,
} from "@lore/core/api";
import { MACHINE_WS_PATH, type MachineApi } from "@lore/core/machine";
import {
  hostJobLogs,
  hostJobs,
  machineCommands,
  machineInventories,
  machines,
  projects,
} from "@lore/core/schemas";
import { ReadCounter } from "@lore/core/testing";
import { LoreShipApi } from "@lore/ship/api";
import { createTestProject, DeployTestEntities } from "@lore/ship/testing";
import { AbortedError, Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import {
  AlephaServerLinks,
  AlephaServerLinksClient,
  LinkProvider,
} from "alepha/server/links";
import { afterEach, describe, it } from "vitest";
import WebSocket from "ws";

/**
 * An agent job over the machine link, end to end, as the TypeScript Bay
 * drives it (#Q4968): the machine enrols and reports its runners over
 * `/ws/machines`, is sent the `job-run`, pulls the job's spec, streams its
 * `log` frames, is sent a `job-message` or a `job-cancel` naming that
 * command, uploads `outcome.json` and acks.
 */
class Repos {
  machines = $repository(machines);
  jobs = $repository(hostJobs);
  logs = $repository(hostJobLogs);
  commands = $repository(machineCommands);
  inventories = $repository(machineInventories);
  projects = $repository(projects);
}

type Frame = Record<string, any>;

const started: Alepha[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) {
    ws.close();
  }
  for (const alepha of started.splice(0)) {
    await alepha.stop().catch(() => {});
  }
});

/** Polls until `read` answers something truthy. */
const until = async <T>(
  what: string,
  read: () => T | Promise<T>,
): Promise<NonNullable<T>> => {
  const deadline = Date.now() + 3_000;
  for (;;) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/** A Lore, and one machine enrolled, linked and running agent jobs. */
const setup = async () => {
  const lore = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  lore.with(AlephaOrm);
  lore.with(AlephaServer);
  lore.with(AlephaServerLinks);
  lore.with(AlephaSecurity);
  lore.with(AlephaEmail);
  lore.with(AlephaApiUsers);
  lore.with(LoreShipApi);
  lore.with(ReadCounter);
  lore.inject(DeployTestEntities);
  const repos = lore.inject(Repos);
  const reads = lore.inject(ReadCounter);
  await lore.start();
  started.push(lore);

  const bay = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
    AlephaServerLinksClient,
  );
  await bay.start();
  started.push(bay);

  const hostname = lore.inject(ServerProvider).hostname;
  const project = await createTestProject(lore);
  const created = await lore.inject(MachineService).create({
    projectId: project.id,
    slug: "box",
  });
  const client = (token: string) =>
    bay.inject(LinkProvider).client<MachineApi>({
      hostname,
      authorization: `Bearer ${token}`,
    });
  const { machineId, token } = await client(
    created.enrolmentToken,
  ).machineEnrol({
    body: { version: "0.37.0", platform: "linux", arch: "x64" },
  });

  const frames: Frame[] = [];
  const ws = new WebSocket(
    hostname.replace("http://", "ws://") + MACHINE_WS_PATH,
    { headers: { authorization: `Bearer ${token}` } },
  );
  sockets.push(ws);
  ws.on("message", (data: Buffer) => {
    frames.push(JSON.parse(data.toString("utf8")));
  });
  await new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });
  const send = (frame: Frame) => ws.send(JSON.stringify(frame));
  const received = (what: string, match: (frame: Frame) => boolean) =>
    until(what, () => frames.find(match));

  send({
    type: "hello",
    version: "0.37.0",
    platform: "linux",
    arch: "x64",
    modules: ["runners"],
    configRevision: 0,
  });
  await received("welcome", (f) => f.type === "welcome");
  send({
    type: "inventory",
    at: new Date().toISOString(),
    data: {
      runners: {
        user: "bay-jobs",
        asSelf: false,
        running: [],
        lanes: { write: 1, read: 1, chat: 1 },
        tools: [
          {
            kind: "agent",
            name: "claude",
            found: true,
            signedIn: true,
            messages: true,
          },
        ],
      },
    },
  });
  const jobs = lore.inject(HostJobService);
  await until("the runners report", () => jobs.runnersOf(machineId));

  const start = () =>
    jobs.start({
      projectId: project.id,
      machineId,
      kind: "agent",
      input: {
        workspace: "triage",
        prompt: "Triage the inbox.",
        timeoutSeconds: 900,
        hostLogin: true,
      },
    });
  const jobRow = (id: string) =>
    repos.jobs.getOne({ where: { id: { eq: id } } });
  const commandRow = (id: string) =>
    repos.commands.getOne({ where: { id: { eq: id } } });

  return {
    lore,
    repos,
    reads,
    jobs,
    project,
    machineId,
    api: client(token),
    send,
    received,
    start,
    jobRow,
    commandRow,
  };
};

type Ctx = Awaited<ReturnType<typeof setup>>;

/** The `job-run` of a job, as the machine received it. */
const jobRunOf = (ctx: Ctx, jobId: string) =>
  ctx.received(
    "the job-run frame",
    (f) =>
      f.type === "command" && f.kind === "job-run" && f.payload.jobId === jobId,
  );

const outcomeFile = (outcome: Frame) =>
  new File([JSON.stringify(outcome)], "outcome.json", {
    type: "application/json",
  });

describe("an agent job over the machine link", () => {
  it("is sent as a job-run, keeps the socket's log frames, and takes its row from outcome.json once acked", async ({
    expect,
  }) => {
    const ctx = await setup();
    const job = await ctx.start();
    const run = await jobRunOf(ctx, job.id);
    expect(run.id).toBe((await ctx.jobRow(job.id)).commandId);
    ctx.send({ type: "ack", id: run.id, status: "running" });
    await until("the start", async () => (await ctx.jobRow(job.id)).startedAt);

    ctx.send({
      type: "log",
      id: run.id,
      stream: "stdout",
      offset: 0,
      data: "one\n",
    });
    ctx.send({
      type: "log",
      id: run.id,
      stream: "stderr",
      offset: 0,
      data: "warn\n",
    });
    const rows = await until("both log rows", async () => {
      const found = await ctx.repos.logs.findMany({
        where: { jobId: { eq: job.id } },
        orderBy: [{ column: "stream", direction: "asc" }],
      });
      return found.length === 2 ? found : undefined;
    });
    expect(rows.map((row) => [row.stream, row.offset, row.data])).toEqual([
      ["stderr", 0, "warn\n"],
      ["stdout", 0, "one\n"],
    ]);

    await ctx.jobs.poke(job.id, "Read the state yourself.");
    const message = await ctx.received(
      "the job-message frame",
      (f) => f.type === "command" && f.kind === "job-message",
    );
    expect(message.payload).toMatchObject({
      jobCommandId: run.id,
      message: "Read the state yourself.",
    });
    ctx.send({ type: "ack", id: message.id, status: "done" });

    await ctx.api.machineResult({
      params: { id: run.id },
      body: {
        file: outcomeFile({
          status: "done",
          exitCode: 0,
          result: "Triaged three reports.",
          totals: {
            turns: 3,
            inputTokens: 1_000,
            outputTokens: 200,
            costUsd: 0.05,
          },
        }),
      },
    });
    // The upload alone closes nothing.
    expect((await ctx.jobRow(job.id)).status).toBe("running");

    ctx.send({ type: "ack", id: run.id, status: "done" });
    const ended = await until("the end", async () => {
      const row = await ctx.jobRow(job.id);
      return row.status === "succeeded" && row.logFileId ? row : undefined;
    });
    expect(ended).toMatchObject({
      exitCode: 0,
      result: "Triaged three reports.",
      turns: 3,
      inputTokens: 1_000,
      outputTokens: 200,
      costUsd: 0.05,
    });
    expect((await ctx.commandRow(run.id)).status).toBe("done");
    expect((await ctx.jobs.readLog(job.id)).stdout).toBe("one\n");
  });

  it("keeps killedBy memory from the terminal ack, and from outcome.json when the ack has none (#Q5280)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const reason =
      "the job went over its memory cap of 2 GB (runners:memoryMax) and the kernel killed it";

    // The ack carries it.
    const first = await ctx.start();
    const firstRun = await jobRunOf(ctx, first.id);
    ctx.send({
      type: "ack",
      id: firstRun.id,
      status: "failed",
      reason,
      killedBy: "memory",
    });
    const killed = await until("the first end", async () => {
      const row = await ctx.jobRow(first.id);
      return row.status === "failed" ? row : undefined;
    });
    expect(killed.killedBy).toBe("memory");
    expect(killed.reason).toBe(reason);

    // Only the outcome carries it: the sweep's path, or an older ack.
    const second = await ctx.start();
    const secondRun = await jobRunOf(ctx, second.id);
    await ctx.api.machineResult({
      params: { id: secondRun.id },
      body: {
        file: outcomeFile({ status: "failed", reason, killedBy: "memory" }),
      },
    });
    ctx.send({ type: "ack", id: secondRun.id, status: "failed", reason });
    const fromOutcome = await until("the second end", async () => {
      const row = await ctx.jobRow(second.id);
      return row.status === "failed" ? row : undefined;
    });
    expect(fromOutcome.killedBy).toBe("memory");

    // Any other failure has none, whatever its reason says.
    const third = await ctx.start();
    const thirdRun = await jobRunOf(ctx, third.id);
    ctx.send({ type: "ack", id: thirdRun.id, status: "failed", reason });
    const other = await until("the third end", async () => {
      const row = await ctx.jobRow(third.id);
      return row.status === "failed" ? row : undefined;
    });
    expect(other.killedBy).toBeUndefined();
  });

  it("offers a job the old Bay refused busy during its handoff again as soon as the new Bay says hello, not after the sweep's wait (#Q5313)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const job = await ctx.start();
    const run = await jobRunOf(ctx, job.id);
    // Dispatched just before the upgrade: the frozen Ledger refuses it.
    ctx.send({
      type: "ack",
      id: run.id,
      status: "failed",
      step: "busy",
      reason: "this bay is upgrading: it takes no new job until it is back",
    });
    const busy = await until("the busy refusal", async () => {
      const row = await ctx.jobRow(job.id);
      return row.busyAt ? row : undefined;
    });
    expect(busy.status).toBe("queued");
    expect(busy.commandId ?? undefined).toBeUndefined();

    // The new Bay says hello: the job is sent again at once, with no sweep
    // and no other job of the machine ending.
    ctx.send({
      type: "hello",
      version: "0.38.0",
      platform: "linux",
      arch: "x64",
      modules: ["runners"],
      configRevision: 0,
    });
    const again = await ctx.received(
      "a second job-run frame",
      (f) =>
        f.type === "command" &&
        f.kind === "job-run" &&
        f.payload.jobId === job.id &&
        f.id !== run.id,
    );
    const row = await ctx.jobRow(job.id);
    expect(row.commandId).toBe(again.id);
    expect(row.busyAt ?? undefined).toBeUndefined();
  });

  it("serves the job's spec to the machine that was sent its job-run", async ({
    expect,
  }) => {
    const ctx = await setup();
    const job = await ctx.start();
    const run = await jobRunOf(ctx, job.id);
    ctx.send({ type: "ack", id: run.id, status: "running" });

    const spec = await ctx.api.machineJob({ params: { id: run.id } });
    expect(spec).toMatchObject({
      kind: "agent",
      agent: "claude",
      workspace: "triage",
      prompt: "Triage the inbox.",
      lane: "read",
    });
  });

  it("is sent a job-cancel naming its job-run, and ends cancelled once the machine says so", async ({
    expect,
  }) => {
    const ctx = await setup();
    const job = await ctx.start();
    const run = await jobRunOf(ctx, job.id);
    ctx.send({ type: "ack", id: run.id, status: "running" });
    await until("the start", async () => (await ctx.jobRow(job.id)).startedAt);

    await ctx.jobs.cancel(job.id);
    const cancel = await ctx.received(
      "the job-cancel frame",
      (f) => f.type === "command" && f.kind === "job-cancel",
    );
    expect(cancel.payload).toMatchObject({ jobCommandId: run.id });
    ctx.send({ type: "ack", id: cancel.id, status: "done" });
    await ctx.api.machineResult({
      params: { id: run.id },
      body: { file: outcomeFile({ status: "cancelled" }) },
    });
    ctx.send({ type: "ack", id: run.id, status: "failed", step: "cancelled" });

    await until(
      "the cancel",
      async () => (await ctx.jobRow(job.id)).status === "cancelled",
    );
    expect(
      await ctx.repos.commands.findMany({
        where: {
          machineId: { eq: ctx.machineId },
          status: { inArray: ["pending", "sent", "running"] },
        },
      }),
    ).toEqual([]);
  });

  it("is sent a job-workspace-remove naming the project and the workspace", async ({
    expect,
  }) => {
    const ctx = await setup();
    const job = await ctx.start();
    await jobRunOf(ctx, job.id);

    await ctx.jobs.removeWorkspaces(ctx.project.id, "triage");
    const remove = await ctx.received(
      "the job-workspace-remove frame",
      (f) => f.type === "command" && f.kind === "job-workspace-remove",
    );
    expect(remove.payload).toMatchObject({
      project: await ctx.jobs.projectDirName(ctx.project.id),
      workspace: "triage",
    });
    // Sent while the socket is up, so the command is no longer waiting.
    await until(
      "the command marked sent",
      async () =>
        (
          await ctx.lore
            .inject(MachineCommandService)
            .openFor(ctx.machineId, remove.id)
        )?.status === "sent",
    );
  });

  describe("a lost ack (#Q5140)", () => {
    /**
     * The job-run's terminal ack ended the command without reaching the job
     * hook (e.g. a mid-ack crash or lost follow-up), leaving the job running:
     * its timeout rides on the command, which had ended, and a cancel's answer
     * is dropped on a terminal command.
     */
    const orphan = async (ctx: Ctx) => {
      const job = await ctx.start();
      const run = await jobRunOf(ctx, job.id);
      ctx.send({ type: "ack", id: run.id, status: "running" });
      await until(
        "the start",
        async () => (await ctx.jobRow(job.id)).startedAt,
      );
      // What the lost ack wrote, without the hook that ends the job.
      await ctx.repos.commands.updateById(run.id, {
        status: "failed",
        reason: "No such command",
        finishedAt: new Date().toISOString(),
      });
      return { job, run };
    };

    it("is reconciled by the sweep, which ends the job from its command", async ({
      expect,
    }) => {
      const ctx = await setup();
      const { job } = await orphan(ctx);
      expect((await ctx.jobRow(job.id)).status).toBe("running");

      await ctx.jobs.sweep();

      expect(await ctx.jobRow(job.id)).toMatchObject({
        status: "failed",
        reason: "No such command",
      });
    });

    it("stops between two jobs when the sweep is cancelled, and never halfway through one (#Q6942)", async ({
      expect,
    }) => {
      const ctx = await setup();
      const { job, run } = await orphan(ctx);
      const { id: _run, ...command } = await ctx.commandRow(run.id);
      const copy = await ctx.repos.commands.create(command);
      const { id: _job, ...row } = await ctx.jobRow(job.id);
      const other = await ctx.repos.jobs.create({
        ...row,
        commandId: copy.id,
      });
      const cancelled = new AbortController();
      const off = ctx.lore.events.on("repository:update:before", (event) => {
        if (event.tableName !== hostJobs.name) return;
        if (event.data.status !== "failed") return;
        // While the first of them is being ended.
        cancelled.abort(new AbortedError("Job cancelled"));
      });
      const statuses = async () =>
        [
          (await ctx.jobRow(job.id)).status,
          (await ctx.jobRow(other.id)).status,
        ].sort();
      const ended: string[] = [];
      ctx.lore.events.on("host:job:ended", (event) => {
        ended.push(event.job.id);
      });

      await ctx.lore.context.run(() =>
        ctx.lore.context.withSignal(cancelled.signal, () => ctx.jobs.sweep()),
      );
      off();

      expect(await statuses()).toEqual(["failed", "running"]);
      expect(ended).toHaveLength(1);

      // The next tick does the rest.
      await ctx.jobs.sweep();
      expect(await statuses()).toEqual(["failed", "failed"]);
    });

    it("ends a job once when the sweep and a cancel race for it", async ({
      expect,
    }) => {
      const ctx = await setup();
      const { job } = await orphan(ctx);
      let ended = 0;
      ctx.lore.events.on("host:job:ended", () => {
        ended += 1;
      });

      await Promise.all([ctx.jobs.reconcile(), ctx.jobs.cancel(job.id)]);

      expect(ended).toBe(1);
      expect(["failed", "cancelled"]).toContain(
        (await ctx.jobRow(job.id)).status,
      );
    });

    it("leaves a job whose command still runs alone", async ({ expect }) => {
      const ctx = await setup();
      const job = await ctx.start();
      const run = await jobRunOf(ctx, job.id);
      ctx.send({ type: "ack", id: run.id, status: "running" });
      await until(
        "the start",
        async () => (await ctx.jobRow(job.id)).startedAt,
      );

      expect(await ctx.jobs.reconcile()).toBe(0);
      expect((await ctx.jobRow(job.id)).status).toBe("running");
    });

    it("ends a cancelled job at once when its command already ended", async ({
      expect,
    }) => {
      const ctx = await setup();
      const { job } = await orphan(ctx);

      const cancelled = await ctx.jobs.cancel(job.id);

      expect(cancelled.status).toBe("cancelled");
      expect(
        await ctx.repos.commands.findMany({
          where: { kind: { eq: "job-cancel" } },
        }),
      ).toEqual([]);
    });
  });

  describe("a job its machine lost (#Q5211)", () => {
    /** A running job, silent since `minutes` ago. */
    const silent = async (ctx: Ctx, minutes: number) => {
      const job = await ctx.start();
      const run = await jobRunOf(ctx, job.id);
      ctx.send({ type: "ack", id: run.id, status: "running" });
      await until(
        "the start",
        async () => (await ctx.jobRow(job.id)).startedAt,
      );
      const at = new Date(Date.now() - minutes * 60_000).toISOString();
      await ctx.repos.jobs.updateById(job.id, {
        startedAt: at,
        lastEventAt: at,
      });
      return { job, run };
    };

    const inventory = async (ctx: Ctx, running: string[]) => {
      const before = await ctx.repos.inventories.getOne({
        where: { machineId: { eq: ctx.machineId } },
      });
      ctx.send({
        type: "inventory",
        at: new Date().toISOString(),
        data: { runners: { user: "bay-jobs", running } },
      });
      await until("the inventory", async () => {
        const row = await ctx.repos.inventories.getOne({
          where: { machineId: { eq: ctx.machineId } },
        });
        return row.updatedAt !== before.updatedAt;
      });
    };

    it("ends a job silent for ten minutes that its machine's later inventory does not list", async ({
      expect,
    }) => {
      const ctx = await setup();
      const { job } = await silent(ctx, 11);
      await inventory(ctx, []);

      await ctx.jobs.sweep();

      const row = await ctx.jobRow(job.id);
      expect(row.status).toBe("failed");
      expect(row.reason).toMatch(
        /^lost: no event from the host for 10 minutes/,
      );
    });

    it("ends a lost job a member had asked to stop as cancelled (#Q5216)", async ({
      expect,
    }) => {
      const ctx = await setup();
      const { job } = await silent(ctx, 11);
      await ctx.jobs.cancel(job.id);
      await inventory(ctx, []);

      await ctx.jobs.endLost();

      const row = await ctx.jobRow(job.id);
      expect(row.status).toBe("cancelled");
      expect(row.reason).toMatch(/^lost: /);
    });

    it("leaves a silent job its machine still lists, one silent for less, and one whose machine said nothing since", async ({
      expect,
    }) => {
      const ctx = await setup();
      // A long tool run prints nothing, and its machine still runs it.
      const listed = await silent(ctx, 30);
      await inventory(ctx, [listed.run.id]);
      expect(await ctx.jobs.endLost()).toBe(0);
      expect((await ctx.jobRow(listed.job.id)).status).toBe("running");
      await ctx.jobs.cancel(listed.job.id);
      ctx.send({
        type: "ack",
        id: listed.run.id,
        status: "failed",
        step: "cancelled",
      });
      await until(
        "the cancel",
        async () => (await ctx.jobRow(listed.job.id)).status !== "running",
      );

      const recent = await silent(ctx, 5);
      await inventory(ctx, []);
      expect(await ctx.jobs.endLost()).toBe(0);
      expect((await ctx.jobRow(recent.job.id)).status).toBe("running");

      // A machine that lists nothing (its runners part off, or failed to
      // report) says nothing about the job.
      await ctx.repos.jobs.updateById(recent.job.id, {
        lastEventAt: new Date(Date.now() - 11 * 60_000).toISOString(),
      });
      ctx.send({
        type: "inventory",
        at: new Date().toISOString(),
        data: { runners: { error: "no jobs user" } },
      });
      await until("the inventory without a list", async () => {
        const row = await ctx.repos.inventories.getOne({
          where: { machineId: { eq: ctx.machineId } },
        });
        return row.data?.runners?.error === "no jobs user";
      });
      expect(await ctx.jobs.endLost()).toBe(0);
      expect((await ctx.jobRow(recent.job.id)).status).toBe("running");

      // Its machine said nothing since its last event (offline, say), and
      // ten minutes went by: nothing to go by yet.
      const clock = ctx.lore.inject(DateTimeProvider);
      await ctx.repos.jobs.updateById(recent.job.id, {
        lastEventAt: new Date(clock.nowMillis() + 1_000).toISOString(),
      });
      await clock.travel(11, "minutes");
      expect(await ctx.jobs.endLost()).toBe(0);
      expect((await ctx.jobRow(recent.job.id)).status).toBe("running");
    });
  });

  describe("a pull racing the send (#Q5140)", () => {
    it("serves a command still pending, and a running ack is never set back to sent", async ({
      expect,
    }) => {
      const ctx = await setup();
      const commands = ctx.lore.inject(MachineCommandService);
      const job = await ctx.start();
      const run = await jobRunOf(ctx, job.id);
      await ctx.repos.commands.updateById(run.id, {
        status: "pending",
        sentAt: null,
      });
      const pending = await ctx.commandRow(run.id);

      expect((await commands.openFor(ctx.machineId, run.id))?.id).toBe(run.id);

      await commands.ack(ctx.machineId, {
        type: "ack",
        id: run.id,
        status: "running",
      });
      const after = await commands.markSent(pending);
      expect(after.status).toBe("running");
      expect((await ctx.commandRow(run.id)).status).toBe("running");
    });
  });

  describe("a machine coming back to a job taken from it (#Q6536)", () => {
    it("is refused the pull of a job cancelled or moved since it was sent, and is not sent it again", async ({
      expect,
    }) => {
      const ctx = await setup();
      const job = await ctx.start();
      const run = await jobRunOf(ctx, job.id);
      expect((await ctx.jobs.cancel(job.id)).status).toBe("cancelled");
      await expect(
        ctx.api.machineJob({ params: { id: run.id } }),
      ).rejects.toThrow("No such command");
      expect(
        await ctx.lore.inject(MachineCommandService).pendingFor(ctx.machineId),
      ).toEqual([]);
    });

    it("owns the job from its pull, even when its running ack is still on its way", async ({
      expect,
    }) => {
      const ctx = await setup();
      const job = await ctx.start();
      const run = await jobRunOf(ctx, job.id);
      await ctx.api.machineJob({ params: { id: run.id } });
      expect((await ctx.commandRow(run.id)).status).toBe("running");
      expect((await ctx.jobRow(job.id)).startedAt).toBeDefined();
      // No longer withdrawn: the machine is asked to stop it.
      expect((await ctx.jobs.cancel(job.id)).status).toBe("running");
      await ctx.received("the cancel", (f) => f.kind === "job-cancel");
    });
  });

  describe("job spec performance (#Q5431)", () => {
    it("reads the projects row once when building a job spec with source", async ({
      expect,
    }) => {
      const ctx = await setup();
      await ctx.repos.projects.updateById(ctx.project.id, {
        slug: "acme-web",
        repositoryUrl: "https://github.com/acme/web",
      });
      const job = await ctx.jobs.start({
        projectId: ctx.project.id,
        machineId: ctx.machineId,
        kind: "agent",
        input: {
          workspace: "triage",
          prompt: "Inspect repo.",
          timeoutSeconds: 900,
          hostLogin: true,
          source: { mode: "write", branch: "feat/q5431" },
        },
      });
      const run = await jobRunOf(ctx, job.id);

      ctx.reads.reset();
      const spec = await ctx.api.machineJob({ params: { id: run.id } });

      expect(ctx.reads.of("projects")).toBe(1);
      expect(spec.project).toBe("acme-web");
      expect(spec.source).toMatchObject({
        mode: "write",
        repository: "https://github.com/acme/web",
        branch: "feat/q5431",
      });
    });
  });
});
