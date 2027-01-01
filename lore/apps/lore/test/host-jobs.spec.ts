import {
  AgentJobSteps,
  CodeForgeRegistry,
  CoreBuckets,
  HostJobController,
  HostJobs,
  HostJobLogService,
  HostJobService,
  HostJobSpecService,
  HostJobStateService,
  type HostLogJob,
  MachineCommandService,
  MachineCommandTransport,
  MachineSocketController,
  MemberFeed,
  ProjectMachineController,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  hostJobLogs,
  hostJobs,
  jobKeys,
  type Machine,
  machineCommands,
  machineInventories,
  machineProjects,
  machines,
  projectRepositories,
  projects,
} from "@lore/core/schemas";
import {
  createTestMemberByProjectId,
  createTestProject,
} from "@lore/core/testing";
// Its own subpath: `./testing` is loaded by browser specs, and this one
// boots the machine services (#E166).
import {
  ackMachineCommand,
  createTestMachine,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { LoreShipApi } from "@lore/ship/api";
import { DeployTestEntities } from "@lore/ship/testing";
import {
  Alepha,
  AlephaError,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { FileService } from "alepha/api/files";
import { AlephaApiUsers } from "alepha/api/users";
import { BackgroundTaskProvider } from "alepha/background";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";
import { ManualCronProvider } from "./fixtures/ManualCronProvider.ts";

/**
 * The machine link, recorded: always up, every frame pushed kept, so a
 * command goes straight to `sent`.
 */
class RecordingTransport extends MachineCommandTransport {
  public readonly pushed: Array<{ machineId: string; frame: unknown }> = [];
  /**
   * Run as a frame leaves, before the caller goes on: what the machine finds
   * when it answers at once (#Q6067).
   */
  public onPush?: () => Promise<void>;
  /**
   * The machines that hold no link: what they are sent stays `pending`.
   */
  public readonly offline = new Set<string>();
  override async push(
    machine: Machine,
    frame: Parameters<MachineCommandTransport["push"]>[1],
  ): Promise<boolean> {
    if (this.offline.has(machine.id)) return false;
    await this.onPush?.();
    this.pushed.push({ machineId: machine.id, frame });
    return true;
  }
}

/**
 * Substitutes `HostJobStateService` so a spec can let a move race a dispatch's
 * claim write (#Q5293, #Q5470).
 */
class CountingHostJobStateService extends HostJobStateService {
  /**
   * Run as a pump claims a job, before its write: where a spec lets a move
   * race the dispatch (#Q5293).
   */
  public beforeClaim?: (jobId: string) => Promise<void>;
  public override async transition(
    ...args: Parameters<HostJobStateService["transition"]>
  ): Promise<boolean> {
    const [job, values] = args;
    const hook = this.beforeClaim;
    if (hook && values.status === "running") {
      this.beforeClaim = undefined;
      await hook(job.id);
    }
    return super.transition(...args);
  }
}

/**
 * Substitutes `HostJobSpecService` so a spec can let a dispatch race a move's
 * write (#Q5293, #Q5470).
 */
class CountingHostJobSpecService extends HostJobSpecService {
  /**
   * Run as a move checks its target, before its write: where a spec lets a
   * dispatch race the move (#Q5293).
   */
  public beforeMoveWrite?: () => Promise<void>;
  public override async refusalOf(
    ...args: Parameters<HostJobSpecService["refusalOf"]>
  ): Promise<string | undefined> {
    const refusal = await super.refusalOf(...args);
    const hook = this.beforeMoveWrite;
    this.beforeMoveWrite = undefined;
    await hook?.();
    return refusal;
  }
}

/**
 * Counts the frames kept, each one raw statement the ORM's events do not
 * announce (#Q4757, #Q5470).
 */
class CountingHostJobLogService extends HostJobLogService {
  public frames = 0;
  /**
   * How many times a log was read from the bucket (#Q5901).
   */
  public storedReads = 0;
  /**
   * How many times the archive of a log gave the event loop back (#Q5373).
   */
  public yields = 0;
  protected override yieldLoop(): Promise<void> {
    this.yields += 1;
    return super.yieldLoop();
  }
  protected override async readStored(
    ...args: Parameters<HostJobLogService["readStored"]>
  ): Promise<{ stdout: string; stderr: string }> {
    this.storedReads += 1;
    return super.readStored(...args);
  }
  public override async keepFrame(
    ...args: Parameters<HostJobLogService["keepFrame"]>
  ): Promise<boolean> {
    this.frames += 1;
    return super.keepFrame(...args);
  }
}

/**
 * Records every frame sent on the member feed, with who it was addressed
 * to, instead of sending it (#Q4760).
 */
class RecordingMemberFeed extends MemberFeed {
  public readonly frames: Array<{
    userIds: string[];
    frame: Parameters<MemberFeed["emit"]>[1];
  }> = [];
  public override async emit(
    userIds: string[],
    frame: Parameters<MemberFeed["emit"]>[1],
  ): Promise<void> {
    this.frames.push({ userIds: [...new Set(userIds)].sort(), frame });
  }
}

class Repos {
  jobs = $repository(hostJobs);
  logs = $repository(hostJobLogs);
  commands = $repository(machineCommands);
  keys = $repository(jobKeys);
  inventories = $repository(machineInventories);
  loans = $repository(machineProjects);
  machines = $repository(machines);
  projectRepositories = $repository(projectRepositories);
  projects = $repository(projects);
}

/**
 * Signed in on the machine: a run with no agent account says so.
 */
const input = {
  workspace: "triage",
  prompt: "Triage the inbox.",
  timeoutSeconds: 900,
  hostLogin: true,
};

const setup = async (env: Record<string, string> = {}) => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:", ...env },
  });
  // A minute that turned during a test ran `hosts.shared-queue`, whose reads
  // of `host_jobs` were counted among the test's own (#Q6801).
  alepha.with({ provide: CronProvider, use: ManualCronProvider });
  alepha.with({ provide: MachineCommandTransport, use: RecordingTransport });
  alepha.with({
    provide: HostJobStateService,
    use: CountingHostJobStateService,
  });
  alepha.with({ provide: HostJobSpecService, use: CountingHostJobSpecService });
  alepha.with({ provide: HostJobLogService, use: CountingHostJobLogService });
  alepha.with({ provide: MemberFeed, use: RecordingMemberFeed });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  alepha.inject(RuntimeViolationRecorder);
  await registerTestMachines(alepha);
  await alepha.start();
  const service = alepha.inject(HostJobService);
  const commands = alepha.inject(MachineCommandService);
  const transport = alepha.inject(
    MachineCommandTransport,
  ) as RecordingTransport;
  const user = await entities.users.create({});
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  const machine = await createTestMachine(alepha, {
    slug: "agent-1",
    createdBy: user.id,
  });
  return {
    alepha,
    service,
    commands,
    transport,
    repos,
    machine,
    machineId: machine.id,
    projectId: machine.projectId,
    ownerId: user.id,
    owner,
  };
};

type World = Awaited<ReturnType<typeof setup>>;

const start = (w: World) =>
  w.service.start({
    projectId: w.projectId,
    machineId: w.machineId,
    kind: "agent",
    input,
    startedBy: w.ownerId,
  });

const commandOf = async (w: World, jobId: string) => {
  const job = await w.repos.jobs.getOne({ where: { id: { eq: jobId } } });
  if (!job.commandId) throw new Error("the job has no command");
  return w.repos.commands.getOne({ where: { id: { eq: job.commandId } } });
};

/** An ack of one of the machine's commands, as Bay sends it. */
const ack = (w: World, frame: Parameters<typeof ackMachineCommand>[2]) =>
  ackMachineCommand(w.alepha, w.machineId, frame);

/** A job-run's end as Bay sends it: `outcome.json` uploaded, then the ack. */
const finish = (
  w: World,
  commandId: string,
  outcome: Parameters<typeof endTestJob>[3],
) => endTestJob(w.alepha, w.machineId, commandId, outcome);

/** The machine's lanes, as its inventory reports them. */
const lanes = (
  w: World,
  widths: { write?: number; read?: number; chat?: number },
) =>
  setTestRunners(w.alepha, w.machineId, {
    lanes: { write: 1, read: 1, chat: 1, ...widths },
  });

