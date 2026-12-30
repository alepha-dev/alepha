import {
  BayRegistry,
  BayReleaseTarget,
  HostJobService,
  LoreCoreApi,
  MachineAutoUpgrade,
  MachineCommandService,
  MachineConsoleService,
  MachineService,
  ProjectMachineController,
} from "@lore/core/api";
import {
  BayUpgrade,
  hostJobs,
  machineCommands,
  machines,
} from "@lore/core/schemas";
import { createTestMachine } from "@lore/core/testing/machines";
import { DeployTestEntities } from "@lore/ship/testing";
import { Alepha, AlephaError } from "alepha";
import { audits } from "alepha/api/audits";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { beforeEach, describe, it } from "vitest";

/**
 * Lore upgrading a machine's Bay with nobody asking (#E267, #Q6580): which
 * version, when, and what is never sent again.
 */
class FakeRegistry extends BayRegistry {
  main: string | undefined = "1.8.1-latest.42";
  unpublished = new Set<string>();
  down = false;
  reads = 0;

  override async latestBuild() {
    this.reads++;
    if (this.down) throw new AlephaError("npm answered 503");
    return this.main;
  }
  override async knownBuild() {
    return this.down ? undefined : this.main;
  }
  override async has(version: string) {
    if (this.down) throw new AlephaError("npm answered 503");
    return !this.unpublished.has(version);
  }
}

/** A Lore deployed from `main`, 42 commits after 1.8.0. */
class FakeTarget extends BayReleaseTarget {
  lore = "1.8.0-42-g2fe3123b9e";

  override version() {
    return BayUpgrade.targetOf(this.lore);
  }
  override build() {
    return BayUpgrade.latestOf(this.lore);
  }
}

class Repos {
  machines = $repository(machines);
  commands = $repository(machineCommands);
  jobs = $repository(hostJobs);
  audits = $repository(audits);
}

const DAY = 24 * 60 * 60_000;
const ago = (millis: number) => new Date(Date.now() - millis).toISOString();

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with({ provide: BayRegistry, use: FakeRegistry });
  alepha.with({ provide: BayReleaseTarget, use: FakeTarget });
  alepha.with(LoreCoreApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  await alepha.start();
  const ada = await entities.users.create({ username: "ada" });
  const service = alepha.inject(MachineService);
  const upgrades = alepha.inject(MachineAutoUpgrade);
  const commands = alepha.inject(MachineCommandService);
  const row = (id: string) => repos.machines.getById(id);

  /** What the machine's Bay sends on its welcome. */
  const inventory = async (
    id: string,
    upgrade?: { auto: boolean; channel: "stable" | "latest" },
  ) => {
    await service.recordInventory(await row(id), {
      type: "inventory",
      at: new Date().toISOString(),
      data: {
        runners: {
          user: "bay",
          asSelf: false,
          running: [],
          lanes: { write: 1, read: 1, chat: 1 },
          tools: [
            { kind: "agent", name: "claude", found: true, signedIn: true },
          ],
        },
        ...(upgrade ? { upgrade } : {}),
      },
    });
    await alepha.events.emit("machine:inventory", { machineId: id });
  };
  const hello = async (id: string, version: string) =>
    service.hello(await row(id), {
      type: "hello",
      version,
      platform: "linux",
      arch: "x64",
      modules: ["runners"],
      configRevision: 0,
    } as never);

  let number = 0;
  /** A connected machine running `version`, which has not reported in yet. */
  const machine = async (version: string) => {
    number += 1;
    const created = await createTestMachine(alepha, {
      slug: `box-${number}`,
      createdBy: ada.id,
      version,
    });
    return { id: created.id, projectId: created.projectId, slug: created.slug };
  };
  const job = async (
    box: { id: string; projectId: number },
    lane: "write" | "read" | "chat",
    status: "running" | "queued" = "running",
  ) => {
    const created = await repos.jobs.create({
      projectId: box.projectId,
      machineId: box.id,
      kind: "agent",
      status,
      queuedAt: new Date().toISOString(),
      ...(status === "running" ? { startedAt: new Date().toISOString() } : {}),
      input: {
        lane,
        workspace: `w-${lane}-${status}`,
        agent: "claude",
        hostLogin: true,
        prompt: "x",
        timeoutSeconds: 60,
      },
    } as never);
    if (status === "queued") return created;
    const command = await commands.enqueue(await row(box.id), {
      kind: "job-run",
      payload: { app: "", environment: "", jobId: created.id },
    });
    return repos.jobs.updateById(created.id, { commandId: command.id });
  };
  /** The machine says the job is over. */
  const end = async (id: string, jobId: string) =>
    commands.ack(id, {
      type: "ack",
      id: (await repos.jobs.getById(jobId)).commandId!,
      status: "done",
    });
  const sent = (id: string) =>
    repos.commands.findMany({
      where: { machineId: { eq: id }, kind: { eq: "upgrade" } },
      orderBy: { column: "createdAt", direction: "asc" },
    });
  /** The last command ends, long enough ago for the next try. */
  const ended = async (id: string, status: "done" | "failed" = "failed") => {
    const last = (await sent(id)).at(-1)!;
    await repos.commands.updateById(last.id, {
      createdAt: ago(10 * 60_000),
    } as never);
    await commands.ack(id, { type: "ack", id: last.id, status });
  };
  const failed = async (id: string, to: string, step: string) =>
    upgrades.failed(await row(id), {
      type: "event",
      id: crypto.randomUUID(),
      kind: "upgrade-failed",
      at: new Date().toISOString(),
      data: { from: "1.7.0", to, reason: "no", step },
    });

  return {
    alepha,
    ada: { id: ada.id, roles: ["user"] },
    repos,
    registry: alepha.inject(BayRegistry) as FakeRegistry,
    target: alepha.inject(BayReleaseTarget) as FakeTarget,
    api: alepha.inject(ProjectMachineController),
    console: alepha.inject(MachineConsoleService),
    hostJobs: alepha.inject(HostJobService),
    upgrades,
    commands,
    row,
    inventory,
    hello,
    machine,
    job,
    end,
    sent,
    ended,
    failed,
  };
};

