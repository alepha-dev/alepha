import {
  HostJobService,
  MachineCommandService,
  MachineCommandTransport,
  ProjectMachineController,
} from "@lore/core/api";
import {
  hostJobs,
  machineCommands,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import {
  ackMachineCommand,
  ConnectedMachineTransport,
  createTestMachine,
  endTestJob,
  setTestRunners,
  TEST_RUNNER_TOOLS,
} from "@lore/core/testing/machines";
import { LoreShipApi } from "@lore/ship/api";
import { DeployTestEntities } from "@lore/ship/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, BadRequestError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";

/**
 * The shared queue (#Q6750, #E274): a job that names no machine waits in
 * its project's queue, and the first fitting Auto machine with a free slot
 * takes it, else a Spare one, never a By name one.
 */
class Repos {
  jobs = $repository(hostJobs);
  commands = $repository(machineCommands);
  loans = $repository(machineProjects);
  machines = $repository(machines);
}

/**
 * Signed in on the machine, so no agent account is needed.
 */
const input = {
  prompt: "Work the quest.",
  timeoutSeconds: 900,
  hostLogin: true,
};

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });
  alepha.with({
    provide: MachineCommandTransport,
    use: ConnectedMachineTransport,
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  await registerTestMachines(alepha);
  await alepha.start();
  const user = await entities.users.create({});
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  // Four machines of one project: two Auto, one Spare, one By name. Each
  // has one write and one read slot.
  const a = await createTestMachine(alepha, { slug: "a", createdBy: user.id });
  const projectId = a.projectId;
  const made = async (slug: string) =>
    createTestMachine(alepha, { slug, projectId, createdBy: user.id });
  const b = await made("b");
  const s = await made("s");
  const n = await made("n");
  const api = alepha.inject(ProjectMachineController);
  const setRuns = (slug: string, newRuns: "auto" | "spare" | "named") =>
    api.setMachineNewRuns.run(
      { params: { projectId, machine: slug }, body: { newRuns } },
      { user: owner },
    );
  await setRuns("s", "spare");
  await setRuns("n", "named");
  // `a` is the busier CPU: `b` goes first when both have room.
  await repos.machines.updateById(a.id, { gauges: { "cpu.percent": 80 } });
  await repos.machines.updateById(b.id, { gauges: { "cpu.percent": 10 } });
  return {
    alepha,
    repos,
    service: alepha.inject(HostJobService),
    owner,
    projectId,
    setRuns,
    ids: { a: a.id, b: b.id, s: s.id, n: n.id },
  };
};

type World = Awaited<ReturnType<typeof setup>>;

const write = (workspace: string, extra: Record<string, unknown> = {}) => ({
  ...input,
  workspace,
  source: { mode: "write" as const, branch: `lore/${workspace}` },
  ...extra,
});

const startShared = (
  w: World,
  jobInput: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) =>
  w.service.start({
    projectId: w.projectId,
    kind: "agent",
    input: jobInput as never,
    startedBy: w.owner.id,
    ...extra,
  });

const row = (w: World, id: string) =>
  w.repos.jobs.getOne({ where: { id: { eq: id } } });

const slugOf = (w: World, machineId?: string | null) =>
  Object.entries(w.ids).find(([, id]) => id === machineId)?.[0];

const placed = async (w: World, id: string) => {
  const job = await row(w, id);
  return { status: job.status, on: slugOf(w, job.machineId) };
};

/**
 * Ends a running job as its machine does.
 */
const finish = async (
  w: World,
  id: string,
  outcome: Parameters<typeof endTestJob>[3] = { status: "done", exitCode: 0 },
) => {
  const job = await row(w, id);
  await endTestJob(w.alepha, job.machineId!, job.commandId!, outcome);
};

describe("the shared queue", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
  });

  it("gives a job with no machine to the least busy Auto machine, then a Spare one, never a By name one, and waits with none", async ({
    expect,
  }) => {
    const first = await startShared(w, write("q1"));
    const second = await startShared(w, write("q2"));
    const third = await startShared(w, write("q3"));
    const fourth = await startShared(w, write("q4"));

    // The lower CPU first, then the other Auto one, then the Spare one.
    expect(await placed(w, first.id)).toEqual({ status: "running", on: "b" });
    expect(await placed(w, second.id)).toEqual({ status: "running", on: "a" });
    expect(await placed(w, third.id)).toEqual({ status: "running", on: "s" });
    // `n` takes only the runs that name it: the fourth waits, unbound.
    expect(await placed(w, fourth.id)).toEqual({
      status: "queued",
      on: undefined,
    });
    expect(fourth.shared).toBe(true);
    expect(await w.service.waitReasonOf(await row(w, fourth.id))).toMatch(
      /Waits for a free machine/,
    );

    // The first machine to free a slot takes the oldest waiting job.
    const fifth = await startShared(w, write("q5"));
    await finish(w, third.id);
    expect(await placed(w, fourth.id)).toEqual({ status: "running", on: "s" });
    expect(await placed(w, fifth.id)).toEqual({
      status: "queued",
      on: undefined,
    });
    await finish(w, first.id);
    expect(await placed(w, fifth.id)).toEqual({ status: "running", on: "b" });
    // Bound, it still says it came from the shared queue.
    expect((await row(w, fifth.id)).shared).toBe(true);
  });

  it("never gives one waiting job to two machines freed at the same moment", async ({
    expect,
  }) => {
    const first = await startShared(w, write("q1"));
    const second = await startShared(w, write("q2"));
    const third = await startShared(w, write("q3"));
    const waiting = await startShared(w, write("q4"));
    expect(waiting.machineId).toBeUndefined();
    // Two slots free at once, with no end hook between them.
    for (const id of [first.id, second.id, third.id]) {
      await w.repos.jobs.updateById(id, { status: "succeeded" });
    }
    await Promise.all([
      w.service.pump(w.ids.a),
      w.service.pump(w.ids.b),
      w.service.pump(w.ids.s),
    ]);

    const taken = await row(w, waiting.id);
    expect(taken.status).toBe("running");
    const sent = await w.repos.commands.findMany({
      where: { kind: { eq: "job-run" } },
    });
    expect(
      sent.filter((command) => command.payload.jobId === waiting.id),
    ).toHaveLength(1);
  });

  it("never runs two write jobs of one workspace at once, on any machine, even offered together", async ({
    expect,
  }) => {
    const first = await startShared(w, write("q1"));
    const same = await startShared(w, write("q1"));
    // `b` took the first; `a` is free, and the second still waits.
    expect(await placed(w, first.id)).toEqual({ status: "running", on: "b" });
    expect(await placed(w, same.id)).toEqual({
      status: "queued",
      on: undefined,
    });
    // A job naming a free machine waits for the workspace too.
    const named = await w.service.start({
      projectId: w.projectId,
      machineId: w.ids.n,
      kind: "agent",
      input: write("q1"),
      startedBy: w.owner.id,
    });
    expect(named.status).toBe("queued");

    // Offered to every machine together, it still runs once.
    await w.repos.jobs.updateById(first.id, { status: "succeeded" });
    await Promise.all([
      w.service.pump(w.ids.a),
      w.service.pump(w.ids.b),
      w.service.pump(w.ids.n),
    ]);
    const running = await w.repos.jobs.findMany({
      where: { status: { eq: "running" } },
    });
    expect(running).toHaveLength(1);
  });

  it("offers a waiting job again when a workspace frees on a machine it does not fit, on a New runs change, a wider lane and the sweep", async ({
    expect,
  }) => {
    // Only `a` has codex.
    await setTestRunners(w.alepha, w.ids.a, {
      tools: [
        ...TEST_RUNNER_TOOLS,
        { kind: "agent", name: "codex", found: true, signedIn: true },
      ],
    });
    // `a` busy with another workspace, `b` with q1.
    const onA = await startShared(w, write("q0", { agent: "codex" }));
    const onB = await startShared(w, write("q1"));
    expect(await placed(w, onA.id)).toEqual({ status: "running", on: "a" });
    expect(await placed(w, onB.id)).toEqual({ status: "running", on: "b" });
    // A codex job of q1 waits: its workspace is held, and only `a` fits.
    const codex = await startShared(w, write("q1", { agent: "codex" }));
    await finish(w, onA.id);
    expect(await placed(w, codex.id)).toEqual({
      status: "queued",
      on: undefined,
    });
    // `b`, which cannot run it, ends the job that held q1: `a` takes it.
    await finish(w, onB.id);
    expect(await placed(w, codex.id)).toEqual({ status: "running", on: "a" });

    // Everything full: `s` takes the next, the one after waits.
    const fill = await startShared(w, write("q2"));
    const spare = await startShared(w, write("q3"));
    const late = await startShared(w, write("q4"));
    expect(await placed(w, fill.id)).toMatchObject({ on: "b" });
    expect(await placed(w, spare.id)).toMatchObject({ on: "s" });
    expect((await row(w, late.id)).machineId).toBeUndefined();
    // `n` set to Auto takes it.
    await w.setRuns("n", "auto");
    expect(await placed(w, late.id)).toEqual({ status: "running", on: "n" });

    // A wider lane, reported in an inventory.
    const wider = await startShared(w, write("q5"));
    expect((await row(w, wider.id)).machineId).toBeUndefined();
    await setTestRunners(w.alepha, w.ids.b, {
      lanes: { write: 2, read: 1, chat: 1 },
    });
    await w.alepha.events.emit("machine:inventory", { machineId: w.ids.b });
    expect(await placed(w, wider.id)).toEqual({ status: "running", on: "b" });

    // A slot freed with no end hook: the sweep offers it.
    const swept = await startShared(w, write("q6"));
    expect((await row(w, swept.id)).machineId).toBeUndefined();
    await w.repos.jobs.updateById(fill.id, { status: "succeeded" });
    await w.service.sweep();
    expect(await placed(w, swept.id)).toEqual({ status: "running", on: "b" });
  });

  it("sends a job back to the shared queue when its machine answers busy, and does not offer it there again before one of its jobs ends", async ({
    expect,
  }) => {
    await w.setRuns("s", "named");
    const onA = await startShared(w, write("q0"));
    const job = await startShared(w, write("q1"));
    expect(await placed(w, onA.id)).toMatchObject({ on: "b" });
    expect(await placed(w, job.id)).toMatchObject({ on: "a" });
    const command = (await row(w, job.id)).commandId!;

    await ackMachineCommand(w.alepha, w.ids.a, {
      id: command,
      status: "failed",
      step: "busy",
    });
    const back = await row(w, job.id);
    expect(back).toMatchObject({ status: "queued", busyOn: w.ids.a });
    expect(back.machineId).toBeUndefined();
    // `a` is not offered it again, `b` is full: it waits.
    await w.service.pump(w.ids.a);
    expect((await row(w, job.id)).machineId).toBeUndefined();
    // `b` frees: it takes it.
    await finish(w, onA.id);
    expect(await placed(w, job.id)).toEqual({ status: "running", on: "b" });
  });

  it("gives a job a machine answered busy for to another one, even when the busy one is the less loaded", async ({
    expect,
  }) => {
    await w.setRuns("s", "named");
    // `a` is now the lighter CPU, so the chooser puts it first.
    await w.repos.machines.updateById(w.ids.a, {
      gauges: { "cpu.percent": 10 },
    });
    await w.repos.machines.updateById(w.ids.b, {
      gauges: { "cpu.percent": 80 },
    });
    const job = await startShared(w, write("q0"));
    const onB = await startShared(w, write("q1"));
    expect(await placed(w, job.id)).toMatchObject({ on: "a" });
    expect(await placed(w, onB.id)).toMatchObject({ on: "b" });

    await ackMachineCommand(w.alepha, w.ids.a, {
      id: (await row(w, job.id)).commandId!,
      status: "failed",
      step: "busy",
    });
    expect(await row(w, job.id)).toMatchObject({
      status: "queued",
      busyOn: w.ids.a,
    });
    // `b` frees: it takes the job, though `a` looks emptier and lighter.
    await finish(w, onB.id);
    expect(await placed(w, job.id)).toEqual({ status: "running", on: "b" });
  });

  it("starts a job that names a free machine behind a full page of shared jobs that cannot start", async ({
    expect,
  }) => {
    // A write job holds `q1`: every shared job of `q1` waits.
    const holder = await startShared(w, write("q1"));
    expect(await placed(w, holder.id)).toMatchObject({ on: "b" });
    // 50 is the size of a page of the shared queue (`PUMP_PAGE`).
    for (let i = 0; i < 50; i++) {
      await startShared(w, write("q1"));
    }
    const named = await w.service.start({
      projectId: w.projectId,
      machineId: w.ids.a,
      kind: "agent",
      input: write("q9"),
      startedBy: w.owner.id,
    });
    await w.service.pump(w.ids.a);
    expect(await placed(w, named.id)).toEqual({ status: "running", on: "a" });
  });

  it("sends a job back to the shared queue when its machine stays offline a minute before picking it up", async ({
    expect,
  }) => {
    const onB = await startShared(w, write("q0"));
    const job = await startShared(w, write("q1"));
    expect(await placed(w, job.id)).toMatchObject({ on: "a" });
    const commandId = (await row(w, job.id)).commandId!;
    // `a` closed its link 30 seconds ago: not yet.
    const ago = (seconds: number) =>
      w.alepha
        .inject(DateTimeProvider)
        .now()
        .subtract(seconds, "second")
        .toISOString();
    await w.repos.machines.updateById(w.ids.a, {
      connectedAt: ago(600),
      disconnectedAt: ago(30),
    });
    expect(await w.service.tendShared()).toBe(0);
    expect(await placed(w, job.id)).toMatchObject({ on: "a" });

    await w.repos.machines.updateById(w.ids.a, { disconnectedAt: ago(90) });
    await finish(w, onB.id);
    expect(await w.service.tendShared()).toBe(1);
    // Its command withdrawn, and `b` took it.
    const withdrawn = await w.repos.commands.getById(commandId);
    expect(withdrawn.status).toBe("failed");
    expect(await placed(w, job.id)).toEqual({ status: "running", on: "b" });
  });

  it("refuses a job no Auto or Spare machine could ever run, with each machine's reason", async ({
    expect,
  }) => {
    await expect(
      startShared(w, write("q1", { agent: "codex" })),
    ).rejects.toThrow(BadRequestError);
    await expect(
      startShared(w, write("q1", { agent: "codex" })),
    ).rejects.toThrow(/"a".*"b".*"s"|not installed/);
    expect(await w.repos.jobs.findMany({})).toHaveLength(0);
  });

  it("cancels, freezes and moves a job that has no machine yet, a landing run included", async ({
    expect,
  }) => {
    await startShared(w, write("q0"));
    await startShared(w, write("q2"));
    await startShared(w, write("q3"));
    const waiting = await startShared(w, write("q4"));
    const landing = await startShared(w, {
      ...input,
      workspace: "land",
      source: {
        mode: "write",
        branch: "lore/land",
        resume: true,
        disposable: true,
      },
    });
    expect(landing.machineId).toBeUndefined();
    expect(landing.shared).toBe(true);

    // Moved to a named machine, it names it from then on.
    const moved = await w.service.move(landing.id, w.ids.n);
    expect(moved.machineId).toBe(w.ids.n);
    expect(moved.shared ?? undefined).toBeUndefined();
    expect(moved.status).toBe("running");

    const cancelled = await w.service.cancel(waiting.id, w.owner.id);
    expect(cancelled.status).toBe("cancelled");

    const frozenOne = await startShared(w, write("q5"));
    const frozen = await w.service.freeze(w.projectId, true, w.owner.id);
    expect(frozen.cancelled).toBeGreaterThanOrEqual(1);
    expect((await row(w, frozenOne.id)).status).toBe("cancelled");
  });

  for (const [title, late] of [
    ["goes back to the shared queue while a freeze cancels it", false],
    ["is about to, its machine's busy answer half handled", true],
  ] as const) {
    it(`cancels a job that ${title}, and keeps the one its machine picked up (#Q6777)`, async ({
      expect,
    }) => {
      await w.setRuns("s", "named");
      const picked = await startShared(w, write("q0"));
      const job = await startShared(w, write("q1"));
      expect(await placed(w, picked.id)).toMatchObject({ on: "b" });
      expect(await placed(w, job.id)).toMatchObject({ on: "a" });
      // `b` started its job and is full: nothing takes the one `a` gives back.
      await ackMachineCommand(w.alepha, w.ids.b, {
        id: (await row(w, picked.id)).commandId!,
        status: "running",
      });
      const command = (await row(w, job.id)).commandId!;
      const commands = w.alepha.inject(MachineCommandService);
      const withdraw = commands.withdraw.bind(commands);
      let requeue = () => {};
      if (late) {
        const held = new Promise<void>((resolve) => {
          requeue = resolve;
        });
        // The command has ended; the job moves only once this returns.
        w.alepha.events.on("machine:command:progressed", {
          priority: "first",
          callback: () => held,
        });
      }
      let tries = 0;
      let seen: string | undefined;
      let busy: Promise<unknown> | undefined;
      commands.withdraw = async (id, reason) => {
        if (id !== command) return withdraw(id, reason);
        tries++;
        // `a` answers busy after the cancel read the job, before it takes
        // the command back.
        busy ??= ackMachineCommand(w.alepha, w.ids.a, {
          id: command,
          status: "failed",
          step: "busy",
        });
        if (!late) await busy;
        while ((await w.repos.commands.getById(command)).status !== "failed") {
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
        seen ??= (await row(w, job.id)).status;
        // The retry that follows this one finds it back in the queue.
        if (tries === 3) setTimeout(requeue, 10);
        return withdraw(id, reason);
      };
      const { cancelled } = await w.service.freeze(
        w.projectId,
        true,
        w.owner.id,
      );
      requeue();
      await busy;
      commands.withdraw = withdraw;

      expect(seen).toBe(late ? "running" : "queued");
      expect((await row(w, job.id)).status).toBe("cancelled");
      expect((await row(w, picked.id)).status).toBe("running");
      expect(cancelled).toBe(1);
    });
  }

  it("keeps the machine of a named, continued, child and chat job, and refuses one with work kept on a machine that names none", async ({
    expect,
  }) => {
    const named = await w.service.start({
      projectId: w.projectId,
      machineId: w.ids.n,
      kind: "agent",
      input: write("q1"),
      startedBy: w.owner.id,
    });
    expect(await placed(w, named.id)).toEqual({ status: "running", on: "n" });
    expect(named.shared).toBeUndefined();

    for (const jobInput of [
      { ...input, workspace: "q3", session: { id: "s-1", resume: true } },
      { ...input, workspace: "chat", lane: "chat" },
    ]) {
      await expect(startShared(w, jobInput)).rejects.toThrow(
        /must name that machine/,
      );
    }
    await expect(
      startShared(w, write("q4"), { parentJobId: named.id }),
    ).rejects.toThrow(/must name that machine/);
  });

  it("names the machine that kept a workspace's unpushed work for its next fresh run, and not for a landing run", async ({
    expect,
  }) => {
    const kept = await startShared(w, write("q1"));
    expect(await placed(w, kept.id)).toMatchObject({ on: "b" });
    await finish(w, kept.id, {
      status: "done",
      exitCode: 0,
      warning: "Its worktree was kept with work not pushed",
    });
    // `b` is busy now; the next run of q1 waits for it all the same.
    const busy = await startShared(w, write("q0"));
    expect(await placed(w, busy.id)).toMatchObject({ on: "b" });
    const next = await startShared(w, write("q1"));
    expect(await row(w, next.id)).toMatchObject({
      status: "queued",
      machineId: w.ids.b,
    });
    expect(next.shared).toBeUndefined();
  });

  it("sends a source that resumes to the machine that kept its worktree, and runs it afresh on any machine when none did (#Q6940)", async ({
    expect,
  }) => {
    const source = { mode: "write" as const, branch: "b/28ae8ade" };
    const fix = () =>
      write("job-28ae8ade", { source: { ...source, resume: true } });

    const fresh = await startShared(w, fix());
    expect(await placed(w, fresh.id)).toMatchObject({ on: "b" });
    expect((await row(w, fresh.id)).input.source).toEqual(source);
    await finish(w, fresh.id, {
      status: "done",
      exitCode: 0,
      warning: "Its worktree was kept with work not pushed",
    });

    const busy = await startShared(w, write("q0"));
    expect(await placed(w, busy.id)).toMatchObject({ on: "b" });
    const resumed = await startShared(w, fix());
    expect(await row(w, resumed.id)).toMatchObject({
      status: "queued",
      machineId: w.ids.b,
      input: { source: { ...source, resume: true } },
    });
  });

  it("fails a job whose account refuses it when its turn comes, rather than wait for a machine", async ({
    expect,
  }) => {
    const job = await startShared(w, {
      prompt: "Work the quest.",
      timeoutSeconds: 900,
      workspace: "q1",
      source: { mode: "write", branch: "lore/q1" },
    });
    const ended = await row(w, job.id);
    expect(ended.status).toBe("failed");
    expect(ended.reason).toBe(HostJobService.NO_AGENT_ACCOUNT);
  });
});