describe("HostJobService", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
  });

  it("asks every machine that ran the project's agent jobs to delete its workspaces (#Q4218)", async ({
    expect,
  }) => {
    expect(await w.service.removeWorkspaces(w.projectId)).toBe(0);
    await start(w);
    // A workspace no job of the project ran in asks no machine.
    expect(await w.service.removeWorkspaces(w.projectId, "q12")).toBe(0);
    await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { ...input, workspace: "q12" },
      startedBy: w.ownerId,
    });
    expect(await w.service.removeWorkspaces(w.projectId, "q12")).toBe(1);
    const asked = await w.repos.commands.findMany({
      where: {
        machineId: { eq: w.machineId },
        kind: { eq: "job-workspace-remove" },
      },
    });
    expect(asked).toHaveLength(1);
    const project = await w.service.projectDirName(w.projectId);
    expect(asked[0]?.payload).toMatchObject({ project, workspace: "q12" });
    expect(w.transport.pushed.at(-1)).toMatchObject({
      machineId: w.machineId,
      frame: {
        type: "command",
        id: asked[0]?.id,
        kind: "job-workspace-remove",
        payload: { project, workspace: "q12" },
      },
    });
    // The whole project: its name, and no workspace.
    expect(await w.service.removeWorkspaces(w.projectId)).toBe(1);
    const all = w.transport.pushed.at(-1)?.frame as {
      payload: Record<string, unknown>;
    };
    expect(all.payload).toMatchObject({ project });
    expect(all.payload).not.toHaveProperty("workspace");
    // Held to no switch: a machine whose runners were turned off still
    // holds them.
    await w.repos.inventories.updateMany(
      { machineId: { eq: w.machineId } },
      { data: {} },
    );
    expect(await w.service.removeWorkspaces(w.projectId)).toBe(1);
  });

  it("asks only the machines whose jobs ran in the workspace, without reading a prompt or a reply (#Q5994)", async ({
    expect,
  }) => {
    const second = await createTestMachine(w.alepha, {
      slug: "agent-2",
      createdBy: w.ownerId,
      projectId: w.projectId,
    });
    const third = await createTestMachine(w.alepha, {
      slug: "agent-3",
      createdBy: w.ownerId,
      projectId: w.projectId,
    });
    const ended = (
      machineId: string | undefined,
      workspace: string,
      kind: "agent" | "ci" = "agent",
    ) => ({
      projectId: w.projectId,
      machineId,
      kind,
      status: "succeeded" as const,
      queuedAt: new Date(0).toISOString(),
      // The name in the text of a prompt or a reply matches nothing.
      input: { ...input, workspace, prompt: 'Clean {"workspace":"q12"}' },
      result: '"q12"',
    });
    await w.repos.jobs.createMany([
      ended(w.machineId, "q12"),
      ended(w.machineId, "q12"),
      ended(second.id, "q12"),
      ended(second.id, "q123"),
      ended(third.id, "q1"),
      ended(third.id, "q12", "ci"),
      ended(undefined, "q12"),
    ]);
    const reads: Array<string[] | undefined> = [];
    w.alepha.events.on("repository:read:before", ({ tableName, query }) => {
      if (tableName === "host_jobs") reads.push(query.columns);
    });
    const asked = async (workspace?: string) => {
      const from = w.transport.pushed.length;
      const count = await w.service.removeWorkspaces(w.projectId, workspace);
      const ids = w.transport.pushed.slice(from).map((it) => it.machineId);
      expect(ids).toHaveLength(count);
      return ids.sort();
    };

    expect(await asked("q12")).toEqual([w.machineId, second.id].sort());
    expect(await asked("q1")).toEqual([third.id]);
    expect(await asked("q9")).toEqual([]);
    expect(await asked()).toEqual([w.machineId, second.id, third.id].sort());
    expect(reads).toEqual(Array(4).fill(["machineId"]));
  });

  it("dispatches a job as a job-run command to the machine link, one at a time per lane, the others waiting in order", async ({
    expect,
  }) => {
    const first = await start(w);
    const second = await start(w);
    expect(first.status).toBe("running");
    expect(second.status).toBe("queued");
    const command = await commandOf(w, first.id);
    expect(command.kind).toBe("job-run");
    expect(command.machineId).toBe(w.machineId);
    expect(command.payload.jobId).toBe(first.id);
    expect(w.transport.pushed).toEqual([
      {
        machineId: w.machineId,
        frame: {
          type: "command",
          id: command.id,
          kind: "job-run",
          payload: expect.objectContaining({ jobId: first.id }),
        },
      },
    ]);

    await ack(w, { id: command.id, status: "running" });
    await finish(w, command.id, { status: "done", exitCode: 0 });
    const ended = await w.repos.jobs.getOne({
      where: { id: { eq: first.id } },
    });
    expect(ended.status).toBe("succeeded");
    expect(ended.exitCode).toBe(0);
    expect(ended.startedAt).toBeDefined();
    const next = await w.repos.jobs.getOne({
      where: { id: { eq: second.id } },
    });
    expect(next.status).toBe("running");
  });

  it("dispatches up to each lane's width, and never two jobs into a workspace a write job holds (#Q4249)", async ({
    expect,
  }) => {
    await lanes(w, { read: 2 });
    const startWith = (extra: Record<string, unknown>) =>
      w.service.start({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        input: { ...input, ...extra },
        startedBy: w.ownerId,
      });
    const statusOf = async (id: string) =>
      (await w.repos.jobs.getOne({ where: { id: { eq: id } } })).status;
    const end = async (id: string) =>
      finish(w, (await commandOf(w, id)).id, { status: "done", exitCode: 0 });

    const write = await startWith({
      workspace: "q1",
      source: { mode: "write", branch: "lore/q1" },
    });
    const sameWorkspace = await startWith({ workspace: "q1" });
    const read = await startWith({
      workspace: "triage",
      source: { mode: "read" },
    });
    const third = await startWith({
      workspace: "review",
      source: { mode: "read" },
    });
    const fourth = await startWith({ workspace: "text" });
    expect(write.status).toBe("running");
    // Its workspace is held by a running write job: it waits, and the
    // others behind it go first.
    expect(sameWorkspace.status).toBe("queued");
    expect(read.status).toBe("running");
    expect(third.status).toBe("running");
    // Two read slots, two running.
    expect(fourth.status).toBe("queued");

    // A slot freed while the write job still holds the workspace goes to
    // the job behind.
    await end(third.id);
    expect(await statusOf(fourth.id)).toBe("running");
    expect(await statusOf(sameWorkspace.id)).toBe("queued");

    const fifth = await startWith({ workspace: "later" });
    await end(write.id);
    // Its workspace is free, its lane still full.
    expect(await statusOf(sameWorkspace.id)).toBe("queued");

    // One slot freed: the oldest waiting job takes it.
    await end(read.id);
    expect(await statusOf(sameWorkspace.id)).toBe("running");
    expect(await statusOf(fifth.id)).toBe("queued");
  });

  it("dispatches the jobs that change no code in a lane of their own, so none waits behind a write job (#Q4525)", async ({
    expect,
  }) => {
    await lanes(w, { read: 2 });
    const startWith = (extra: Record<string, unknown>) =>
      w.service.start({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        input: { ...input, ...extra },
        startedBy: w.ownerId,
      });
    const statusOf = async (id: string) =>
      (await w.repos.jobs.getOne({ where: { id: { eq: id } } })).status;
    const end = async (id: string) =>
      finish(w, (await commandOf(w, id)).id, { status: "done", exitCode: 0 });

    const write = await startWith({
      workspace: "q1",
      source: { mode: "write", branch: "lore/q1" },
    });
    const secondWrite = await startWith({
      workspace: "q2",
      source: { mode: "write", branch: "lore/q2" },
    });
    const read = await startWith({
      workspace: "triage",
      source: { mode: "read" },
    });
    const noSource = await startWith({ workspace: "text" });
    const thirdRead = await startWith({
      workspace: "review",
      source: { mode: "read" },
    });
    // One write job at a time: the second waits.
    expect(write.status).toBe("running");
    expect(secondWrite.status).toBe("queued");
    // Queued after it, the jobs that change no code start all the same.
    expect(read.status).toBe("running");
    expect(noSource.status).toBe("running");
    // Their lane is two wide.
    expect(thirdRead.status).toBe("queued");

    // A slot of the read lane goes to the read job, never to the older
    // write job.
    await end(read.id);
    expect(await statusOf(thirdRead.id)).toBe("running");
    expect(await statusOf(secondWrite.id)).toBe("queued");

    await end(write.id);
    expect(await statusOf(secondWrite.id)).toBe("running");
  });

  it("pumps the chat lane independently of the other two, up to its width (#Q4892)", async ({
    expect,
  }) => {
    await lanes(w, { chat: 2 });
    const startWith = (extra: Record<string, unknown>) =>
      w.service.start({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        input: { ...input, ...extra },
        startedBy: w.ownerId,
      });
    const statusOf = async (id: string) =>
      (await w.repos.jobs.getOne({ where: { id: { eq: id } } })).status;
    const end = async (id: string) =>
      finish(w, (await commandOf(w, id)).id, { status: "done", exitCode: 0 });

    // Fill write and read lanes completely.
    const write = await startWith({
      workspace: "q1",
      source: { mode: "write", branch: "lore/q1" },
    });
    const read = await startWith({
      workspace: "triage",
      source: { mode: "read" },
    });
    expect(write.status).toBe("running");
    expect(read.status).toBe("running");

    // Two chat jobs still start immediately; the third queues until one ends.
    const chat1 = await startWith({
      workspace: "chat-11111111-1111-4111-8111-111111111111",
      lane: "chat",
      session: { id: "11111111-1111-4111-8111-111111111111" },
    });
    const chat2 = await startWith({
      workspace: "chat-22222222-2222-4222-8222-222222222222",
      lane: "chat",
      session: { id: "22222222-2222-4222-8222-222222222222" },
    });
    const chat3 = await startWith({
      workspace: "chat-33333333-3333-4333-8333-333333333333",
      lane: "chat",
      session: { id: "33333333-3333-4333-8333-333333333333" },
    });
    expect(chat1.status).toBe("running");
    expect(chat2.status).toBe("running");
    expect(chat3.status).toBe("queued");

    const pulled = await w.service.spec(
      await w.repos.jobs.getOne({ where: { id: { eq: chat1.id } } }),
      "https://lore.example.com",
    );
    expect(pulled.lane).toBe("chat");

    await end(chat1.id);
    expect(await statusOf(chat3.id)).toBe("running");
  });

  it("runs a job that changes code in the write lane with no source, and names its lane in the spec (#Q4586)", async ({
    expect,
  }) => {
    await lanes(w, { read: 2 });
    const startWith = (extra: Record<string, unknown>) =>
      w.service.start({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        input: { ...input, ...extra },
        startedBy: w.ownerId,
      });
    const statusOf = async (id: string) =>
      (await w.repos.jobs.getOne({ where: { id: { eq: id } } })).status;

    // Two work-quest runs in a project with no repository: source none,
    // the write lane all the same.
    const work = await startWith({
      workspace: "q1",
      source: { mode: "none" },
      lane: "write",
    });
    const secondWork = await startWith({
      workspace: "q2",
      source: { mode: "none" },
      lane: "write",
    });
    // A triage queued after them does not wait.
    const triage = await startWith({
      workspace: "triage",
      source: { mode: "none" },
      lane: "read",
    });
    expect(work.status).toBe("running");
    expect(secondWork.status).toBe("queued");
    expect(triage.status).toBe("running");
    expect(await statusOf(secondWork.id)).toBe("queued");

    // The spec the machine pulls says which lane the job is in.
    const row = await w.repos.jobs.getOne({ where: { id: { eq: work.id } } });
    expect(await w.service.spec(row, "https://lore.test")).toMatchObject({
      lane: "write",
    });
    // A job queued before lanes were named is sorted by its source.
    expect(
      w.service.lane({
        kind: "agent",
        input: { ...input, source: { mode: "write", branch: "lore/q3" } },
      }),
    ).toBe("write");
    expect(w.service.lane({ kind: "agent", input })).toBe("read");
  });

  it("puts a job the machine acked busy back in the queue, offered again only once a job of the machine ends (#Q4249)", async ({
    expect,
  }) => {
    await lanes(w, { read: 2 });
    const a = await start(w);
    const b = await start(w);
    const busyCommand = await commandOf(w, b.id);
    await ack(w, {
      id: busyCommand.id,
      status: "failed",
      step: "busy",
      reason: "a job already runs in the workspace acme/triage: one at a time",
    });
    const requeued = await w.repos.jobs.getOne({ where: { id: { eq: b.id } } });
    expect(requeued.status).toBe("queued");
    expect(requeued.busyAt).toBeDefined();
    expect(requeued.commandId ?? undefined).toBeUndefined();
    // A new job, a sweep: neither retries it while its machine ends nothing.
    await w.service.sweep();
    await start(w);
    expect(
      (await w.repos.jobs.getOne({ where: { id: { eq: b.id } } })).status,
    ).toBe("queued");

    await finish(w, (await commandOf(w, a.id)).id, {
      status: "done",
      exitCode: 0,
    });
    const again = await w.repos.jobs.getOne({ where: { id: { eq: b.id } } });
    expect(again.status).toBe("running");
    expect(again.busyAt ?? undefined).toBeUndefined();
    expect(again.commandId).not.toBe(busyCommand.id);
  });

  it("sends no job to a machine whose Bay restart or upgrade is open, and offers its queue once that settles (#Q5290)", async ({
    expect,
  }) => {
    await lanes(w, { read: 2 });
    // Sent just before the restart: Bay refuses it busy, having decided to
    // restart.
    const early = await start(w);
    const earlyCommand = await commandOf(w, early.id);
    const restart = await w.commands.enqueue(w.machine, {
      kind: "bay-restart",
      payload: { app: "", environment: "" },
    });
    await ack(w, {
      id: earlyCommand.id,
      status: "failed",
      step: "busy",
      reason: "this bay is restarting: it takes no new job until it is back",
    });
    // Queued in the window between the restart's ack and its stop.
    await ack(w, { id: restart.id, status: "running", step: "restarting" });
    const late = await start(w);
    expect(late.status).toBe("queued");
    await w.service.sweep();
    for (const id of [early.id, late.id]) {
      const row = await w.repos.jobs.getOne({ where: { id: { eq: id } } });
      expect(row.status).toBe("queued");
      expect(row.commandId ?? undefined).toBeUndefined();
    }
    expect(
      (await w.repos.commands.findMany({})).filter(
        (c) => c.kind === "job-run" && c.id !== earlyCommand.id,
      ),
    ).toHaveLength(0);

    // The new Bay is up: both start, the busy one included.
    await ack(w, { id: restart.id, status: "done" });
    for (const id of [early.id, late.id]) {
      const row = await w.repos.jobs.getOne({ where: { id: { eq: id } } });
      expect(row.status).toBe("running");
      expect(row.busyAt ?? undefined).toBeUndefined();
    }

    // An upgrade holds the queue the same way, and a failed one frees it.
    const upgrade = await w.commands.enqueue(w.machine, {
      kind: "upgrade",
      payload: { app: "", environment: "", version: "9.9.9" },
    });
    const third = await start(w);
    expect(third.status).toBe("queued");
    await ack(w, { id: upgrade.id, status: "failed", reason: "no network" });
    await finish(w, (await commandOf(w, early.id)).id, {
      status: "done",
      exitCode: 0,
    });
    expect(
      (await w.repos.jobs.getOne({ where: { id: { eq: third.id } } })).status,
    ).toBe("running");
  });

  it("offers a job whose pull failed once more, then fails it on a second refusal (#Q5204)", async ({
    expect,
  }) => {
    const job = await start(w);
    const first = await commandOf(w, job.id);
    await ack(w, {
      id: first.id,
      status: "failed",
      step: "pulling",
      reason: "No such command",
    });
    // Back in the queue and offered again at once, on a new command.
    const again = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(again.status).toBe("running");
    expect(again.reason).toContain("its first pull failed: No such command");
    const second = await commandOf(w, job.id);
    expect(second.id).not.toBe(first.id);
    await ack(w, {
      id: second.id,
      status: "failed",
      step: "pulling",
      reason: "No such command",
    });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.status).toBe("failed");
    expect(ended.reason).toBe("No such command");
  });

  it("refuses a machine that runs no job, and says why when it reports a reason", async ({
    expect,
  }) => {
    const idle = await createTestMachine(w.alepha, {
      slug: "idle",
      projectId: w.projectId,
      createdBy: w.ownerId,
      runners: false,
    });
    await expect(
      w.service.start({
        projectId: w.projectId,
        machineId: idle.id,
        kind: "agent",
        input,
      }),
    ).rejects.toThrow("runs no job: run `bay set runners:enabled true`");

    await setTestRunners(w.alepha, w.machineId, {
      error: "the jobs user has no home",
    });
    await expect(start(w)).rejects.toThrow(
      "runs no job: the jobs user has no home",
    );
  });

  it("refuses a project the machine is not lent to", async ({ expect }) => {
    await expect(
      w.service.start({
        projectId: w.projectId + 1000,
        machineId: w.machineId,
        kind: "agent",
        input,
      }),
    ).rejects.toThrow("neither this project's nor lent to it");
  });

  it("sends lane widths set in the machine's configuration down the link, and queues by the lanes the machine reports", async ({
    expect,
  }) => {
    const config = { runners: { concurrency: { read: 2 } } };
    await w.alepha.inject(ProjectMachineController).configureMachine.run(
      {
        params: { projectId: w.projectId, machine: w.machine.slug },
        body: { config },
      },
      { user: w.owner },
    );
    expect(w.transport.pushed.at(-1)).toMatchObject({
      machineId: w.machineId,
      frame: { type: "config", revision: 1, config },
    });

    // Lore keeps no copy of the lanes: they move with the inventory.
    const first = await start(w);
    const second = await start(w);
    expect(first.status).toBe("running");
    expect(second.status).toBe("queued");
    await lanes(w, { read: 2 });
    await w.service.sweep();
    expect(
      (await w.repos.jobs.getOne({ where: { id: { eq: second.id } } })).status,
    ).toBe("running");
  });

  it("gives a job whose running ack never arrived a start time and a duration at its end (#Q4432)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    expect(command.sentAt).toBeDefined();
    // Bay's running ack is fire and forget: lost here, the done arrives alone.
    await finish(w, command.id, { status: "done", exitCode: 0 });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.status).toBe("succeeded");
    expect(ended.startedAt).toBe(command.sentAt);
    expect(ended.endedAt).toBeDefined();
    expect(
      Date.parse(ended.endedAt ?? "") - Date.parse(ended.startedAt ?? ""),
    ).toBeGreaterThanOrEqual(0);
  });

  it("writes the job's command id before its frame is pushed, so a log frame that answers at once is kept (#Q6067)", async ({
    expect,
  }) => {
    let atPush: Array<{ status: string; commandId?: string | null }> = [];
    w.transport.onPush = async () => {
      atPush = await w.repos.jobs.findMany({});
    };
    const job = await start(w);
    w.transport.onPush = undefined;
    const command = await commandOf(w, job.id);
    expect(atPush).toHaveLength(1);
    expect(atPush[0]).toMatchObject({
      status: "running",
      commandId: command.id,
    });
  });

  it("fails a job whose command id could not be written, and sends no frame for it (#Q6067)", async ({
    expect,
  }) => {
    w.alepha.events.on("repository:update:before", ({ tableName, data }) => {
      if (tableName === "host_jobs" && data.commandId) {
        throw new Error("the database is gone");
      }
    });
    const from = w.transport.pushed.length;
    const job = await start(w);
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.status).toBe("failed");
    expect(ended.reason).toContain("the database is gone");
    expect(w.transport.pushed.slice(from)).toEqual([]);
    // Nor on the next hello, which sends what is still open again.
    expect(
      await w.alepha.inject(MachineCommandService).pendingFor(w.machineId),
    ).toEqual([]);
  });

  it("stamps the start of a running ack that beat the job's command id (#Q4432)", async ({
    expect,
  }) => {
    await lanes(w, { read: 2 });
    const job = await start(w);
    const command = await commandOf(w, job.id);
    // A job left with no command: `commandId` was once written after the
    // frame was pushed, and Bay acks running before it pulls the spec. The
    // ack still finds its job, by the id the command carries.
    await w.repos.jobs.updateById(job.id, { commandId: null });
    await ack(w, { id: command.id, status: "running" });
    const picked = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(picked.startedAt).toBeDefined();
    // A busy job back in the queue is never stamped by its old command.
    const other = await start(w);
    const otherCommand = await commandOf(w, other.id);
    await w.repos.jobs.updateById(other.id, {
      status: "queued",
      commandId: null,
    });
    await ack(w, { id: otherCommand.id, status: "running" });
    const requeued = await w.repos.jobs.getOne({
      where: { id: { eq: other.id } },
    });
    expect(requeued.startedAt).toBeUndefined();
    // Cancelled from the queue with a command it once held: still no start.
    await w.repos.jobs.updateById(other.id, { commandId: otherCommand.id });
    const cancelled = await w.service.cancel(other.id);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.startedAt).toBeUndefined();
  });

  it("keeps the start the running ack stamped, and stamps a job cancelled while queued with none (#Q4432)", async ({
    expect,
  }) => {
    const running = await start(w);
    const queued = await start(w);
    const command = await commandOf(w, running.id);
    await ack(w, { id: command.id, status: "running" });
    const picked = await w.repos.jobs.getOne({
      where: { id: { eq: running.id } },
    });
    expect(picked.startedAt).toBeDefined();
    await w.service.cancel(queued.id);
    await ack(w, { id: command.id, status: "done" });
    const ended = await w.repos.jobs.getOne({
      where: { id: { eq: running.id } },
    });
    expect(ended.startedAt).toBe(picked.startedAt);
    const cancelled = await w.repos.jobs.getOne({
      where: { id: { eq: queued.id } },
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.startedAt).toBeUndefined();
  });

  it("keeps a timeout and a cancel apart from a failure", async ({
    expect,
  }) => {
    const ended = async (id: string) =>
      w.repos.jobs.getOne({ where: { id: { eq: id } } });

    // The ack's step says it, with no outcome uploaded.
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await ack(w, {
      id: command.id,
      status: "failed",
      step: "timed_out",
      reason: "past its timeout",
    });
    expect(await ended(job.id)).toMatchObject({
      status: "timed_out",
      reason: "past its timeout",
    });
    expect((await commandOf(w, job.id)).status).toBe("failed");

    // The outcome says it.
    const cancelled = await start(w);
    await finish(w, (await commandOf(w, cancelled.id)).id, {
      status: "cancelled",
    });
    expect((await ended(cancelled.id)).status).toBe("cancelled");

    const failed = await start(w);
    await finish(w, (await commandOf(w, failed.id)).id, {
      status: "failed",
      exitCode: 1,
    });
    expect(await ended(failed.id)).toMatchObject({
      status: "failed",
      exitCode: 1,
    });
  });

  it("fills the job's row from the uploaded outcome.json once the ack closes it", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await ack(w, { id: command.id, status: "running" });
    const commit = "0123456789abcdef0123456789abcdef01234567";
    await finish(w, command.id, {
      status: "done",
      exitCode: 0,
      commit,
      warning: "the worktree was kept: it holds work not pushed",
      result: "Triaged three reports.",
      resultTruncated: true,
      totals: {
        turns: 3,
        inputTokens: 1_000,
        outputTokens: 200,
        cacheReadTokens: 700,
        cacheWriteTokens: 100,
        costUsd: 0.05,
        agent: "claude",
        accountEnv: "CLAUDE_CODE_OAUTH_TOKEN",
        models: [{ model: "claude-opus-5-5", inputTokens: 200 }],
      },
    });
    const row = await commandOf(w, job.id);
    expect(row.status).toBe("done");
    expect(row.resultFileId).toBeDefined();
    expect(
      await w.repos.jobs.getOne({ where: { id: { eq: job.id } } }),
    ).toMatchObject({
      status: "succeeded",
      exitCode: 0,
      commit,
      warning: "the worktree was kept: it holds work not pushed",
      result: "Triaged three reports.",
      resultTruncated: true,
      turns: 3,
      // Inclusive as it always was, the cache's part apart (#Q5135).
      inputTokens: 1_000,
      outputTokens: 200,
      cacheReadTokens: 700,
      cacheWriteTokens: 100,
      costUsd: 0.05,
    });
  });

  it("keeps each byte of the log once, replays included, and stores it whole at the end", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const frame = (offset: number, data: string) => ({
      type: "log" as const,
      id: command.id,
      stream: "stdout" as const,
      offset,
      data,
    });
    await w.service.appendLog(w.machine, frame(0, "one\n"));
    await w.service.appendLog(w.machine, frame(4, "two\n"));
    // A reconnect sends the last frames again, overlapping what is held.
    await w.service.appendLog(w.machine, frame(0, "one\ntwo\nthree\n"));
    const live = await w.service.readLog(job.id);
    expect(live.stdout).toBe("one\ntwo\nthree\n");
    const tail = await w.service.readLog(job.id, { stdout: 4 });
    expect(tail.stdout).toBe("two\nthree\n");
    // The last bytes only, and where they start (#Q4514).
    expect(await w.service.readTail(job.id, 6)).toMatchObject({
      stdout: "three\n",
      start: 8,
      next: { stdout: 14 },
    });
    expect((await w.service.readTail(job.id, 100)).start).toBe(0);

    await ack(w, { id: command.id, status: "done" });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.logFileId).toBeDefined();
    expect(
      await w.repos.logs.findMany({ where: { jobId: { eq: job.id } } }),
    ).toHaveLength(0);
    expect((await w.service.readLog(job.id)).stdout).toBe("one\ntwo\nthree\n");
    expect((await w.service.readTail(job.id, 10)).stdout).toBe("two\nthree\n");
  });

  it("pages host_job_logs past 1000 rows on readLog and archive with no db.unbounded-read (#Q5371)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const rules = w.alepha.inject(RuntimeRulesProvider);
    const violations = w.alepha.inject(RuntimeViolationRecorder);
    rules.options.coldStart = false;

    // 1,150 stdout rows (~230 KB total, past both the 1,000-row limit and the
    // 196 KB overlap lookback) plus 50 stderr rows.
    const pad = "x".repeat(180);
    const stdoutRows: Array<{
      jobId: string;
      stream: "stdout";
      offset: number;
      data: string;
    }> = [];
    let expectedStdout = "";
    let offset = 0;
    let overlapStart = 0;
    let afterOffset = 0;
    for (let i = 0; i < 1150; i += 1) {
      const line = `line-${String(i).padStart(4, "0")}-${pad}\n`;
      if (i === 1135) {
        overlapStart = offset;
      }
      if (i === 1136) {
        afterOffset = offset + 5;
      }
      stdoutRows.push({ jobId: job.id, stream: "stdout", offset, data: line });
      expectedStdout += line;
      offset += Buffer.byteLength(line);
    }
    // Replace row 1135 with a replay spanning rows 1135..1137 to verify an
    // overlapping frame starting before `after.stdout` is still kept.
    const merged =
      stdoutRows[1135]!.data + stdoutRows[1136]!.data + stdoutRows[1137]!.data;
    stdoutRows[1135] = {
      jobId: job.id,
      stream: "stdout",
      offset: overlapStart,
      data: merged,
    };

    const stderrRows: Array<{
      jobId: string;
      stream: "stderr";
      offset: number;
      data: string;
    }> = [];
    let expectedStderr = "";
    let errOffset = 0;
    for (let i = 0; i < 50; i += 1) {
      const line = `err-${String(i).padStart(2, "0")}\n`;
      stderrRows.push({
        jobId: job.id,
        stream: "stderr",
        offset: errOffset,
        data: line,
      });
      expectedStderr += line;
      errOffset += Buffer.byteLength(line);
    }

    for (let i = 0; i < stdoutRows.length; i += 250) {
      await w.repos.logs.createMany(stdoutRows.slice(i, i + 250));
    }
    await w.repos.logs.createMany(stderrRows);

    violations.clear();
    const live = await rules.runUnit(
      { kind: "request", route: "GET /api/jobs/:id/log" },
      () => w.service.readLog(job.id),
    );
    violations.expectNone();
    expect(live.stdout).toBe(expectedStdout);
    expect(live.stderr).toBe(expectedStderr);
    expect(live.next).toEqual({
      stdout: Buffer.byteLength(expectedStdout),
      stderr: Buffer.byteLength(expectedStderr),
    });

    violations.clear();
    const errAfter = Buffer.byteLength("err-00\nerr-01\n");
    const tail = await rules.runUnit(
      { kind: "request", route: "GET /api/jobs/:id/log" },
      () =>
        w.service.readLog(job.id, { stdout: afterOffset, stderr: errAfter }),
    );
    violations.expectNone();
    expect(tail.stdout).toBe(expectedStdout.slice(afterOffset));
    expect(tail.stderr).toBe(expectedStderr.slice(errAfter));

    violations.clear();
    await rules.runUnit({ kind: "message", route: "/ws/machines" }, () =>
      ack(w, { id: command.id, status: "done" }),
    );
    violations.expectNone();

    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.logFileId).toBeDefined();
    expect(ended.logBytes).toBe(
      Buffer.byteLength(expectedStdout) + Buffer.byteLength(expectedStderr),
    );
    expect(
      await w.repos.logs.findMany({ where: { jobId: { eq: job.id } } }),
    ).toHaveLength(0);

    const archived = await w.service.readLog(job.id);
    expect(archived.stdout).toBe(expectedStdout);
    expect(archived.stderr).toBe(expectedStderr);
  });

  it("archives a multi-MB agent log without blocking the event loop, keeping exact output, bytes and unknown reports (#Q5373)", async ({
    expect,
  }) => {
    const files = w.alepha.inject(FileService);
    const rules = w.alepha.inject(RuntimeRulesProvider);
    const violations = w.alepha.inject(RuntimeViolationRecorder);
    rules.options.coldStart = false;

    const logged: Array<{ message: string; data: Record<string, unknown> }> =
      [];
    w.alepha.events.on("log:entry", ({ entry }) => {
      if (entry.level === "ERROR") {
        logged.push({
          message: String(entry.message),
          data: (entry.data ?? {}) as Record<string, unknown>,
        });
      }
    });

    const job = await start(w);
    const command = await commandOf(w, job.id);

    // ~6 MB of realistic Claude NDJSON across 400 frames (<1,000 rows, like
    // production error 3042) with quotes, escapes, multi-byte emoji across
    // chunk boundaries, and two unknown event lines.
    const assistantLine = `${JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: `status 🚀 "quoted" ${"a".repeat(320)}` },
          {
            type: "tool_use",
            id: "tool-1",
            name: "Bash",
            input: { command: "echo hello && yarn test" },
          },
        ],
      },
    })}\n`;
    const frameBody = assistantLine.repeat(32); // ~16 KB per frame
    const oddLine = `${JSON.stringify({ type: "future_frame", step: 1 })}\n`;

    const stdoutRows: Array<{
      jobId: string;
      stream: "stdout";
      offset: number;
      data: string;
    }> = [];
    const expectedChunks: string[] = [];
    let offset = 0;
    for (let i = 0; i < 380; i += 1) {
      const data = i === 10 || i === 300 ? `${frameBody}${oddLine}` : frameBody;
      stdoutRows.push({ jobId: job.id, stream: "stdout", offset, data });
      expectedChunks.push(data);
      offset += Buffer.byteLength(data);
    }
    const expectedStdout = expectedChunks.join("");
    const expectedStderr = "stderr-warning 🚀\n";
    expect(Buffer.byteLength(expectedStdout)).toBeGreaterThan(5 * 1024 * 1024);

    for (let i = 0; i < stdoutRows.length; i += 100) {
      await w.repos.logs.createMany(stdoutRows.slice(i, i + 100));
    }
    await w.repos.logs.create({
      jobId: job.id,
      stream: "stderr",
      offset: 0,
      data: expectedStderr,
    });

    const logs = w.alepha.inject(
      HostJobLogService,
    ) as CountingHostJobLogService;
    logs.yields = 0;
    violations.clear();
    await rules.runUnit({ kind: "message", route: "/ws/machines" }, () =>
      ack(w, { id: command.id, status: "done" }),
    );

    // The rules that measure time are left out: a busy machine or a garbage
    // collection breaks them as well as the archive does (#Q6348).
    expect(violations.violations.filter((it) => it.unit !== "ms")).toEqual([]);
    // For the same reason the turns are counted, not timed. The archive walks
    // the log three times (its rows, its unknown lines, its JSON), and each
    // walk gives the loop back at least once every 300 KB: one walk done in a
    // single turn is a third of the yields missing.
    const perWalk = Math.floor(Buffer.byteLength(expectedStdout) / 300_000);
    expect(perWalk).toBeGreaterThan(15);
    expect(logs.yields).toBeGreaterThanOrEqual(3 * perWalk);

    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.logFileId).toBeDefined();
    expect(ended.logBytes).toBe(
      Buffer.byteLength(expectedStdout) + Buffer.byteLength(expectedStderr),
    );
    expect(
      await w.repos.logs.findMany({ where: { jobId: { eq: job.id } } }),
    ).toHaveLength(0);

    const file = await files.streamFile(ended.logFileId as string, {
      bucket: CoreBuckets.JOB_LOG_BUCKET,
    });
    const raw = new Uint8Array(await file.arrayBuffer());
    expect([raw[0], raw[1]]).toEqual([0x1f, 0x8b]);

    const archived = await w.service.readLog(job.id);
    expect(archived.stdout).toBe(expectedStdout);
    expect(archived.stderr).toBe(expectedStderr);

    expect(logged).toEqual([
      expect.objectContaining({
        message: "Agent transcript row not supported: future_frame",
        data: expect.objectContaining({
          jobId: job.id,
          kind: "future_frame",
          count: 2,
          sample: oddLine.trimEnd(),
        }),
      }),
    ]);
  });

  it("chunks >5 MB job logs in getJobLog to stay under response.too-large and reconstruct identically (#Q5494)", async ({
    expect,
  }) => {
    const rules = w.alepha.inject(RuntimeRulesProvider);
    const violations = w.alepha.inject(RuntimeViolationRecorder);
    rules.options.coldStart = false;

    const job = await start(w);
    const command = await commandOf(w, job.id);

    // >5.5 MB realistic NDJSON log with quotes, escapes, and multi-byte emoji.
    const line = `${JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "text",
            text: `chunk-test 🚀🔥 "escaped" \\path ${"a".repeat(3800)}`,
          },
        ],
      },
    })}\n`;
    const frameBody = line.repeat(4);
    const stdoutRows: Array<{
      jobId: string;
      stream: "stdout";
      offset: number;
      data: string;
    }> = [];
    const expectedChunks: string[] = [];
    let offset = 0;
    for (let i = 0; i < 380; i += 1) {
      stdoutRows.push({
        jobId: job.id,
        stream: "stdout",
        offset,
        data: frameBody,
      });
      expectedChunks.push(frameBody);
      offset += Buffer.byteLength(frameBody);
    }
    const expectedStdout = expectedChunks.join("");
    const expectedStderr = `${"stderr-line 🚀\n".repeat(400)}`;
    expect(Buffer.byteLength(expectedStdout)).toBeGreaterThan(5 * 1024 * 1024);

    for (let i = 0; i < stdoutRows.length; i += 100) {
      await w.repos.logs.createMany(stdoutRows.slice(i, i + 100));
    }
    await w.repos.logs.create({
      jobId: job.id,
      stream: "stderr",
      offset: 0,
      data: expectedStderr,
    });

    const controller = w.alepha.inject(HostJobController);
    const drainOverHttp = async () => {
      let stdout = "";
      let stderr = "";
      let after = { stdout: 0, stderr: 0 };
      let chunks = 0;
      for (;;) {
        const res = await controller.getJobLog.fetch(
          { params: { jobId: job.id }, query: after },
          { user: w.owner },
        );
        chunks += 1;
        expect(res.data.stdout).not.toContain("\ufffd");
        expect(res.data.stderr).not.toContain("\ufffd");
        stdout += res.data.stdout;
        stderr += res.data.stderr;
        after = res.data.next;
        if (!res.data.more) break;
      }
      return { stdout, stderr, chunks };
    };

    // 1) Unarchived live >5 MB log via HTTP getJobLog.
    violations.clear();
    const live = await drainOverHttp();
    violations.expectNone("response.too-large");
    expect(live.chunks).toBeGreaterThan(4);
    expect(live.stdout).toBe(expectedStdout);
    expect(live.stderr).toBe(expectedStderr);

    // 2) Archived >5 MB log via HTTP getJobLog.
    await ack(w, { id: command.id, status: "done" });
    violations.clear();
    const logs = w.alepha.inject(
      HostJobLogService,
    ) as CountingHostJobLogService;
    logs.storedReads = 0;
    const archived = await drainOverHttp();
    violations.expectNone("response.too-large");
    expect(archived.chunks).toBeGreaterThan(4);
    expect(archived.stdout).toBe(expectedStdout);
    expect(archived.stderr).toBe(expectedStderr);
    // Its pages share one read of the file (#Q5925), and so does its tail.
    expect(logs.storedReads).toBe(1);
    const tail = await w.service.readTail(job.id, 1000);
    expect(expectedStdout.endsWith(tail.stdout)).toBe(true);
    expect(logs.storedReads).toBe(1);
    // Kept while it is read, and not after: the file is read again.
    const time = w.alepha.inject(DateTimeProvider);
    await time.travel(HostJobLogService.STORED_KEEP_MS * 2);
    await w.service.readTail(job.id, 1000);
    expect(logs.storedReads).toBe(2);

    // 3) UTF-8 multi-byte boundary safety with tiny maxBytes and no newlines.
    const emojiJob = await start(w);
    const emojiText = "🚀🔥✨éàü".repeat(4);
    await w.repos.logs.create({
      jobId: emojiJob.id,
      stream: "stdout",
      offset: 0,
      data: emojiText,
    });
    let rebuilt = "";
    let emojiAfter = { stdout: 0, stderr: 0 };
    for (;;) {
      const part = await w.service.readLog(emojiJob.id, emojiAfter, {
        maxBytes: 5,
      });
      expect(part.stdout).not.toContain("\ufffd");
      rebuilt += part.stdout;
      emojiAfter = part.next;
      if (!part.more) break;
    }
    expect(rebuilt).toBe(emojiText);
  });

  it("stores an ended log gzipped, counts its text's bytes, and still reads a log stored plain before (#Q4559)", async ({
    expect,
  }) => {
    const files = w.alepha.inject(FileService);
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const text = `${'{"type":"assistant","text":"hello"}\n'.repeat(200)}`;
    await w.service.appendLog(w.machine, {
      type: "log",
      id: command.id,
      stream: "stdout",
      offset: 0,
      data: text,
    });
    await ack(w, { id: command.id, status: "done" });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    const file = await files.streamFile(ended.logFileId as string, {
      bucket: CoreBuckets.JOB_LOG_BUCKET,
    });
    const stored = new Uint8Array(await file.arrayBuffer());
    expect([stored[0], stored[1]]).toEqual([0x1f, 0x8b]);
    expect(stored.byteLength).toBeLessThan(text.length / 4);
    expect(ended.logBytes).toBe(text.length);
    expect((await w.service.readLog(job.id)).stdout).toBe(text);

    // A log stored before the change is plain JSON, and reads as it did.
    const older = await start(w);
    const plain = await files.uploadFile(
      new File(
        [JSON.stringify({ stdout: "old\n", stderr: "warn\n" })],
        "job.json",
        {
          type: "application/json",
        },
      ),
      { bucket: CoreBuckets.JOB_LOG_BUCKET },
    );
    await w.repos.jobs.updateById(older.id, { logFileId: plain.id });
    expect(await w.service.readLog(older.id)).toMatchObject({
      stdout: "old\n",
      stderr: "warn\n",
    });
  });

  it("keeps a frame that lands after the one following it, so a long line is never cut (#Q4296)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const frame = (offset: number, data: string) => ({
      type: "log" as const,
      id: command.id,
      stream: "stdout" as const,
      offset,
      data,
    });
    // Bay sends a burst of frames and they are kept concurrently: the
    // second may be stored before the first.
    await w.service.appendLog(w.machine, frame(5, "BBBBB"));
    await w.service.appendLog(w.machine, frame(0, "AAAAA"));
    await w.service.appendLog(w.machine, frame(10, "C\n"));
    // A replay of the first, after a reconnect: held already.
    await w.service.appendLog(w.machine, frame(0, "AAAAA"));
    expect((await w.service.readLog(job.id)).stdout).toBe("AAAAABBBBBC\n");
    expect(
      await w.repos.logs.findMany({ where: { jobId: { eq: job.id } } }),
    ).toHaveLength(3);

    await ack(w, { id: command.id, status: "done" });
    expect((await w.service.readLog(job.id)).stdout).toBe("AAAAABBBBBC\n");
  });

  it("logs each kind of line the transcript cannot read once, at the job's end, with a short sample (#Q4296)", async ({
    expect,
  }) => {
    const logged: { message: string; data: any }[] = [];
    w.alepha.events.on("log:entry", ({ entry }) => {
      if (entry.level === "ERROR")
        logged.push({ message: String(entry.message), data: entry.data });
    });
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const odd = (n: number) => JSON.stringify({ type: "odd_event", n });
    await w.service.appendLog(w.machine, {
      type: "log",
      id: command.id,
      stream: "stdout",
      offset: 0,
      data: `${odd(1)}\n${odd(2)}\n${"x".repeat(500)}\n`,
    });
    await ack(w, { id: command.id, status: "running" });
    expect(logged).toEqual([]);
    await ack(w, { id: command.id, status: "done" });

    expect(logged.map((it) => it.message)).toEqual([
      "Agent transcript row not supported: odd_event",
      "Agent transcript row not supported: unparsable",
    ]);
    expect(logged[0]?.data).toMatchObject({
      jobId: job.id,
      kind: "odd_event",
      count: 2,
      sample: odd(1),
    });
    expect(String(logged[1]?.data.sample)).toHaveLength(200);
  });

  it("names the model a run took by default once it ended, from its agent CLI's init line (#Q4304)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await w.service.appendLog(w.machine, {
      type: "log",
      id: command.id,
      stream: "stdout",
      offset: 0,
      data: `${JSON.stringify({ type: "system", subtype: "init", model: "m-default" })}\n`,
    });
    // While it runs, nothing reads its log for a model.
    const running = await w.repos.jobs.getOne({
      where: { id: { eq: job.id } },
    });
    expect(await w.service.modelOf(running)).toBe(undefined);

    await ack(w, { id: command.id, status: "done" });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(await w.service.modelOf(ended)).toBe("m-default");
    // The run's own model wins over the log's.
    expect(
      await w.service.modelOf({
        ...ended,
        input: { ...(ended.input as object), model: "m-named" },
      } as typeof ended),
    ).toBe("m-named");
  });

  it("records an ended job's model as it ends, and reads no log to name it (#Q5901)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await w.service.appendLog(w.machine, {
      type: "log",
      id: command.id,
      stream: "stdout",
      offset: 0,
      data: `${JSON.stringify({ type: "system", subtype: "init", model: "m-default" })}\n`,
    });
    await ack(w, { id: command.id, status: "done" });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.model).toBe("m-default");
    expect(ended.logFileId).toBeDefined();

    const logs = w.alepha.inject(
      HostJobLogService,
    ) as CountingHostJobLogService;
    const controller = w.alepha.inject(HostJobController);
    const read = await controller.getJob.fetch(
      { params: { jobId: job.id } },
      { user: w.owner },
    );
    expect(read.data.model).toBe("m-default");
    expect(logs.storedReads).toBe(0);
  });

  it("never writes over a model recorded while the log was read", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await ack(w, { id: command.id, status: "done" });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    await w.repos.jobs.updateById(job.id, { model: "m-recorded" });
    // The row as it was read before the archive recorded its model.
    await w.service.modelOf({ ...ended, model: undefined });
    const after = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(after.model).toBe("m-recorded");
  });

  it("reads an older job's large log once for its model, and keeps the answer, none included (#Q5901)", async ({
    expect,
  }) => {
    const logs = w.alepha.inject(
      HostJobLogService,
    ) as CountingHostJobLogService;
    const controller = w.alepha.inject(HostJobController);
    const getModel = async (jobId: string) => {
      const read = await controller.getJob.fetch(
        { params: { jobId } },
        { user: w.owner },
      );
      return read.data.model;
    };
    const turn = `${JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: "y".repeat(4000) }] },
    })}\n`;
    // A job that ended before the column: a stored log of several MB, and no
    // model recorded.
    const older = async (firstLine: string) => {
      const job = await start(w);
      const command = await commandOf(w, job.id);
      await ack(w, { id: command.id, status: "done" });
      const stdout = `${firstLine}\n${turn.repeat(800)}`;
      expect(stdout.length).toBeGreaterThan(3 * 1024 * 1024);
      const file = await w.alepha
        .inject(FileService)
        .uploadFile(
          new File(
            [JSON.stringify({ stdout, stderr: "" })],
            `job-${job.id}.json`,
            { type: "application/json" },
          ),
          { bucket: CoreBuckets.JOB_LOG_BUCKET },
        );
      await w.repos.jobs.updateMany(
        { id: { eq: job.id } },
        { logFileId: file.id, model: null },
      );
      return job.id;
    };

    const named = await older(
      JSON.stringify({ type: "system", subtype: "init", model: "m-old" }),
    );
    expect(await getModel(named)).toBe("m-old");
    expect(logs.storedReads).toBe(1);
    expect(await getModel(named)).toBe("m-old");
    expect(logs.storedReads).toBe(1);

    const unnamed = await older(JSON.stringify({ type: "system" }));
    expect(await getModel(unnamed)).toBeUndefined();
    expect(logs.storedReads).toBe(2);
    expect(await getModel(unnamed)).toBeUndefined();
    expect(logs.storedReads).toBe(2);
  });

  it("does not take an unreadable log for one that names no model (#Q5901)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await ack(w, { id: command.id, status: "done" });
    await w.repos.jobs.updateMany(
      { id: { eq: job.id } },
      { logFileId: w.alepha.inject(CryptoProvider).randomUUID(), model: null },
    );
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(await w.service.modelOf(row)).toBeUndefined();
    const after = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(after.model).toBeUndefined();
  });

  it("stores what a run cost from its outcome, a failed run's too, and nothing without one (#Q4293)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await finish(w, command.id, {
      status: "failed",
      reason: "the agent exited with status 1",
      totals: {
        turns: 7,
        inputTokens: 48_120,
        outputTokens: 2_100,
        costUsd: 0.4213,
      },
    });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended).toMatchObject({
      status: "failed",
      reason: "the agent exited with status 1",
      turns: 7,
      inputTokens: 48_120,
      outputTokens: 2_100,
      costUsd: 0.4213,
    });

    const bare = await start(w);
    const bareCommand = await commandOf(w, bare.id);
    await ack(w, { id: bareCommand.id, status: "done" });
    const plain = await w.repos.jobs.getOne({
      where: { id: { eq: bare.id } },
    });
    expect(plain.turns ?? null).toBe(null);
    expect(plain.costUsd ?? null).toBe(null);
  });

  it("accepts the end of a job from an older Bay, whose totals carry a timeline (#Q6774)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const olderTotals = {
      turns: 2,
      inputTokens: 900,
      outputTokens: 40,
      costUsd: 0.02,
      agent: "claude",
      timeline: [
        {
          at: "2026-12-31T18:00:00.000Z",
          model: "claude-opus-5-5",
          inputTokens: 100,
          outputTokens: 40,
          cacheReadTokens: 800,
          cacheWriteTokens: 0,
        },
      ],
    };
    await finish(w, command.id, {
      status: "done",
      exitCode: 0,
      result: "Done.",
      totals: olderTotals,
    });
    expect(
      await w.repos.jobs.getOne({ where: { id: { eq: job.id } } }),
    ).toMatchObject({
      status: "succeeded",
      result: "Done.",
      turns: 2,
      inputTokens: 900,
      outputTokens: 40,
      costUsd: 0.02,
    });
  });

  it("ignores a log frame for another machine's command", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const other = { id: "00000000-0000-4000-8000-00000000beef" };
    await w.service.appendLog(other, {
      type: "log",
      id: command.id,
      stream: "stdout",
      offset: 0,
      data: "forged",
    });
    expect((await w.service.readLog(job.id)).stdout).toBe("");
  });

  it("cancels a queued job at once and a running one with a job-cancel naming its job-run", async ({
    expect,
  }) => {
    const running = await start(w);
    const queued = await start(w);
    const cancelled = await w.service.cancel(queued.id);
    expect(cancelled.status).toBe("cancelled");

    await ack(w, {
      id: (await commandOf(w, running.id)).id,
      status: "running",
    });
    await w.service.cancel(running.id);
    const cancels = await w.repos.commands.findMany({
      where: { kind: { eq: "job-cancel" } },
    });
    expect(cancels).toHaveLength(1);
    const command = await commandOf(w, running.id);
    expect(cancels[0]?.payload.jobCommandId).toBe(command.id);
    expect(w.transport.pushed.at(-1)).toMatchObject({
      machineId: w.machineId,
      frame: {
        type: "command",
        id: cancels[0]?.id,
        kind: "job-cancel",
        payload: { jobCommandId: command.id },
      },
    });
    await finish(w, command.id, { status: "cancelled" });
    const ended = await w.repos.jobs.getOne({
      where: { id: { eq: running.id } },
    });
    expect(ended.status).toBe("cancelled");
  });

  describe("moving a queued job to another machine (#Q5293)", () => {
    const other = (
      options: Partial<Parameters<typeof createTestMachine>[1]> = {},
    ) =>
      createTestMachine(w.alepha, {
        slug: "agent-2",
        projectId: w.projectId,
        createdBy: w.ownerId,
        ...options,
      });

    it("moves a queued job, which the free target starts at once, and frees the old machine's queue", async ({
      expect,
    }) => {
      const feed = w.alepha.inject(RecordingMemberFeed);
      const background = w.alepha.inject(BackgroundTaskProvider);
      const target = await other();
      await start(w);
      const waiting = await start(w);
      expect(waiting.status).toBe("queued");

      const moved = await w.service.move(waiting.id, target.id);

      expect(moved.machineId).toBe(target.id);
      // The target had a free slot: dispatched there, on its own link.
      expect(moved.status).toBe("running");
      const command = await commandOf(w, waiting.id);
      expect(command.machineId).toBe(target.id);
      expect(
        w.transport.pushed.some(
          (it) =>
            it.machineId === target.id &&
            (it.frame as { id?: string }).id === command.id,
        ),
      ).toBe(true);
      await background.flush();
      // Told on both machines: the old one drops it, the new one lists it.
      const machines = feed.frames
        .filter(
          (it) =>
            it.frame.kind === "job.changed" &&
            it.frame.data.jobId === waiting.id &&
            it.frame.data.status === "queued",
        )
        .map((it) => it.frame.data.machineId);
      expect(machines).toEqual(
        expect.arrayContaining([w.machineId, target.id]),
      );
    });

    it("clears the old machine's busy ack, which says nothing of the new one", async ({
      expect,
    }) => {
      const target = await other();
      await setTestRunners(w.alepha, target.id, {
        lanes: { write: 1, read: 1, chat: 1 },
      });
      await lanes(w, { read: 2 });
      await start(w);
      const b = await start(w);
      await ack(w, {
        id: (await commandOf(w, b.id)).id,
        status: "failed",
        step: "busy",
        reason: "busy",
      });
      expect(
        (await w.repos.jobs.getOne({ where: { id: { eq: b.id } } })).busyAt,
      ).toBeDefined();
      // A target whose read lane is taken: it waits there, not busy.
      await start(w);
      const held = await w.service.start({
        projectId: w.projectId,
        machineId: target.id,
        kind: "agent",
        input,
        startedBy: w.ownerId,
      });
      expect(held.status).toBe("running");

      const moved = await w.service.move(b.id, target.id);
      expect(moved.machineId).toBe(target.id);
      expect(moved.status).toBe("queued");
      expect(moved.busyAt ?? undefined).toBeUndefined();
    });

    it("refuses a job that runs, and one that ended", async ({ expect }) => {
      const target = await other();
      const running = await start(w);
      await ack(w, {
        id: (await commandOf(w, running.id)).id,
        status: "running",
      });
      await expect(w.service.move(running.id, target.id)).rejects.toThrow(
        "only a queued job can move",
      );
      const queued = await start(w);
      await w.service.cancel(queued.id);
      await expect(w.service.move(queued.id, target.id)).rejects.toThrow(
        "is cancelled: only a queued job can move",
      );
    });

    it("loses to a dispatch that claims the job while it moves: it runs where it was", async ({
      expect,
    }) => {
      const target = await other();
      const first = await start(w);
      const waiting = await start(w);
      const specService = w.alepha.inject(CountingHostJobSpecService);
      // The old machine frees its slot and its pump claims the job, between
      // the move's checks and its write.
      specService.beforeMoveWrite = async () => {
        await finish(w, (await commandOf(w, first.id)).id, {
          status: "done",
          exitCode: 0,
        });
      };

      await expect(w.service.move(waiting.id, target.id)).rejects.toThrow(
        "it started before it could move",
      );
      const row = await w.repos.jobs.getOne({
        where: { id: { eq: waiting.id } },
      });
      expect(row.status).toBe("running");
      expect(row.machineId).toBe(w.machineId);
    });

    it("wins over a dispatch that read the job before the move: the old machine never claims it", async ({
      expect,
    }) => {
      // The target takes no more read jobs: the moved job waits there.
      const target = await other();
      await setTestRunners(w.alepha, target.id, {
        lanes: { write: 1, read: 1, chat: 1 },
      });
      await w.service.start({
        projectId: w.projectId,
        machineId: target.id,
        kind: "agent",
        input,
        startedBy: w.ownerId,
      });
      const first = await start(w);
      const waiting = await start(w);
      const stateService = w.alepha.inject(CountingHostJobStateService);
      // The old machine's pump has read the job as queued, and the move
      // lands before its claim.
      stateService.beforeClaim = async (jobId) => {
        if (jobId === waiting.id) await w.service.move(waiting.id, target.id);
      };

      await finish(w, (await commandOf(w, first.id)).id, {
        status: "done",
        exitCode: 0,
      });

      const row = await w.repos.jobs.getOne({
        where: { id: { eq: waiting.id } },
      });
      expect(row.machineId).toBe(target.id);
      expect(row.status).toBe("queued");
      expect(row.commandId ?? undefined).toBeUndefined();
    });

    it("refuses a target that cannot run it, saying why", async ({
      expect,
    }) => {
      await start(w);
      const waiting = await start(w);

      const idle = await other({ slug: "idle", runners: false });
      await expect(w.service.move(waiting.id, idle.id)).rejects.toThrow(
        'Machine "idle" runs no job',
      );

      const elsewhere = await createTestMachine(w.alepha, {
        slug: "elsewhere",
        createdBy: w.ownerId,
      });
      // Another project's machine does not exist for this job: neither its
      // slug nor its runners' state is told.
      const refused = await w.service.move(waiting.id, elsewhere.id).then(
        () => "",
        (error: Error) => error.message,
      );
      expect(refused).toContain("No such machine");
      expect(refused).not.toContain("elsewhere");

      // Its agent signs in on the host, and the target has no claude.
      const bare = await other({ slug: "bare", runners: { tools: [] } });
      await expect(w.service.move(waiting.id, bare.id)).rejects.toThrow(
        'cannot run on "bare": Claude is not installed on this machine',
      );

      const row = await w.repos.jobs.getOne({
        where: { id: { eq: waiting.id } },
      });
      expect(row.status).toBe("queued");
      expect(row.machineId).toBe(w.machineId);
    });

    it("moves to a machine lent to the project", async ({ expect }) => {
      await start(w);
      const waiting = await start(w);
      const lent = await createTestMachine(w.alepha, {
        slug: "lent",
        createdBy: w.ownerId,
        lendTo: [w.projectId],
      });
      const moved = await w.service.move(waiting.id, lent.id);
      expect(moved.machineId).toBe(lent.id);
    });

    it("keeps a job tied to its machine: a chat's turn, a resumed conversation, a continued worktree", async ({
      expect,
    }) => {
      const target = await other();
      await lanes(w, { read: 0, write: 0, chat: 0 });
      const queue = (extra: Record<string, unknown>) =>
        w.service.start({
          projectId: w.projectId,
          machineId: w.machineId,
          kind: "agent",
          input: { ...input, ...extra } as typeof input,
          startedBy: w.ownerId,
        });
      // A lane width of 0 still runs one: fill each lane first.
      await queue({});
      await queue({ source: { mode: "write", branch: "lore/q2" } });
      await queue({ lane: "chat" });
      const chat = await queue({ lane: "chat" });
      await expect(w.service.move(chat.id, target.id)).rejects.toThrow(
        "A chat's turn runs on the project's Agent host",
      );
      const resumed = await queue({
        session: { id: crypto.randomUUID(), resume: true },
      });
      await expect(w.service.move(resumed.id, target.id)).rejects.toThrow(
        "resumes a conversation kept on its machine",
      );
      const continued = await queue({
        source: { mode: "write", branch: "lore/q1", resume: true },
      });
      await expect(w.service.move(continued.id, target.id)).rejects.toThrow(
        "continues the worktree its machine kept",
      );
    });
  });

  describe("a job its machine has not picked up (#Q6536)", () => {
    const jobOf = (id: string) =>
      w.repos.jobs.getOne({ where: { id: { eq: id } } });
    const target = () =>
      createTestMachine(w.alepha, {
        slug: "agent-2",
        projectId: w.projectId,
        createdBy: w.ownerId,
      });
    const cancels = () =>
      w.repos.commands.findMany({ where: { kind: { eq: "job-cancel" } } });

    it("ends at once when cancelled, its command withdrawn, and lets the next job through", async ({
      expect,
    }) => {
      w.transport.offline.add(w.machineId);
      const job = await start(w);
      const next = await start(w);
      const command = await commandOf(w, job.id);
      expect(command.status).toBe("pending");

      const cancelled = await w.service.cancel(job.id, w.ownerId);

      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.reason).toBe(
        "Cancelled before its machine picked it up",
      );
      expect(cancelled.startedAt).toBeUndefined();
      expect(await cancels()).toEqual([]);
      const open = await w.commands.pendingFor(w.machineId);
      expect(open.map((it) => it.id)).toEqual([
        (await jobOf(next.id)).commandId,
      ]);
    });

    it("ends at once when it was sent on a link that was dead, and never started", async ({
      expect,
    }) => {
      const job = await start(w);
      const command = await commandOf(w, job.id);
      expect(command.status).toBe("sent");
      const cancelled = await w.service.cancel(job.id);
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.startedAt).toBeUndefined();
      expect(await w.commands.pendingFor(w.machineId)).toEqual([]);
    });

    it("moves, and the first machine never runs it when it comes back", async ({
      expect,
    }) => {
      w.transport.offline.add(w.machineId);
      const other = await target();
      const job = await start(w);
      const old = await commandOf(w, job.id);

      const moved = await w.service.move(job.id, other.id);

      expect(moved.machineId).toBe(other.id);
      expect(moved.status).toBe("running");
      const command = await commandOf(w, job.id);
      expect(command.id).not.toBe(old.id);
      expect(command.machineId).toBe(other.id);

      // Back: nothing is sent to it again, and a late ack or a late pull of
      // the old command moves neither it nor the job.
      expect(await w.commands.pendingFor(w.machineId)).toEqual([]);
      expect(await w.commands.claim(old)).toBe(false);
      await ack(w, { id: old.id, status: "running" });
      await ack(w, { id: old.id, status: "failed", step: "pulling" });
      const row = await jobOf(job.id);
      expect(row.status).toBe("running");
      expect(row.commandId).toBe(command.id);
      expect(row.startedAt).toBeUndefined();
      expect(await w.repos.commands.getById(old.id)).toMatchObject({
        status: "failed",
        step: "withdrawn",
        reason: 'Withdrawn: its job moved to machine "agent-2"',
      });

      await ackMachineCommand(w.alepha, other.id, {
        id: command.id,
        status: "running",
      });
      expect((await jobOf(job.id)).startedAt).toBeDefined();
    });

    it("loses its move to a machine that picks it up meanwhile: it runs there, once", async ({
      expect,
    }) => {
      const other = await target();
      const job = await start(w);
      const command = await commandOf(w, job.id);
      const specService = w.alepha.inject(CountingHostJobSpecService);
      specService.beforeMoveWrite = async () => {
        expect(await w.commands.claim(command)).toBe(true);
      };

      await expect(w.service.move(job.id, other.id)).rejects.toThrow(
        "it started before it could move",
      );

      const row = await jobOf(job.id);
      expect(row).toMatchObject({
        status: "running",
        machineId: w.machineId,
        commandId: command.id,
      });
      expect(row.startedAt).toBeDefined();
      expect((await w.repos.commands.getById(command.id)).status).toBe(
        "running",
      );
    });

    it("asks the machine to stop it when it was picked up before the cancel, and cancels a job moved meanwhile where it went", async ({
      expect,
    }) => {
      const job = await start(w);
      await w.commands.claim(await commandOf(w, job.id));
      expect((await w.service.cancel(job.id)).status).toBe("running");
      expect(await cancels()).toHaveLength(1);
      await finish(w, (await commandOf(w, job.id)).id, {
        status: "cancelled",
      });

      const other = await target();
      w.transport.offline.add(w.machineId);
      w.transport.offline.add(other.id);
      const second = await start(w);
      const old = await commandOf(w, second.id);
      let raced = false;
      w.alepha.events.on("repository:update:before", async (event) => {
        const data = event.data as { step?: string; reason?: string };
        if (
          raced ||
          event.tableName !== "machine_commands" ||
          data.reason !== "Cancelled before its machine picked it up"
        ) {
          return;
        }
        raced = true;
        await w.service.move(second.id, other.id);
      });
      const cancelled = await w.service.cancel(second.id);
      expect(raced).toBe(true);
      expect(cancelled).toMatchObject({
        status: "cancelled",
        machineId: other.id,
      });
      expect(cancelled.commandId).not.toBe(old.id);
      expect(await w.commands.pendingFor(other.id)).toEqual([]);
    });

    it("is not failed by a sweep or an ack that read the command before it was withdrawn", async ({
      expect,
    }) => {
      const other = await target();
      const job = await start(w);
      const old = await commandOf(w, job.id);
      let raced = false;
      w.alepha.events.on("repository:update:before", async (event) => {
        const data = event.data as { reason?: string };
        if (
          raced ||
          event.tableName !== "machine_commands" ||
          !data.reason?.startsWith("The machine did not pick")
        ) {
          return;
        }
        raced = true;
        await w.service.move(job.id, other.id);
      });
      const late = Date.parse(old.createdAt) + (old.timeoutSeconds + 60) * 1000;
      await w.commands.sweep(late);
      expect(raced).toBe(true);
      expect((await w.repos.commands.getById(old.id)).step).toBe("withdrawn");
      expect(await jobOf(job.id)).toMatchObject({
        status: "running",
        machineId: other.id,
      });
    });

    it("ends cancelled by the sweep when its cancel stopped halfway", async ({
      expect,
    }) => {
      const job = await start(w);
      const command = await commandOf(w, job.id);
      await w.commands.withdraw(command.id, "Cancelled before its machine");
      expect(await w.service.reconcile()).toBe(1);
      expect(await jobOf(job.id)).toMatchObject({
        status: "cancelled",
        reason: "Cancelled before its machine",
      });
    });

    it("is not ended by a sweep that read it before it moved", async ({
      expect,
    }) => {
      const other = await target();
      const job = await start(w);
      const command = await commandOf(w, job.id);
      let raced = false;
      // The sweep has read the job on its old command, and asks what became
      // of that command: the move lands in between.
      const service = w.service as unknown as {
        commandRows: { findMany: (...args: unknown[]) => Promise<unknown> };
      };
      const commandRows = service.commandRows;
      service.commandRows = new Proxy(commandRows, {
        get: (rows, key) =>
          key !== "findMany" || raced
            ? Reflect.get(rows, key, rows)
            : async (...args: unknown[]) => {
                raced = true;
                await w.service.move(job.id, other.id);
                return rows.findMany(...args);
              },
      });
      await w.service.reconcile();
      service.commandRows = commandRows;

      expect(raced).toBe(true);
      expect((await w.repos.commands.getById(command.id)).step).toBe(
        "withdrawn",
      );
      expect(await jobOf(job.id)).toMatchObject({
        status: "running",
        machineId: other.id,
      });
    });

    it("is never said lost by the machine it waits for", async ({ expect }) => {
      const job = await start(w);
      // Queued long before the machine's last report, which does not list it.
      await w.repos.jobs.updateById(job.id, {
        queuedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      });
      await setTestRunners(w.alepha, w.machineId, { running: [] });
      expect(await w.service.endLost()).toBe(0);
      expect((await jobOf(job.id)).status).toBe("running");
    });

    it("is cancelled by a freeze, and one its machine picked up is not (#Q6539)", async ({
      expect,
    }) => {
      const picked = await start(w);
      await ack(w, {
        id: (await commandOf(w, picked.id)).id,
        status: "running",
      });
      const other = await target();
      await setTestRunners(w.alepha, other.id, {
        lanes: { write: 1, read: 1, chat: 1 },
      });
      const startThere = () =>
        w.service.start({
          projectId: w.projectId,
          machineId: other.id,
          kind: "agent",
          input,
          startedBy: w.ownerId,
        });
      const waits = await startThere();
      const command = await commandOf(w, waits.id);
      expect((await jobOf(waits.id)).status).toBe("running");
      // Behind it on the same slot: it must not take the place it leaves.
      const behind = await startThere();
      expect(behind.status).toBe("queued");

      const { cancelled } = await w.service.freeze(w.projectId, true);

      expect(await jobOf(waits.id)).toMatchObject({
        status: "cancelled",
        reason: "Cancelled before its machine picked it up",
      });
      expect((await w.repos.commands.getById(command.id)).step).toBe(
        "withdrawn",
      );
      expect((await jobOf(behind.id)).status).toBe("cancelled");
      expect((await jobOf(picked.id)).status).toBe("running");
      expect(cancelled).toBe(2);
    });

    it("keeps running when its machine picks it up during a freeze (#Q6539)", async ({
      expect,
    }) => {
      const job = await start(w);
      const command = await commandOf(w, job.id);
      const service = w.service as unknown as {
        queueService: {
          cancelUnclaimed: (...args: unknown[]) => Promise<boolean>;
        };
      };
      const queue = service.queueService;
      const cancel = queue.cancelUnclaimed.bind(queue);
      queue.cancelUnclaimed = async (...args) => {
        await ack(w, { id: command.id, status: "running" });
        return cancel(...args);
      };
      const { cancelled } = await w.service.freeze(w.projectId, true);
      queue.cancelUnclaimed = cancel;

      expect(cancelled).toBe(0);
      expect((await jobOf(job.id)).status).toBe("running");
    });

    it("is cancelled when it was sent to its machine since the freeze read it as queued (#Q6539)", async ({
      expect,
    }) => {
      const job = await start(w);
      const queue = (
        w.service as unknown as {
          queueService: {
            cancel: (
              id: string,
              by?: string,
              options?: { read?: unknown },
            ) => Promise<unknown>;
          };
        }
      ).queueService;
      const cancel = queue.cancel.bind(queue);
      let reads = 0;
      queue.cancel = async (id, by, options) => {
        reads++;
        return reads === 1
          ? cancel(id, by, {
              ...options,
              read: { ...(await jobOf(id)), status: "queued" },
            })
          : cancel(id, by, options);
      };
      const { cancelled } = await w.service.freeze(w.projectId, true);
      queue.cancel = cancel;

      expect(reads).toBe(2);
      expect(cancelled).toBe(1);
      expect((await jobOf(job.id)).status).toBe("cancelled");
    });

    it("keeps running when it was queued as the freeze began and its machine has picked it up since (#Q6539)", async ({
      expect,
    }) => {
      const running = await start(w);
      await ack(w, {
        id: (await commandOf(w, running.id)).id,
        status: "running",
      });
      const behind = await start(w);
      expect(behind.status).toBe("queued");
      const queue = (
        w.service as unknown as {
          queueService: {
            cancelUnclaimed: (...args: unknown[]) => Promise<boolean>;
          };
        }
      ).queueService;
      const cancel = queue.cancelUnclaimed.bind(queue);
      queue.cancelUnclaimed = async (...args) => {
        await w.repos.jobs.updateById(behind.id, {
          status: "running",
          startedAt: new Date().toISOString(),
          commandId: (await commandOf(w, running.id)).id,
        });
        return cancel(...args);
      };
      const { cancelled } = await w.service.freeze(w.projectId, true);
      queue.cancelUnclaimed = cancel;

      expect(cancelled).toBe(0);
      expect((await jobOf(behind.id)).status).toBe("running");
      const sent = await w.repos.commands.findMany({
        where: { machineId: { eq: w.machineId } },
      });
      expect(sent.map((command) => command.kind)).not.toContain("job-cancel");
    });

    it("reads as waiting for its machine until the pickup, on its page and in the lists", async ({
      expect,
    }) => {
      const jobs = w.alepha.inject(HostJobController);
      const job = await start(w);
      const read = async () =>
        (await jobs.present([await jobOf(job.id)]))[0]?.awaitsMachine;
      expect(await read()).toBe(true);
      await ack(w, {
        id: (await commandOf(w, job.id)).id,
        status: "running",
      });
      expect(await read()).toBeUndefined();
    });
  });

  it("pokes a running Claude Code job with a job-message naming its job-run, refused where its agent reads no message, and lists the pokes (#Q4456)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await ack(w, { id: command.id, status: "running" });
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(row.status).toBe("running");

    // A machine whose agent does not report it reads no message.
    const tools = [
      { name: "claude", kind: "agent" as const, found: true, signedIn: true },
    ];
    await setTestRunners(w.alepha, w.machineId, { tools });
    expect(w.service.pokeable(row, tools)).toBe(false);
    await expect(w.service.poke(job.id, "Wake up.")).rejects.toThrow(
      "takes no message",
    );

    const reading = [{ ...tools[0]!, messages: true }];
    await setTestRunners(w.alepha, w.machineId, { tools: reading });
    expect(w.service.pokeable(row, reading)).toBe(true);
    // A bot's JSON run is read whole at its end: no poke.
    expect(
      w.service.pokeable(
        { ...row, input: { ...row.input, output: "json" } },
        reading,
      ),
    ).toBe(false);

    await w.service.poke(job.id, "  Read the state yourself.  ", w.ownerId);
    const [sent] = await w.repos.commands.findMany({
      where: { kind: { eq: "job-message" } },
    });
    expect(sent?.payload).toMatchObject({
      jobCommandId: command.id,
      message: "Read the state yourself.",
    });
    expect(sent?.requestedBy).toBe(w.ownerId);
    expect(w.transport.pushed.at(-1)).toMatchObject({
      machineId: w.machineId,
      frame: {
        type: "command",
        id: sent?.id,
        kind: "job-message",
        payload: {
          jobCommandId: command.id,
          message: "Read the state yourself.",
        },
      },
    });

    const pokes = await w.service.pokesOf(row);
    expect(pokes.map((it) => [it.message, it.by])).toEqual([
      ["Read the state yourself.", w.ownerId],
    ]);

    await ack(w, { id: command.id, status: "done" });
    await expect(w.service.poke(job.id, "Still there?")).rejects.toThrow(
      "Only a running job",
    );
  });

  it("mints the job key at the spec pull, then on the end emits host:job:ended and revokes it", async ({
    expect,
  }) => {
    const port = w.alepha.inject(HostJobs);
    const ended: string[] = [];
    w.alepha.events.on("host:job:ended", ({ job }) => {
      ended.push(job.status);
    });
    const job = await port.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { ...input, key: { feedbackId: 4 } },
      startedBy: w.ownerId,
    });
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    const spec = await w.service.spec(row, "https://lore.test");
    expect(spec).toMatchObject({
      kind: "agent",
      agent: "claude",
      mcpUrl: "https://lore.test/mcp",
      workspace: "triage",
    });
    // Bay's adapter builds the command line: none of Claude's vocabulary
    // travels (#Q4219).
    for (const gone of [
      "profile",
      "maxTurns",
      "allowedTools",
      "disallowedTools",
      "permissionMode",
      "egress",
      "image",
    ]) {
      expect(spec).not.toHaveProperty(gone);
    }
    // The project's directory on the machine is its slug (#Q4218).
    expect(spec.project).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
    expect(spec).not.toHaveProperty("repository");
    expect(String(spec.key)).toMatch(/^ak_lorejob_/);
    const command = await commandOf(w, job.id);
    await ack(w, { id: command.id, status: "failed" });
    expect(ended).toEqual(["failed"]);
    const keys = await w.repos.keys.findMany({
      where: { jobId: { eq: job.id } },
    });
    expect(keys).toHaveLength(1);
    expect(keys[0]?.revokedAt).toBeDefined();
  });

  it("walks the chain a job was started by, and holds nothing for a job it does not know", async ({
    expect,
  }) => {
    const parent = await start(w);
    const child = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { ...input, workspace: "child" },
      startedByJobId: parent.id,
    });
    const row = await w.repos.jobs.getOne({ where: { id: { eq: child.id } } });
    expect(row.startedByJobId).toBe(parent.id);
    expect(await w.service.chainHolds(child.id, "agent")).toBe(true);
    expect(
      await w.service.chainHolds(
        "00000000-0000-4000-8000-000000000000",
        "agent",
      ),
    ).toBe(false);
  });

  it("times a job-run by its job's own timeout plus a margin, and fails it timed_out past that, not at Bay's twelve-hour ceiling (#Q4718)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    expect(command.timeoutSeconds).toBe(
      input.timeoutSeconds + HostJobService.RUN_MARGIN_SECONDS,
    );
    await ack(w, { id: command.id, status: "running" });
    const running = await commandOf(w, job.id);
    const from = Date.parse(running.runningAt!);
    // Within its time plus the margin: still Bay's to end.
    expect(await w.commands.sweep(from + 1499 * 1000)).toBe(0);
    expect(
      (await w.repos.jobs.getOne({ where: { id: { eq: job.id } } })).status,
    ).toBe("running");
    // Past it: timed out, with the time it was given.
    expect(await w.commands.sweep(from + 1501 * 1000)).toBe(1);
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.status).toBe("timed_out");
    expect(ended.reason).toBe(
      "The machine did not end the command within 1500 s",
    );
  });

  it("sends a job's idle window when it has one (#Q4718)", async ({
    expect,
  }) => {
    const job = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { ...input, idleSeconds: 1800 },
    });
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(await w.service.spec(row, "https://lore.test")).toMatchObject({
      idleSeconds: 1800,
    });
    // A job with none leaves Bay its default.
    const plain = await start(w);
    const plainRow = await w.repos.jobs.getOne({
      where: { id: { eq: plain.id } },
    });
    expect(
      await w.service.spec(plainRow, "https://lore.test"),
    ).not.toHaveProperty("idleSeconds");
  });

  it("sends a disposable source only to a Bay that takes it, >= 1.4.0 (#Q5748)", async ({
    expect,
  }) => {
    const job = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: {
        ...input,
        source: {
          mode: "write",
          branch: "lore/land",
          resume: true,
          disposable: true,
        },
      },
    });
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    const sourceOn = async (version: string) => {
      await w.repos.machines.updateById(w.machineId, { version });
      return (
        (await w.service.spec(row, "https://lore.test")) as {
          source?: Record<string, unknown>;
        }
      ).source;
    };
    // An older Bay refuses the field: the run goes out resumed only.
    const old = await sourceOn("1.3.0-138-gfd7af051f");
    expect(old).toMatchObject({ branch: "lore/land", resume: true });
    expect(old).not.toHaveProperty("disposable");
    expect(await sourceOn("1.4.0")).toMatchObject({ disposable: true });
    expect(await sourceOn("1.4.0-3-gabcdef1")).toMatchObject({
      disposable: true,
    });
    expect(await sourceOn("dev")).toMatchObject({ disposable: true });
  });

  it("sends lore.json's setup from the default branch to a Bay that takes it, >= 1.5.0, for a checkout of a Lore repository (#Q5851)", async ({
    expect,
  }) => {
    await w.repos.projects.updateById(w.projectId, {
      repositoryUrl: "https://lore.test/acme.git",
      repositoryProvider: "lore",
    });
    const forges = w.alepha.inject(CodeForgeRegistry);
    const lore = forges.get("lore");
    forges.register({
      id: "lore",
      label: "Lore",
      requiresAccount: false,
      listRepositories: async () => [],
      getRepository: async () => {
        throw new Error("unused");
      },
      mintGitToken: async () => {
        throw new Error("unused");
      },
      verifyWebhook: async () => false,
      projectConfig: async () => ({ setup: "yarn install --immutable" }),
    });
    try {
      const sourceOf = async (
        mode: "none" | "read" | "write",
        version: string,
        lane?: "chat",
      ) => {
        const job = await w.service.start({
          projectId: w.projectId,
          machineId: w.machineId,
          kind: "agent",
          input: {
            ...input,
            ...(lane ? { lane } : {}),
            source:
              mode === "write"
                ? { mode, branch: `q/${Math.floor(Math.random() * 1e6)}` }
                : { mode },
          },
        });
        const row = await w.repos.jobs.getOne({
          where: { id: { eq: job.id } },
        });
        await w.repos.machines.updateById(w.machineId, { version });
        return (
          (await w.service.spec(row, "https://lore.test")) as {
            source?: Record<string, unknown>;
          }
        ).source;
      };
      expect(await sourceOf("write", "1.5.0")).toMatchObject({
        setup: "yarn install --immutable",
      });
      expect(await sourceOf("read", "dev")).toMatchObject({
        setup: "yarn install --immutable",
      });
      expect(await sourceOf("write", "1.4.0")).not.toHaveProperty("setup");
      expect(await sourceOf("none", "1.5.0")).toBeUndefined();
      // A chat reads code and installs nothing.
      // A chat that writes works in a worktree like a prompt's (#Q6491).
      expect(await sourceOf("write", "1.8.0", "chat")).toMatchObject({
        setup: "yarn install --immutable",
      });
      expect(await sourceOf("read", "1.5.0", "chat")).not.toHaveProperty(
        "setup",
      );
    } finally {
      if (lore) forges.register(lore);
    }
  });

  it("says when a silent job is poked and stopped, from what Bay writes (#Q6544)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const row = () => w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    let offset = 0;
    const write = async (data: string) => {
      await w.service.appendLog(w.machine, {
        type: "log" as const,
        id: command.id,
        stream: "stderr" as const,
        offset,
        data,
      });
      offset += data.length;
    };
    await write("one\n");
    const old = "2026-01-01T00:00:00.000Z";
    await w.repos.jobs.updateById(job.id, { lastEventAt: old });
    // A line of Bay's own is not the job writing.
    await write("bay: 10:00:00.000 cgroup ready\n");
    expect(await row()).toMatchObject({ lastEventAt: old });
    expect((await row()).idlePokedAt).toBeFalsy();
    await write("bay: no output for 20 min: the agent was poked\n");
    expect((await row()).lastEventAt).toBe(old);
    const pokedAt = (await row()).idlePokedAt;
    expect(pokedAt).toBeTruthy();
    // The job writes again: Bay pokes it once, so the poke stays.
    await write("two\n");
    expect((await row()).lastEventAt).not.toBe(old);
    expect((await row()).idlePokedAt).toBe(pokedAt);
  });

  it("stamps when a running job's log last moved, at most every few seconds (#Q4718)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const frame = (offset: number, data: string) => ({
      type: "log" as const,
      id: command.id,
      stream: "stderr" as const,
      offset,
      data,
    });
    const lastEventAt = async () =>
      (await w.repos.jobs.getOne({ where: { id: { eq: job.id } } }))
        .lastEventAt;
    expect(await lastEventAt()).toBeUndefined();
    await w.service.appendLog(w.machine, frame(0, "one\n"));
    const first = await lastEventAt();
    expect(first).toBeDefined();
    // A frame right after it writes nothing: the stamp is not that fine.
    const old = "2026-01-01T00:00:00.000Z";
    await w.repos.jobs.updateById(job.id, { lastEventAt: old });
    await w.service.appendLog(w.machine, frame(4, "two\n"));
    const second = await lastEventAt();
    expect(second).not.toBe(old);
    await w.service.appendLog(w.machine, frame(8, "three\n"));
    expect(await lastEventAt()).toBe(second);
    // job_get and job_list read it.
    const [listed] = await w.alepha
      .inject(HostJobController)
      .present([await w.repos.jobs.getOne({ where: { id: { eq: job.id } } })]);
    expect(listed!.lastEventAt).toBe(second);
  });

  it("keeps a steady log frame in one write and no read, once the socket knows its job (#Q4757)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const frame = (offset: number, data: string) => ({
      type: "log" as const,
      id: command.id,
      stream: "stdout" as const,
      offset,
      data,
    });
    const known = new Map<string, HostLogJob>();
    await w.service.appendLog(w.machine, frame(0, "one\n"), known);
    expect(known.get(command.id)?.jobId).toBe(job.id);

    // Every repository statement announces itself; the frame's own write is
    // the one raw statement, counted by the subclass.
    const statements: string[] = [];
    const off = [
      w.alepha.events.on("repository:read:before", ({ tableName }) => {
        statements.push(`read ${tableName}`);
      }),
      w.alepha.events.on("repository:create:before", ({ tableName }) => {
        statements.push(`create ${tableName}`);
      }),
      w.alepha.events.on("repository:update:before", ({ tableName }) => {
        statements.push(`update ${tableName}`);
      }),
    ];
    const kept = w.alepha.inject(CountingHostJobLogService);
    kept.frames = 0;
    await w.service.appendLog(w.machine, frame(4, "two\n"), known);
    for (const it of off) it();

    expect(statements).toEqual([]);
    expect(kept.frames).toBe(1);
    expect((await w.service.readLog(job.id)).stdout).toBe("one\ntwo\n");
  });

  it("keeps offsets across a reconnect's rewind: a repeated frame changes nothing, a longer one wins, a shorter one loses (#Q4757)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const frame = (offset: number, data: string) => ({
      type: "log" as const,
      id: command.id,
      stream: "stdout" as const,
      offset,
      data,
    });
    const known = new Map<string, HostLogJob>();
    await w.service.appendLog(w.machine, frame(0, "one\n"), known);
    await w.service.appendLog(w.machine, frame(4, "two\nthree\n"), known);
    // The rewind sends the last frames again: the same, then one at the
    // same offset carrying more, then one carrying less.
    await w.service.appendLog(w.machine, frame(4, "two\nthree\n"), known);
    await w.service.appendLog(w.machine, frame(0, "one\ntwo\n"), known);
    await w.service.appendLog(w.machine, frame(0, "o"), known);

    const rows = await w.repos.logs.findMany({
      where: { jobId: { eq: job.id } },
      orderBy: [{ column: "offset", direction: "asc" }],
    });
    expect(rows.map((row) => [row.offset, row.data])).toEqual([
      [0, "one\ntwo\n"],
      [4, "two\nthree\n"],
    ]);
    expect((await w.service.readLog(job.id)).stdout).toBe("one\ntwo\nthree\n");
  });

  it("writes nothing for a frame that lands after a cancel or after the log was archived, even when the socket still knows the job (#Q4757)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const frame = (offset: number, data: string) => ({
      type: "log" as const,
      id: command.id,
      stream: "stdout" as const,
      offset,
      data,
    });
    const known = new Map<string, HostLogJob>();
    await w.service.appendLog(w.machine, frame(0, "one\n"), known);

    // Cancelled by another isolate: the socket's map still names the job.
    await w.repos.jobs.updateById(job.id, { status: "cancelled" });
    await w.service.appendLog(w.machine, frame(4, "late\n"), known);
    expect(
      (await w.repos.logs.findMany({ where: { jobId: { eq: job.id } } })).map(
        (row) => row.data,
      ),
    ).toEqual(["one\n"]);

    // Ended and archived: its rows are gone, and a late frame brings none back.
    await w.repos.jobs.updateById(job.id, { status: "running" });
    await ack(w, { id: command.id, status: "done" });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.logFileId).toBeDefined();
    const lastEventAt = ended.lastEventAt;
    await w.service.appendLog(w.machine, frame(8, "later\n"), known);
    expect(
      await w.repos.logs.findMany({ where: { jobId: { eq: job.id } } }),
    ).toHaveLength(0);
    expect(
      (await w.repos.jobs.getOne({ where: { id: { eq: job.id } } }))
        .lastEventAt,
    ).toBe(lastEventAt);
  });

  it("tells the project's machine:read members each status a job goes through, ids and status only (#Q4760)", async ({
    expect,
  }) => {
    const feed = w.alepha.inject(RecordingMemberFeed);
    const background = w.alepha.inject(BackgroundTaskProvider);
    const statuses = () =>
      feed.frames
        .filter((it) => it.frame.kind === "job.changed")
        .map((it) => it.frame.data.status);

    const job = await start(w);
    await background.flush();
    // Queued, then claimed by the machine's free slot at once. Each frame is
    // sent by a deferred task of its own, so the two leave in either order
    // (#Q6213): a reader takes a frame as a hint and reads the job again.
    expect(statuses()).toHaveLength(2);
    expect(new Set(statuses())).toEqual(new Set(["queued", "running"]));
    const queued = feed.frames.find(
      (it) =>
        it.frame.kind === "job.changed" && it.frame.data.status === "queued",
    );
    expect(queued!.frame.data).toEqual({
      projectId: w.projectId,
      machineId: w.machineId,
      jobId: job.id,
      status: "queued",
    });
    expect(queued!.userIds).toContain(w.ownerId);

    const command = await commandOf(w, job.id);
    await ack(w, { id: command.id, status: "done" });
    await background.flush();
    expect(statuses().at(-1)).toBe("succeeded");
  });

  it("reads who hears of the jobs once for a message that moves many, on a lent machine too (#Q5937)", async ({
    expect,
  }) => {
    const background = w.alepha.inject(BackgroundTaskProvider);
    const rules = w.alepha.inject(RuntimeRulesProvider);
    const violations = w.alepha.inject(RuntimeViolationRecorder);
    const feed = w.alepha.inject(RecordingMemberFeed);
    // The machine is `w.projectId`'s, lent to the project the jobs are of.
    const borrower = await createTestProject(w.alepha);
    await w.repos.loans.create({
      machineId: w.machineId,
      projectId: borrower.id,
    });
    const outsider = await w.alepha.inject(DeployTestEntities).users.create({});
    await createTestMemberByProjectId(w.alepha, borrower.id, outsider.id, {
      rank: "nobody",
    });
    const parent = await w.service.start({
      projectId: borrower.id,
      machineId: w.machineId,
      kind: "agent",
      input,
      startedBy: borrower.createdBy,
    });
    const command = await commandOf(w, parent.id);
    const children: string[] = [];
    for (let i = 0; i < 12; i++) {
      const child = await w.repos.jobs.create({
        projectId: borrower.id,
        machineId: w.machineId,
        kind: "ci",
        status: "queued",
        parentJobId: parent.id,
        input: { timeoutSeconds: 120 },
        queuedAt: w.alepha.inject(DateTimeProvider).nowISOString(),
      });
      children.push(child.id);
    }
    await background.flush();
    feed.frames.length = 0;
    violations.clear();
    rules.options.coldStart = false;

    // The parent's end cancels its children, all in the machine's one message.
    await w.alepha.context.run(() =>
      rules.runUnit(
        {
          kind: "message",
          route: "/ws/machines",
          overrides: w.alepha.inject(MachineSocketController).socket.options
            .rules,
        },
        async () => {
          await ack(w, { id: command.id, status: "done" });
          await background.flush();
        },
      ),
    );

    // The members are read once per project, whatever the jobs. What each
    // job's own end reads and writes (its row, its log, its key) repeats, one
    // job at a time: the socket's exception says why (#Q6091).
    expect(violations.of("db.repeated-query")).toEqual([]);

    const changed = feed.frames.filter((it) => it.frame.kind === "job.changed");
    expect(changed).toHaveLength(13);
    expect(new Set(changed.map((it) => it.frame.data.jobId))).toEqual(
      new Set([parent.id, ...children]),
    );
    for (const { userIds, frame } of changed) {
      expect(frame.data.status).toBe(
        frame.data.jobId === parent.id ? "succeeded" : "cancelled",
      );
      expect(new Set(userIds)).toEqual(
        new Set([w.ownerId, borrower.createdBy]),
      );
    }

    // The next message asks again: a member who left hears of nothing more.
    await w.alepha
      .inject(ProjectSecurityService)
      .members.deleteMany({ userId: { eq: borrower.createdBy } });
    feed.frames.length = 0;
    const next = await w.repos.jobs.getOne({
      where: { id: { eq: parent.id } },
    });
    await w.alepha.context.run(async () => {
      w.alepha.inject(HostJobStateService).announce(next, next.status);
      await background.flush();
    });
    expect(feed.frames.map((it) => it.userIds)).toEqual([[w.ownerId]]);
  });

  it("ends every other job of the message when one job's end fails, the parent's too (#Q6091)", async ({
    expect,
  }) => {
    const parent = await start(w);
    const command = await commandOf(w, parent.id);
    const children: string[] = [];
    for (let i = 0; i < 3; i++) {
      const child = await w.repos.jobs.create({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "ci",
        status: "queued",
        parentJobId: parent.id,
        input: { timeoutSeconds: 120 },
        queuedAt: w.alepha.inject(DateTimeProvider).nowISOString(),
      });
      children.push(child.id);
    }
    const ended: string[] = [];
    w.alepha.events.on("host:job:ended", ({ job }) => {
      ended.push(job.id);
      if (job.id === parent.id || job.id === children[0]) {
        throw new AlephaError("The end's listener failed");
      }
    });

    await ack(w, { id: command.id, status: "done" }).catch(() => {});

    expect(ended).toEqual([parent.id, ...children]);
    const rows = await w.repos.jobs.findMany({
      where: { parentJobId: { eq: parent.id } },
    });
    expect(rows.map((it) => it.status)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
  });

  it("reads a step a session card cut back whole from the job's log (#Q5878)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    // Past `rich`'s 65,535 characters, which the response must allow.
    const output = Array.from(
      { length: 50 },
      (_, i) => `line ${i} ${"x".repeat(2000)}`,
    ).join("\n");
    const data = `${[
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "Bash",
              input: { command: "yarn v" },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "toolu_1", content: output },
          ],
        },
      }),
    ].join("\n")}\n`;
    // In frames, as Bay sends a long line: one row holds 64 KB at most.
    for (let offset = 0; offset < data.length; offset += 50_000) {
      await w.service.appendLog(w.machine, {
        type: "log",
        id: command.id,
        stream: "stdout",
        offset,
        data: data.slice(offset, offset + 50_000),
      });
    }
    const owner = { id: w.ownerId, roles: ["user"] };
    const read = await w.alepha
      .inject(HostJobController)
      .getJobSteps.run(
        { params: { jobId: job.id }, query: { ids: "toolu_1,toolu_2" } },
        { user: owner },
      );
    expect(read.steps).toEqual([{ id: "toolu_1", name: "Bash", output }]);
  });

  it("lists one kind of a project's jobs when asked, filtered by the server (#Q4760)", async ({
    expect,
  }) => {
    const job = await start(w);
    expect(
      (await w.service.listFor(w.projectId, 10, "agent")).map((it) => it.id),
    ).toEqual([job.id]);
  });

  it("lists the jobs in flight and those ended since a time, brief without the prompt text and the reply, for the header (#Q4817)", async ({
    expect,
  }) => {
    const running = await start(w);
    const queued = await start(w);
    const recent = await start(w);
    const old = await start(w);
    await w.repos.jobs.updateById(recent.id, {
      status: "succeeded",
      endedAt: "2026-12-10T10:10:00.000Z",
      result: "Done.",
    });
    await w.repos.jobs.updateById(old.id, {
      status: "failed",
      endedAt: "2026-12-10T09:00:00.000Z",
    });
    const since = "2026-12-10T10:00:00.000Z";
    expect(
      (await w.service.listFor(w.projectId, 50, "agent", since))
        .map((it) => it.id)
        .sort(),
    ).toEqual([running.id, queued.id, recent.id].sort());

    const owner = { id: w.ownerId, roles: ["user"] };
    const list = w.alepha.inject(HostJobController).listProjectJobs;
    const brief = await list.run(
      {
        params: { projectId: w.projectId },
        query: { kind: "agent", endedSince: since, brief: true },
      },
      { user: owner },
    );
    const ended = brief.items.find((it) => it.id === recent.id);
    expect(ended?.input.prompt).toBeUndefined();
    expect(ended?.input.timeoutSeconds).toBe(900);
    expect(ended?.result).toBeUndefined();
    // Whole without `brief`: the job page reads them.
    const whole = await list.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: owner },
    );
    const full = whole.items.find((it) => it.id === recent.id);
    expect(full?.input.prompt).toBe("Triage the inbox.");
    expect(full?.result).toBe("Done.");
    expect(whole.items).toHaveLength(4);
  });

  it("excludes chat-session jobs when excludeChat is set, without dropping rows whose subjectType is null (#Q4925)", async ({
    expect,
  }) => {
    const plain = await start(w);
    const quest = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      subjectType: "quest",
      subjectId: "42",
      input: { prompt: "Work #Q42", timeoutSeconds: 900, hostLogin: true },
      startedBy: w.ownerId,
    });
    const chat = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      subjectType: "chat_session",
      subjectId: "room-1",
      input: {
        prompt: "Chat session",
        lane: "chat",
        timeoutSeconds: 900,
        hostLogin: true,
      },
      startedBy: w.ownerId,
    });

    const filtered = await w.service.listFor(
      w.projectId,
      2,
      "agent",
      undefined,
      {
        excludeChat: true,
      },
    );
    // Limit 2 still returns both non-chat jobs: chat_session is filtered in SQL.
    expect(filtered.map((it) => it.id).sort()).toEqual(
      [plain.id, quest.id].sort(),
    );

    // Combine endedSince (OR #1) with excludeChat (OR #2) inside AND.
    const withWindow = await w.service.listFor(
      w.projectId,
      50,
      "agent",
      "2026-12-10T10:00:00.000Z",
      { excludeChat: true },
    );
    expect(withWindow.map((it) => it.id).sort()).toEqual(
      [plain.id, quest.id].sort(),
    );

    const owner = { id: w.ownerId, roles: ["user"] };
    const list = w.alepha.inject(HostJobController).listProjectJobs;
    const header = await list.run(
      {
        params: { projectId: w.projectId },
        query: { kind: "agent", excludeChat: true },
      },
      { user: owner },
    );
    expect(header.items.map((it) => it.id).sort()).toEqual(
      [plain.id, quest.id].sort(),
    );

    // Without excludeChat (Settings > Prompts > Jobs), chat-session jobs stay visible.
    const all = await list.run(
      { params: { projectId: w.projectId }, query: { kind: "agent" } },
      { user: owner },
    );
    expect(all.items.map((it) => it.id).sort()).toEqual(
      [plain.id, quest.id, chat.id].sort(),
    );
  });

  it("sends an agent job its agent and model (#Q4219)", async ({ expect }) => {
    const job = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { ...input, agent: "claude", model: "claude-sonnet-5-5" },
    });
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    const spec = await w.service.spec(row, "https://lore.test");
    expect(spec).toMatchObject({
      kind: "agent",
      agent: "claude",
      model: "claude-sonnet-5-5",
      timeoutSeconds: 900,
    });
  });

  it("keeps a run's start and its latest part past Bay's cap, says where the middle went, and moves lastEventAt with the tail (#Q4910)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    const frame = (offset: number, data: string, head?: number) => ({
      type: "log" as const,
      id: command.id,
      stream: "stdout" as const,
      offset,
      data,
      ...(head !== undefined ? { head } : {}),
    });
    await w.service.appendLog(w.machine, frame(0, "start\n"));
    // The first frame past the cap says so; every tail frame names the head.
    const head = 6;
    const line = "x".repeat(16 * 1024 - 1) + "\n";
    const keep = HostJobService.TAIL_KEEP_BYTES;
    const frames = Math.ceil((keep * 2) / line.length);
    const first = head + 10 * 1024 * 1024;
    for (let i = 0; i < frames; i++) {
      await w.service.appendLog(w.machine, {
        ...frame(first + i * line.length, line, head),
        ...(i === 0 ? { truncated: true } : {}),
      });
    }
    const end = first + frames * line.length;
    await w.service.appendLog(w.machine, frame(end, "last\n", head));
    const rows = await w.repos.logs.findMany({
      where: { jobId: { eq: job.id } },
    });
    // The head row stays; the tail holds about TAIL_KEEP_BYTES, not all.
    expect(rows.some((row) => row.offset === 0)).toBe(true);
    const tailBytes = rows
      .filter((row) => row.offset >= head)
      .reduce((sum, row) => sum + row.data.length, 0);
    expect(tailBytes).toBeGreaterThanOrEqual(keep - line.length);
    expect(tailBytes).toBeLessThanOrEqual(
      keep + HostJobService.TAIL_TRIM_EVERY,
    );
    const log = await w.service.readLog(job.id);
    expect(log.stdout.startsWith("start\n[lore] ")).toBe(true);
    expect(log.stdout).toContain("MB left out");
    expect(log.stdout.endsWith("x\nlast\n")).toBe(true);
    expect(log.next.stdout).toBe(end + 5);
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(row.logTruncated).toBe(true);
    // A frame of the tail moves lastEventAt like any other.
    const old = new Date(Date.now() - 60_000).toISOString();
    await w.repos.jobs.updateById(job.id, { lastEventAt: old });
    await w.service.appendLog(w.machine, frame(end + 5, "later\n", head));
    const moved = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(moved.lastEventAt! > old).toBe(true);
  });

  it("flags a job still running an hour after its last step and pokes it once (#Q4910)", async ({
    expect,
  }) => {
    const job = await start(w);
    const command = await commandOf(w, job.id);
    await ack(w, { id: command.id, status: "running" });
    await setTestRunners(w.alepha, w.machineId, {
      tools: [{ name: "claude", kind: "agent", found: true, messages: true }],
    });
    let lastStepAt = new Date(Date.now() - 20 * 60_000).toISOString();
    let done = 2;
    w.alepha.inject(AgentJobSteps).register({
      read: async (jobs) =>
        new Map(
          jobs.map((it) => [
            it.id,
            {
              unit: "quest" as const,
              total: 2,
              done,
              quests: [],
              pending: [],
              lastStepAt,
              stepTimes: [lastStepAt],
            },
          ]),
        ),
    });
    // What job_list and the pages are given: the rows as resources.
    const listed = async () =>
      (
        await w.alepha
          .inject(HostJobController)
          .present([
            await w.repos.jobs.getOne({ where: { id: { eq: job.id } } }),
          ])
      )[0];

    // Twenty minutes after the last step: nothing yet.
    expect(await w.service.pokeOverruns()).toBe(0);
    expect((await listed())?.overrun).toBeUndefined();

    // Steps left: never flagged, however long.
    lastStepAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
    done = 1;
    expect(await w.service.pokeOverruns()).toBe(0);
    expect((await listed())?.overrun).toBeUndefined();

    // Every step done three hours ago: flagged, and poked once.
    done = 2;
    expect((await listed())?.overrun).toMatchObject({ lastStepAt });
    expect((await listed())?.overrun?.minutes).toBeGreaterThanOrEqual(179);
    expect(await w.service.pokeOverruns()).toBe(1);
    await w.service.sweep();
    expect(await w.service.pokeOverruns()).toBe(0);
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    const pokes = await w.service.pokesOf(row);
    expect(pokes.map((it) => it.message)).toEqual([
      HostJobService.OVERRUN_POKE,
    ]);
  });

  it("marks an agent job ending with a CLI error banner (e.g. NOT_FOUND 404) as failed even on exit 0 (#Q5439)", async ({
    expect,
  }) => {
    await setTestRunners(w.alepha, w.machineId, {
      tools: [
        { name: "antigravity", kind: "agent", found: true, signedIn: true },
      ],
    });
    const job = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { ...input, agent: "antigravity" },
      startedBy: w.ownerId,
    });
    const command = await commandOf(w, job.id);
    await ack(w, { id: command.id, status: "running" });
    const banner = "⚠ NOT_FOUND (code 404): Requested entity was not found.";
    await finish(w, command.id, {
      status: "done",
      exitCode: 0,
      result: banner,
    });
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });
    expect(ended.status).toBe("failed");
    expect(ended.reason).toBe(banner);
    expect(ended.result).toBe(banner);

    // Non-ACP agents (e.g. Claude) quoting the banner in a reply still succeed.
    await setTestRunners(w.alepha, w.machineId, {
      tools: [{ name: "claude", kind: "agent", found: true, signedIn: true }],
    });
    const claudeJob = await start(w);
    const claudeCmd = await commandOf(w, claudeJob.id);
    await ack(w, { id: claudeCmd.id, status: "running" });
    await finish(w, claudeCmd.id, {
      status: "done",
      exitCode: 0,
      result: banner,
    });
    const claudeEnded = await w.repos.jobs.getOne({
      where: { id: { eq: claudeJob.id } },
    });
    expect(claudeEnded.status).toBe("succeeded");
  });

  it("archives a truncated agent log with a gapLine and mid-JSON boundary cuts without logging unparsable errors (#Q5428)", async ({
    expect,
  }) => {
    const logged: Array<{ message: string; data: unknown }> = [];
    w.alepha.events.on("log:entry", ({ entry }) => {
      if (entry.level === "ERROR") {
        logged.push({ message: String(entry.message), data: entry.data });
      }
    });

    await setTestRunners(w.alepha, w.machineId, {
      tools: [
        { name: "antigravity", kind: "agent", found: true, signedIn: true },
      ],
    });
    const job = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { ...input, agent: "antigravity" },
      startedBy: w.ownerId,
    });
    const command = await commandOf(w, job.id);
    const headData = `${JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Started" },
        },
      },
    })}\n{"jsonrpc":"2.0","method":"session/update","cut`;
    const headBytes = Buffer.byteLength(headData);
    await w.service.appendLog(w.machine, {
      type: "log",
      id: command.id,
      stream: "stdout",
      offset: 0,
      data: headData,
    });
    const tailData = `ted":"fragment"}\n${JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Finished" },
        },
      },
    })}\n`;
    await w.service.appendLog(w.machine, {
      type: "log",
      id: command.id,
      stream: "stdout",
      offset: headBytes + 2 * 1024 * 1024,
      data: tailData,
      head: headBytes,
      truncated: true,
    });

    await ack(w, { id: command.id, status: "running" });
    await ack(w, { id: command.id, status: "done" });

    expect(logged).toEqual([]);
    const archived = await w.service.readLog(job.id);
    expect(archived.stdout).toContain("MB left out:");
    expect(archived.stdout).toContain("Finished");
  });
});