const STABLE = { auto: true, channel: "stable" } as const;
const LATEST = { auto: true, channel: "latest" } as const;

describe("automatic Bay upgrades", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });
  const versions = async (id: string) =>
    (await ctx.sent(id)).map((it) => it.payload.version);

  describe("which version", () => {
    it("is this Lore's release on stable, and main's build on latest, with nobody asking", async ({
      expect,
    }) => {
      const stable = await ctx.machine("1.7.0");
      const latest = await ctx.machine("1.8.0");
      await ctx.inventory(stable.id, STABLE);
      await ctx.inventory(latest.id, LATEST);

      const [command] = await ctx.sent(stable.id);
      expect(command!.payload).toMatchObject({
        version: "1.8.0",
        fromVersion: "1.7.0",
        onlyIdle: true,
      });
      expect(command!.requestedBy).toBeUndefined();
      expect(await versions(latest.id)).toEqual(["1.8.1-latest.42"]);

      const audit = (
        await ctx.repos.audits.findMany({
          where: { type: { eq: "machine" }, action: { eq: "upgrade" } },
        })
      ).find((it) => it.resourceId === stable.id);
      expect(audit?.userId ?? undefined).toBeUndefined();
      expect(audit?.metadata).toMatchObject({
        from: "1.7.0",
        to: "1.8.0",
        automatic: true,
      });
    });

    it("is nothing for a Bay that turned it off, or is too old to say", async ({
      expect,
    }) => {
      const off = await ctx.machine("1.7.0");
      const old = await ctx.machine("1.7.0");
      await ctx.inventory(off.id, { auto: false, channel: "stable" });
      await ctx.inventory(old.id);
      await ctx.upgrades.sweep();
      expect(await ctx.sent(off.id)).toEqual([]);
      expect(await ctx.sent(old.id)).toEqual([]);
    });

    it("is never a build newer than this Lore, nor any on a Lore that is a release", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.8.1-latest.40");
      ctx.registry.main = "1.8.1-latest.43";
      await ctx.inventory(box.id, LATEST);
      expect(await ctx.sent(box.id)).toEqual([]);

      ctx.target.lore = "1.8.0";
      await ctx.upgrades.sweep();
      expect(await ctx.sent(box.id)).toEqual([]);

      // Lore's next deploy.
      ctx.target.lore = "1.8.0-43-g2fe3123b9e";
      await ctx.upgrades.sweep();
      expect(await versions(box.id)).toEqual(["1.8.1-latest.43"]);
    });

    it("is the release on latest, once it is newer than main's build", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.8.1-latest.42");
      ctx.target.lore = "1.9.0-1-g2fe3123b9e";
      await ctx.inventory(box.id, LATEST);
      expect(await versions(box.id)).toEqual(["1.9.0"]);
    });

    it("waits for npm to have it, and for npm to answer", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      ctx.registry.unpublished.add("1.8.0");
      await ctx.inventory(box.id, STABLE);
      expect(await ctx.sent(box.id)).toEqual([]);

      ctx.registry.unpublished.clear();
      ctx.registry.down = true;
      await ctx.upgrades.sweep();
      expect(await ctx.sent(box.id)).toEqual([]);

      ctx.registry.down = false;
      await ctx.upgrades.sweep();
      expect(await versions(box.id)).toEqual(["1.8.0"]);
    });

    it("is what the button, upgrade-all, targetVersion and the version state say too", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.8.1-latest.9");
      await ctx.inventory(box.id, { auto: false, channel: "latest" });
      const list = async () =>
        (
          await ctx.api.listMachines(
            { params: { projectId: box.projectId } },
            { user: ctx.ada },
          )
        ).items;
      const [behind] = await list();
      expect(behind).toMatchObject({
        targetVersion: "1.8.1-latest.42",
        upgradable: true,
        upgradeAuto: false,
        upgradeChannel: "latest",
      });
      expect(behind!.summary?.version).toBe("behind");

      const { queued } = await ctx.api.upgradeAllMachines(
        { params: { projectId: box.projectId }, body: {} },
        { user: ctx.ada },
      );
      expect(queued).toEqual([{ slug: box.slug, version: "1.8.1-latest.42" }]);
      await ctx.ended(box.id, "done");
      await ctx.hello(box.id, "1.8.1-latest.42");

      const [current] = await list();
      expect(current!.upgradable).toBe(false);
      expect(current!.summary?.version).toBe("current");
      // npm's build is ahead of this Lore: nothing to go back to.
      ctx.registry.main = "1.8.1-latest.43";
      await expect(
        ctx.console.upgrade(await ctx.row(box.id), undefined),
      ).rejects.toThrow("nothing newer to install");
    });
  });

  describe("when", () => {
    for (const lane of ["write", "read", "chat"] as const) {
      it(`waits for a running ${lane} job, and goes as it ends`, async ({
        expect,
      }) => {
        const box = await ctx.machine("1.7.0");
        const running = await ctx.job(box, lane);
        const next = await ctx.job(box, lane, "queued");
        await ctx.inventory(box.id, STABLE);
        expect(await ctx.sent(box.id)).toEqual([]);
        // Not a day yet: the queue goes on.
        expect((await ctx.row(box.id)).pendingUpgradeVersion).toBeUndefined();

        await ctx.end(box.id, running.id);
        expect(await versions(box.id)).toEqual(["1.8.0"]);
        // Before the next one was dispatched, which waits for the new Bay.
        expect((await ctx.repos.jobs.getById(next.id)).status).toBe("queued");
      });
    }

    it("holds the queue of a machine behind for a day, until every job ended", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      const chat = await ctx.job(box, "chat");
      const write = await ctx.job(box, "write");
      await ctx.inventory(box.id, STABLE);
      const since = (await ctx.row(box.id)).upgradeBehindSince;
      expect(since).toBeDefined();

      await ctx.repos.machines.updateById(box.id, {
        upgradeBehindSince: ago(DAY + 1000),
      });
      await ctx.upgrades.sweep();
      expect(await ctx.row(box.id)).toMatchObject({
        pendingUpgradeVersion: "1.8.0",
        pendingUpgradeAuto: true,
      });
      const waiting = await ctx.job(box, "read", "queued");
      await ctx.hostJobs.pump(box.id);
      expect((await ctx.repos.jobs.getById(waiting.id)).status).toBe("queued");

      // The button's rule would go here: no write job runs.
      await ctx.end(box.id, write.id);
      await ctx.hostJobs.sweep();
      expect(await ctx.sent(box.id)).toEqual([]);

      // A newer version takes its place, and the day does not start again.
      ctx.target.lore = "1.9.0";
      await ctx.upgrades.sweep();
      expect((await ctx.row(box.id)).pendingUpgradeVersion).toBe("1.9.0");

      await ctx.end(box.id, chat.id);
      expect(await versions(box.id)).toEqual(["1.9.0"]);
      expect((await ctx.row(box.id)).pendingUpgradeVersion).toBeUndefined();

      // Reaching it starts the day over.
      await ctx.ended(box.id, "done");
      await ctx.hello(box.id, "1.9.0");
      expect((await ctx.row(box.id)).upgradeBehindSince).toBeUndefined();
    });

    it("keeps what it holds for while npm's build is ahead of this Lore", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.8.1-latest.40");
      const chat = await ctx.job(box, "chat");
      await ctx.inventory(box.id, LATEST);
      await ctx.repos.machines.updateById(box.id, {
        upgradeBehindSince: ago(DAY + 1000),
      });
      await ctx.upgrades.sweep();
      ctx.registry.main = "1.8.1-latest.50";
      await ctx.end(box.id, chat.id);
      expect(await versions(box.id)).toEqual(["1.8.1-latest.42"]);
    });

    it("drops a held upgrade once auto is off, and never one somebody asked for", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      await ctx.job(box, "write");
      await ctx.inventory(box.id, STABLE);
      await ctx.repos.machines.updateById(box.id, {
        upgradeBehindSince: ago(DAY + 1000),
      });
      await ctx.upgrades.sweep();
      const waiting = await ctx.job(box, "read", "queued");
      await ctx.inventory(box.id, { auto: false, channel: "stable" });
      expect((await ctx.row(box.id)).pendingUpgradeVersion).toBeUndefined();
      // The queue is open again.
      expect((await ctx.repos.jobs.getById(waiting.id)).status).not.toBe(
        "queued",
      );

      await ctx.console.upgrade(await ctx.row(box.id), undefined, ctx.ada.id);
      await ctx.inventory(box.id, { auto: false, channel: "stable" });
      expect(await ctx.row(box.id)).toMatchObject({
        pendingUpgradeVersion: "1.8.0",
        pendingUpgradeBy: ctx.ada.id,
      });
    });

    it("becomes theirs when somebody presses the button, with the button's rule", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      const write = await ctx.job(box, "write");
      await ctx.job(box, "chat");
      await ctx.inventory(box.id, STABLE);
      await ctx.repos.machines.updateById(box.id, {
        upgradeBehindSince: ago(DAY + 1000),
      });
      await ctx.upgrades.sweep();
      await ctx.console.upgrade(await ctx.row(box.id), undefined, ctx.ada.id);
      const row = await ctx.row(box.id);
      expect(row.pendingUpgradeBy).toBe(ctx.ada.id);
      expect(row.pendingUpgradeAuto).toBeUndefined();

      await ctx.end(box.id, write.id);
      const [command] = await ctx.sent(box.id);
      expect(command!.requestedBy).toBe(ctx.ada.id);
      expect(command!.payload.onlyIdle).toBeUndefined();
    });

    it("gives a day more to a held upgrade somebody cancels", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      await ctx.job(box, "chat");
      await ctx.inventory(box.id, STABLE);
      await ctx.repos.machines.updateById(box.id, {
        upgradeBehindSince: ago(DAY + 1000),
      });
      await ctx.upgrades.sweep();
      await ctx.console.cancelPendingUpgrade(await ctx.row(box.id));
      await ctx.upgrades.sweep();
      expect((await ctx.row(box.id)).pendingUpgradeVersion).toBeUndefined();
    });

    it("queues one command, however many replicas sweep, and none during a restart", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      await ctx.repos.machines.updateById(box.id, {
        upgradeAuto: true,
        upgradeChannel: "stable",
      });
      await Promise.all(Array.from({ length: 5 }, () => ctx.upgrades.sweep()));
      expect(await versions(box.id)).toEqual(["1.8.0"]);

      const other = await ctx.machine("1.7.0");
      await ctx.console.restart(await ctx.row(other.id));
      await ctx.inventory(other.id, STABLE);
      expect(await ctx.sent(other.id)).toEqual([]);
    });
  });

  describe("what is not sent again", () => {
    it("is a version that did not take over, which the button still sends, and not a newer one", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      await ctx.inventory(box.id, STABLE);
      await ctx.failed(box.id, "1.8.0", "handoff");
      await ctx.ended(box.id);
      await ctx.upgrades.sweep();
      expect(await versions(box.id)).toEqual(["1.8.0"]);
      expect((await ctx.row(box.id)).upgradeSkipped).toMatchObject({
        version: "1.8.0",
        reason: "handoff",
      });

      await ctx.console.upgrade(await ctx.row(box.id), undefined, ctx.ada.id);
      expect(await versions(box.id)).toEqual(["1.8.0", "1.8.0"]);
      await ctx.ended(box.id);

      ctx.target.lore = "1.8.1";
      await ctx.upgrades.sweep();
      expect(await versions(box.id)).toEqual(["1.8.0", "1.8.0", "1.8.1"]);
      await ctx.ended(box.id, "done");
      await ctx.hello(box.id, "1.8.1");
      expect((await ctx.row(box.id)).upgradeSkipped).toBeUndefined();
    });

    it("is a version that failed three installs, a sweep apart", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      await ctx.inventory(box.id, STABLE);
      for (const tries of [1, 2, 3]) {
        expect(await versions(box.id)).toHaveLength(tries);
        await ctx.failed(box.id, "1.8.0", "install");
        // At once, as on the inventory that follows: too soon.
        const last = (await ctx.sent(box.id)).at(-1)!;
        await ctx.commands.ack(box.id, {
          type: "ack",
          id: last.id,
          status: "failed",
        });
        await ctx.upgrades.sweep();
        expect(await versions(box.id)).toHaveLength(tries);
        await ctx.repos.commands.updateById(last.id, {
          createdAt: ago(10 * 60_000),
        } as never);
        await ctx.upgrades.sweep();
      }
      expect(await versions(box.id)).toHaveLength(3);
      expect((await ctx.row(box.id)).upgradeSkipped?.reason).toBe("install");
    });

    it("is a version a person rolled back from", async ({ expect }) => {
      const box = await ctx.machine("1.8.0");
      await ctx.hello(box.id, "1.7.0");
      await ctx.inventory(box.id, STABLE);
      expect(await ctx.sent(box.id)).toEqual([]);
      expect((await ctx.row(box.id)).upgradeSkipped).toMatchObject({
        version: "1.8.0",
        reason: "rolled-back",
      });
      ctx.target.lore = "1.8.1";
      await ctx.upgrades.sweep();
      expect(await versions(box.id)).toEqual(["1.8.1"]);
    });

    it("is not one the machine was too busy for, or that timed out", async ({
      expect,
    }) => {
      const box = await ctx.machine("1.7.0");
      await ctx.inventory(box.id, STABLE);
      // A `LedgerBusy` refusal: a failed ack, and no event.
      await ctx.ended(box.id);
      await ctx.upgrades.sweep();
      expect(await versions(box.id)).toEqual(["1.8.0", "1.8.0"]);
    });
  });
});