describe("HostJobService.prunePrompts (#Q4930)", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
  });

  const DAY = 86_400_000;

  /** A job row as it stands once ended `daysAgo` days ago, or still live. */
  const row = (
    id: string,
    status:
      | "queued"
      | "running"
      | "succeeded"
      | "failed"
      | "cancelled"
      | "timed_out",
    daysAgo: number | undefined,
  ) => {
    const now = w.alepha.inject(DateTimeProvider).nowMillis();
    return {
      id,
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent" as const,
      status,
      input: {
        agent: "claude",
        model: "opus",
        workspace: "triage",
        prompt: "x".repeat(12_000),
        timeoutSeconds: 900,
        source: { mode: "read" as const },
      },
      queuedAt: new Date(now - 100 * DAY).toISOString(),
      prompt: "work-quest",
      promptHash: "abc",
      result: "Shipped.",
      ...(daysAgo === undefined
        ? {}
        : { endedAt: new Date(now - daysAgo * DAY).toISOString() }),
    };
  };

  const inputOf = async (id: string) =>
    (await w.repos.jobs.getOne({ where: { id: { eq: id } } })).input;

  it("clears input.prompt from jobs ended past 90 days, keeping every other key and column, and leaves live and recent jobs alone", async ({
    expect,
  }) => {
    const ids = {
      old: crypto.randomUUID(),
      oldFailed: crypto.randomUUID(),
      recent: crypto.randomUUID(),
      running: crypto.randomUUID(),
      queued: crypto.randomUUID(),
    };
    await w.repos.jobs.createMany([
      row(ids.old, "succeeded", 95),
      row(ids.oldFailed, "timed_out", 91),
      row(ids.recent, "succeeded", 30),
      row(ids.running, "running", undefined),
      row(ids.queued, "queued", undefined),
    ]);

    expect(await w.service.prunePrompts()).toBe(2);

    const old = await w.repos.jobs.getOne({ where: { id: { eq: ids.old } } });
    expect(old.input).toEqual({
      agent: "claude",
      model: "opus",
      workspace: "triage",
      timeoutSeconds: 900,
      source: { mode: "read" },
    });
    expect(old.prompt).toBe("work-quest");
    expect(old.promptHash).toBe("abc");
    expect(old.result).toBe("Shipped.");
    expect((await inputOf(ids.oldFailed)).prompt).toBeUndefined();
    expect((await inputOf(ids.recent)).prompt).toHaveLength(12_000);
    expect((await inputOf(ids.running)).prompt).toHaveLength(12_000);
    expect((await inputOf(ids.queued)).prompt).toHaveLength(12_000);

    // Nothing is selected twice: a second pass clears nothing.
    expect(await w.service.prunePrompts()).toBe(0);
  });

  it("clears at most 500 jobs a pass, in batches, and the next pass takes the rest", async ({
    expect,
  }) => {
    await w.repos.jobs.createMany(
      Array.from({ length: 520 }, () =>
        row(crypto.randomUUID(), "succeeded", 95),
      ),
    );

    expect(await w.service.prunePrompts()).toBe(
      HostJobService.PROMPT_PRUNE_MAX,
    );
    expect(await w.service.prunePrompts()).toBe(20);
    expect(await w.service.prunePrompts()).toBe(0);
  });
});

describe("non-GitHub forge Bay version gating (#Q5721)", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
  });

  const connectForge = (
    provider: "lore" | "gitlab" | "github",
    repositoryId = 101,
  ) =>
    w.repos.projectRepositories.create({
      id: crypto.randomUUID(),
      projectId: w.projectId,
      codeProvider: provider,
      baseUrl:
        provider === "github"
          ? "https://github.com"
          : provider === "gitlab"
            ? "https://gitlab.com"
            : "https://lore.example",
      repositoryId,
      owner: "acme",
      name: "app",
      fullPath: "acme/app",
      defaultBranch: "main",
      connectedAt: new Date().toISOString(),
    });

  it("evaluates Bay minimum version for non-GitHub forge support", ({
    expect,
  }) => {
    expect(HostJobSpecService.supportsOtherForge(undefined)).toBe(false);
    expect(HostJobSpecService.supportsOtherForge("1.2.1")).toBe(false);
    expect(HostJobSpecService.supportsOtherForge("1.3.0-rc.1")).toBe(false);
    expect(HostJobSpecService.supportsOtherForge("1.3.0")).toBe(true);
    expect(HostJobSpecService.supportsOtherForge("1.3.1")).toBe(true);
    expect(HostJobSpecService.supportsOtherForge("1.3.0-4-gabcdef1")).toBe(
      true,
    );
    expect(HostJobSpecService.supportsOtherForge("dev")).toBe(true);
  });

  it("refuses read/write jobs on lore and gitlab repos when Bay < 1.3.0, while allowing none mode, GitHub, and Bay >= 1.3.0 / dev", async ({
    expect,
  }) => {
    for (const provider of ["lore", "gitlab"] as const) {
      await w.repos.projectRepositories.deleteMany({
        projectId: { eq: w.projectId },
      });
      await connectForge(provider, provider === "lore" ? 101 : 102);

      // Pre-1.3.0 Bay refuses write and read jobs with an actionable upgrade message.
      await w.repos.machines.updateById(w.machineId, {
        version: "1.2.1",
        label: "Acme Runner",
      });
      const failedWrite = await w.service.start({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        input: { ...input, source: { mode: "write", branch: "q/1" } },
        startedBy: w.ownerId,
      });
      expect(failedWrite.status).toBe("failed");
      expect(failedWrite.reason).toContain("Acme Runner");
      expect(failedWrite.reason).toContain("1.2.1");
      expect(failedWrite.reason).toContain(">= 1.3.0");
      expect(failedWrite.reason).toContain("upgrade");

      const failedRead = await w.service.start({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        input: { ...input, source: { mode: "read" } },
        startedBy: w.ownerId,
      });
      expect(failedRead.status).toBe("failed");
      expect(failedRead.reason).toContain("1.2.1");

      // source.mode === "none" is still allowed on pre-1.3.0 Bay.
      const allowedNone = await w.service.start({
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        input: { ...input, source: { mode: "none" } },
        startedBy: w.ownerId,
      });
      expect(allowedNone.status).toBe("running");
      await finish(w, (await commandOf(w, allowedNone.id)).id, {
        status: "done",
      });

      // Bay 1.3.0 and "dev" both allow write jobs on non-GitHub forges.
      for (const version of ["1.3.0", "dev"] as const) {
        await w.repos.machines.updateById(w.machineId, { version });
        const allowed = await w.service.start({
          projectId: w.projectId,
          machineId: w.machineId,
          kind: "agent",
          input: { ...input, source: { mode: "write", branch: "q/2" } },
          startedBy: w.ownerId,
        });
        expect(allowed.status).toBe("running");
        await finish(w, (await commandOf(w, allowed.id)).id, {
          status: "done",
        });
      }
    }

    // GitHub-connected repos remain allowed on pre-1.3.0 Bay.
    await w.repos.projectRepositories.deleteMany({
      projectId: { eq: w.projectId },
    });
    await connectForge("github", 103);
    await w.repos.machines.updateById(w.machineId, { version: "1.2.1" });
    const githubWrite = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { ...input, source: { mode: "write", branch: "q/3" } },
      startedBy: w.ownerId,
    });
    expect(githubWrite.status).toBe("running");
    await finish(w, (await commandOf(w, githubWrite.id)).id, {
      status: "done",
    });
  });

  it("refuses moving a queued non-GitHub forge job onto a pre-1.3.0 Bay machine", async ({
    expect,
  }) => {
    await connectForge("lore", 201);
    const oldMachine = await createTestMachine(w.alepha, {
      slug: "old-bay",
      projectId: w.projectId,
      createdBy: w.ownerId,
      version: "1.2.1",
    });

    // Hold the write slot on w.machine (1.3.0) so the second job stays queued.
    const blocker = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: {
        ...input,
        workspace: "w1",
        source: { mode: "write", branch: "q/10" },
      },
      startedBy: w.ownerId,
    });
    expect(blocker.status).toBe("running");

    const queued = await w.service.start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: {
        ...input,
        workspace: "w2",
        source: { mode: "write", branch: "q/11" },
      },
      startedBy: w.ownerId,
    });
    expect(queued.status).toBe("queued");

    await expect(w.service.move(queued.id, oldMachine.id)).rejects.toThrow(
      /Bay 1\.2\.1.*>= 1\.3\.0/,
    );
  });
});