describe("BayRegistry", () => {
  it("asks npm once a minute at most, answers a page from what it knows, and keeps a failure as long", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    let now = 1_000_000;
    const answers: Array<() => Response> = [];
    const asked: string[] = [];
    class Offline extends BayRegistry {
      protected override get(path: string) {
        asked.push(path);
        return Promise.resolve(answers.shift()!());
      }
    }
    const registry = alepha.inject(Offline);
    (registry as unknown as { dateTime: unknown }).dateTime = {
      nowMillis: () => now,
    };
    const tag = (main: string) => () =>
      Response.json({ latest: "1.8.0", main });

    answers.push(tag("1.8.1-latest.4"));
    expect(await registry.latestBuild()).toBe("1.8.1-latest.4");
    expect(await registry.latestBuild()).toBe("1.8.1-latest.4");
    expect(asked).toEqual(["/-/package/@alepha%2fbay/dist-tags"]);

    now += 61_000;
    answers.push(() => new Response("", { status: 503 }));
    expect(await registry.knownBuild()).toBe("1.8.1-latest.4");
    await expect(registry.latestBuild()).rejects.toThrow("503");
    expect(asked).toHaveLength(2);

    answers.push(() => new Response("", { status: 404 }));
    expect(await registry.has("1.8.1")).toBe(false);
    expect(await registry.has("1.8.1")).toBe(false);
    now += 61_000;
    answers.push(() => Response.json({}));
    expect(await registry.has("1.8.1")).toBe(true);
    expect(await registry.has("1.8.1")).toBe(true);
    expect(asked).toHaveLength(4);
  });
});
