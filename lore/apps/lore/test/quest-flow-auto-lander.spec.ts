import {
  type AgentBuiltinRun,
  AgentJobs,
  GitBranchRegistry,
  HostJobService,
  Lander,
  MachineCommandTransport,
} from "@lore/core/api";
import { hostJobs, projects } from "@lore/core/schemas";
import {
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
import { QuestController } from "@lore/plan/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, BadRequestError } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

class AutoLanderProbe {
  public readonly projects = $repository(projects);
  public readonly jobs = $repository(hostJobs);
}

/**
 * Refuses every start on demand, as a project with no Agent host does.
 */
class RefusingAgentJobs extends AgentJobs {
  public refuses = false;

  public override async runBuiltin(request: AgentBuiltinRun) {
    if (this.refuses) throw new BadRequestError("No Agent host");
    return super.runBuiltin(request);
  }
}

describe("Quest Flow: auto-trigger Lander for Lore Git landing branches (#E243, #Q5740)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  /**
   * A project with a machine, and one completed quest whose branch waits to
   * land.
   */
  const landingProject = async () => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with({
      provide: MachineCommandTransport,
      use: ConnectedMachineTransport,
    });
    alepha.with({ provide: AgentJobs, use: RefusingAgentJobs });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha, ["api"]);
    const probe = alepha.inject(AutoLanderProbe);
    const entities = alepha.inject(TestEntityRepositories);
    await registerTestMachines(alepha);
    await alepha.start();
    cleanups.push(() => alepha.stop());

    const user = await entities.users.create({});
    const owner = { id: user.id, roles: ["user"] };
    const machine = await createTestMachine(alepha, {
      slug: "runner-lander-1",
      createdBy: user.id,
    });
    const projectId = machine.projectId;
    await probe.projects.updateById(projectId, {
      repositoryProvider: "lore",
      repositoryUrl: "https://lore.example/p/app.git",
    });

    // Stub branch checker so q/1 is treated as an unmerged Quest Flow branch
    const gitBranches = alepha.inject(GitBranchRegistry);
    gitBranches.register(async (p, b) => p === projectId && b === "q/1");

    const quests = alepha.inject(QuestController);
    const lander = alepha.inject(Lander);
    const jobs = alepha.inject(HostJobService);

    const quest = await quests.createQuest(
      {
        body: {
          projectId,
          title: "Auto-landed Lore Git quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
    const completed = await quests.completeQuest(
      { params: { id: quest.id }, body: {} },
      { user: owner },
    );
    return {
      alepha,
      probe,
      projectId,
      lander,
      jobs,
      quests,
      questId: quest.id,
      completed,
      owner,
    };
  };

  it("arms Lander on quest_complete and starts land without PR rows, deduping concurrent runs", async ({
    expect,
  }) => {
    const { probe, projectId, lander, completed } = await landingProject();
    expect(completed.metadata.status).toBe("landing");

    // Lander wait should now be armed automatically with zero PR rows.
    const projectAfter = await probe.projects.getById(projectId);
    expect(projectAfter.landingDueAt).toBeDefined();

    // Executing land() starts land in Quest Flow mode on lore/land.
    const result = await lander.land(projectId);
    expect(result.outcome).toBe("landing");
    expect(result.jobId).toBeDefined();

    const landingJob = await probe.jobs.getById(result.jobId!);
    expect(landingJob.input.source).toMatchObject({
      mode: "write",
      branch: Lander.LANDING_BRANCH,
    });
    expect(landingJob.input.prompt).toContain("Quest Flow, no pull request");
    expect(landingJob.input.prompt).toContain("q/1");

    // A second land() call while the job is active does not start a duplicate.
    const second = await lander.land(projectId);
    expect(second.outcome).toBe("nothing");

    // With jobMergePolicy="review", Lander does not arm.
    await probe.projects.updateById(projectId, {
      jobMergePolicy: "review",
      landingDueAt: null as never,
    });
    expect(await lander.arm(projectId)).toBe(false);

    // A GitHub project arms Lander for Quest Flow branches too (#Q5776).
    await probe.projects.updateById(projectId, {
      repositoryProvider: "github",
      repositoryUrl: "https://github.com/acme/app",
      jobMergePolicy: null as never,
      landingDueAt: null as never,
    });
    expect(await lander.arm(projectId)).toBe(true);
  });

  it("starts no second run on what a landing run left unchanged, and Land now does (#Q6824)", async ({
    expect,
  }) => {
    const { alepha, probe, projectId, lander, owner } = await landingProject();
    let base: string | Error = "a".repeat(40);
    let head = "b".repeat(40);
    alepha.inject(GitBranchRegistry).registerTipsReader(async () => {
      if (base instanceof Error) throw base;
      return { base, heads: { "q/1": head } };
    });
    const armed = async () =>
      !!(await probe.projects.getById(projectId)).landingDueAt;
    const disarm = () =>
      probe.projects.updateById(projectId, { landingDueAt: null as never });
    /** Starts a landing run, whatever waits, and ends it. */
    const run = async (
      during: () => void | Promise<void> = () => {},
      status: "succeeded" | "failed" = "succeeded",
    ) => {
      const { jobId } = await lander.landNow({
        projectId,
        startedBy: owner.id,
      });
      await during();
      await lander.sweep();
      expect(await armed()).toBe(false);
      await lander.onJobEnd(
        (await probe.jobs.updateById(jobId!, { status })) as never,
      );
    };
    const workJobEnds = () =>
      lander.onJobEnd({
        projectId,
        status: "succeeded",
        input: { source: { mode: "write", branch: "q/9" } },
      } as never);

    // Nothing landed and nothing moved: neither its end, nor the sweep, nor
    // another job's end starts the next one.
    await run();
    expect(await armed()).toBe(false);
    await lander.sweep();
    await workJobEnds();
    expect(await armed()).toBe(false);

    // Land now still does, on the same state; its own end does not.
    await run();
    expect(await armed()).toBe(false);

    // A push to the default branch, then one to the waiting branch.
    base = "c".repeat(40);
    await lander.sweep();
    expect(await armed()).toBe(true);
    await run();
    expect(await armed()).toBe(false);
    head = "d".repeat(40);
    await lander.sweep();
    expect(await armed()).toBe(true);

    // The same while the run was going, seen at its end.
    await run(() => {
      head = "e".repeat(40);
    });
    expect(await armed()).toBe(true);
    await disarm();

    // A failed run arms nothing, and a later push still does.
    await run(undefined, "failed");
    await lander.sweep();
    expect(await armed()).toBe(false);
    base = "f".repeat(40);
    await lander.sweep();
    expect(await armed()).toBe(true);

    // A repository that does not answer starts nothing until it does.
    base = new Error("down");
    await run();
    await lander.sweep();
    expect(await armed()).toBe(false);
    base = "f".repeat(40);
    await lander.sweep();
    expect(await armed()).toBe(true);
  });

  /**
   * A landing project whose branch tips a test moves, with its edges.
   */
  const watchedProject = async () => {
    const world = await landingProject();
    const { alepha, probe, projectId, lander, owner } = world;
    const tips = { base: "a".repeat(40), head: "b".repeat(40) };
    alepha.inject(GitBranchRegistry).registerTipsReader(async () => ({
      base: tips.base,
      heads: { "q/1": tips.head },
    }));
    const project = () => probe.projects.getById(projectId);
    return {
      ...world,
      tips,
      project,
      landNow: async () =>
        (await lander.landNow({ projectId, startedBy: owner.id })).jobId!,
      /** Lets the armed wait run out, and answers what it did. */
      waitOut: async () => {
        if (!(await project()).landingDueAt) return "not armed";
        await probe.projects.updateById(projectId, {
          landingDueAt: "2020-01-01T00:00:00.000Z",
        });
        return lander.landDue(projectId);
      },
      running: async () => (await lander.activeLandingJob(projectId))!.id,
      end: async (
        jobId: string,
        status: "succeeded" | "failed" | "cancelled" | "timed_out",
        reason?: string,
      ) =>
        lander.onJobEnd(
          (await probe.jobs.updateById(jobId, { status, reason })) as never,
        ),
      armed: async () => !!(await project()).landingDueAt,
    };
  };

  for (const status of ["failed", "timed_out", "cancelled"] as const) {
    it(`lands what entered landing during a run that ended ${status} (#Q6854)`, async ({
      expect,
    }) => {
      const world = await watchedProject();
      const first = await world.landNow();

      // The quest's wait runs out behind the run.
      await world.lander.arm(world.projectId);
      expect(await world.waitOut()).toBe("nothing");
      await world.end(first, status);

      await world.lander.sweep();
      expect(await world.armed()).toBe(true);
      expect(await world.waitOut()).toBe("landing");

      // Once: that run ending the same way on its own says enough.
      await world.end(await world.running(), "failed");
      await world.lander.sweep();
      expect(await world.armed()).toBe(false);
    });
  }

  for (const [name, status, reason] of [
    ["timed out", "timed_out", undefined],
    ["lost its machine", "failed", "lost: no event from the host"],
  ] as const) {
    it(`gives a run that ${name} one more try on an unchanged state, and one only (#Q6854)`, async ({
      expect,
    }) => {
      const world = await watchedProject();
      await world.end(await world.landNow(), status, reason);
      expect(await world.armed()).toBe(true);
      expect(await world.waitOut()).toBe("landing");

      await world.end(await world.running(), status, reason);
      await world.lander.sweep();
      expect(await world.armed()).toBe(false);

      // Land now on that state gives no other try either.
      await world.end(await world.landNow(), status, reason);
      await world.lander.sweep();
      expect(await world.armed()).toBe(false);

      // A push does, with a try of its own.
      world.tips.base = "c".repeat(40);
      await world.lander.sweep();
      expect(await world.armed()).toBe(true);
      expect(await world.waitOut()).toBe("landing");
      await world.end(await world.running(), status, reason);
      expect(await world.armed()).toBe(true);
    });
  }

  for (const [when, status] of [
    ["before the wait runs out", "failed"],
    ["before the wait runs out", "succeeded"],
    ["after the wait ran out", "failed"],
  ] as const) {
    it(`takes the continuation of a lost run for its one more try, ${status} ${when} (#Q6854)`, async ({
      expect,
    }) => {
      const world = await watchedProject();
      const reason = "lost: bay restarted while this job ran";
      const first = await world.landNow();
      await world.end(first, "failed", reason);
      expect(await world.armed()).toBe(true);

      // What `ContextLimitContinuation` starts for it (#Q5216).
      const lost = await world.probe.jobs.getById(first);
      const continuation = await world.probe.jobs.create({
        projectId: lost.projectId,
        machineId: lost.machineId,
        kind: lost.kind,
        prompt: lost.prompt,
        input: lost.input,
        queuedAt: lost.queuedAt,
        status: "running",
      });
      if (when.startsWith("after")) {
        expect(await world.waitOut()).toBe("nothing");
      }
      await world.end(
        continuation.id,
        status,
        status === "failed" ? reason : undefined,
      );
      await world.lander.sweep();
      expect(await world.armed()).toBe(false);

      // A push still starts a run.
      world.tips.head = "c".repeat(40);
      await world.lander.sweep();
      expect(await world.armed()).toBe(true);
    });
  }

  it("does not try again a run a member cancelled (#Q6854)", async ({
    expect,
  }) => {
    const world = await watchedProject();
    await world.end(await world.landNow(), "cancelled");
    await world.lander.sweep();
    expect(await world.armed()).toBe(false);
  });

  it("keeps watching after a refused start, without trying it again on an unchanged state (#Q6854)", async ({
    expect,
  }) => {
    const world = await watchedProject();
    const agentJobs = world.alepha.inject(RefusingAgentJobs);
    agentJobs.refuses = true;

    await expect(world.landNow()).rejects.toThrow("No Agent host");
    await world.lander.sweep();
    expect(await world.armed()).toBe(false);

    // A push is seen; refused again, it is not tried every five minutes.
    world.tips.head = "c".repeat(40);
    await world.lander.sweep();
    expect(await world.waitOut()).toBe("nothing");
    await world.lander.sweep();
    expect(await world.armed()).toBe(false);

    // A job that ended says a host answers: tried again.
    await world.lander.onJobEnd({
      projectId: world.projectId,
      status: "succeeded",
      input: { source: { mode: "write", branch: "q/9" } },
    } as never);
    agentJobs.refuses = false;
    expect(await world.waitOut()).toBe("landing");
  });

  it("counts the one more try across a refused start (#Q6854)", async ({
    expect,
  }) => {
    const world = await watchedProject();
    const agentJobs = world.alepha.inject(RefusingAgentJobs);
    const workJobEnds = () =>
      world.lander.onJobEnd({
        projectId: world.projectId,
        status: "succeeded",
        input: { source: { mode: "write", branch: "q/9" } },
      } as never);
    await world.end(await world.landNow(), "timed_out");

    // The one more try is refused, and a job's end starts it again.
    agentJobs.refuses = true;
    expect(await world.waitOut()).toBe("nothing");
    agentJobs.refuses = false;
    await workJobEnds();
    expect(await world.waitOut()).toBe("landing");

    // It dies as well: that was the one.
    await world.end(await world.running(), "timed_out");
    await world.lander.sweep();
    expect(await world.armed()).toBe(false);

    // A push has a try of its own.
    world.tips.base = "c".repeat(40);
    await world.lander.sweep();
    expect(await world.waitOut()).toBe("landing");
    await world.end(await world.running(), "timed_out");
    expect(await world.armed()).toBe(true);
  });

  it("starts a run again for a quest entering landing, and watches nothing once nothing waits (#Q6824)", async ({
    expect,
  }) => {
    const { alepha, probe, projectId, lander, quests, owner, questId } =
      await landingProject();
    alepha.inject(GitBranchRegistry).registerTipsReader(async () => ({
      base: "a".repeat(40),
      heads: { "q/1": "b".repeat(40) },
    }));
    const project = () => probe.projects.getById(projectId);
    const end = async (jobId: string) =>
      lander.onJobEnd(
        (await probe.jobs.updateById(jobId, { status: "succeeded" })) as never,
      );

    // The same quest, landing again on the same commits, while a run goes:
    // its wait runs out behind that run, whose end arms again.
    const first = await lander.landNow({ projectId, startedBy: owner.id });
    await lander.arm(projectId);
    await probe.projects.updateById(projectId, {
      landingDueAt: "2020-01-01T00:00:00.000Z",
    });
    expect(await lander.landDue(projectId)).toBe("nothing");
    await end(first.jobId!);
    expect((await project()).landingDueAt).toBeDefined();

    // After a run that landed nothing, the quest marked landed leaves
    // nothing to watch.
    const second = await lander.landNow({ projectId, startedBy: owner.id });
    await end(second.jobId!);
    expect((await project()).landingDueAt).toBeUndefined();
    expect((await project()).landingState).toBeDefined();
    await quests.markQuestLanded({ params: { id: questId } }, { user: owner });
    await lander.sweep();
    expect((await project()).landingState).toBeUndefined();
  });

  it("lands by hand while the jobs are frozen, and never on its own (#Q6297)", async ({
    expect,
  }) => {
    const { probe, projectId, lander, owner } = await landingProject();
    await probe.projects.updateById(projectId, {
      jobsFrozenAt: "2020-01-01T00:00:00.000Z",
      landingDueAt: "2020-01-01T00:00:00.000Z",
    });

    // The automatic landing: neither the wait that ran out, nor a new one.
    expect(await lander.landDue(projectId)).toBe("nothing");
    expect((await lander.land(projectId)).outcome).toBe("nothing");
    expect(await lander.arm(projectId)).toBe(false);
    expect(await probe.jobs.count({ projectId: { eq: projectId } })).toBe(0);

    const landed = await lander.landNow({ projectId, startedBy: owner.id });
    expect(landed.outcome).toBe("landing");
    const job = await probe.jobs.getById(landed.jobId!);
    expect(job.input.source).toMatchObject({ branch: Lander.LANDING_BRANCH });
  });

  for (const [name, duringFreeze] of [
    [
      "a branch that starts waiting during a freeze",
      async (world: Awaited<ReturnType<typeof landingProject>>) => {
        // The quest's own wait is dropped: it completes while frozen.
        await world.probe.projects.updateById(world.projectId, {
          landingDueAt: null as never,
        });
        await world.jobs.freeze(world.projectId, true);
        return world.lander.arm(world.projectId);
      },
    ],
    [
      "a branch whose wait runs out during a freeze",
      async (world: Awaited<ReturnType<typeof landingProject>>) => {
        await world.jobs.freeze(world.projectId, true);
        await world.probe.projects.updateById(world.projectId, {
          landingDueAt: "2020-01-01T00:00:00.000Z",
        });
        await world.lander.sweep();
        return false;
      },
    ],
  ] as const) {
    it(`lands ${name}, once the jobs are unfrozen (#Q6858)`, async ({
      expect,
    }) => {
      const world = await landingProject();
      const { probe, projectId, lander, jobs } = world;
      const project = () => probe.projects.getById(projectId);

      // Nothing starts, and nothing is left for the sweep to see.
      expect(await duringFreeze(world)).toBe(false);
      await lander.sweep();
      expect((await project()).landingDueAt).toBeUndefined();
      expect(await probe.jobs.count({ projectId: { eq: projectId } })).toBe(0);

      await jobs.freeze(projectId, false);
      expect((await project()).landingDueAt).toBeDefined();
      await probe.projects.updateById(projectId, {
        landingDueAt: "2020-01-01T00:00:00.000Z",
      });
      expect(await lander.landDue(projectId)).toBe("landing");
    });
  }

  it("lands again after a freeze that cancelled the landing job in the queue (#Q6858)", async ({
    expect,
  }) => {
    const { probe, projectId, lander, jobs, owner } = await landingProject();
    const { jobId } = await lander.landNow({ projectId, startedBy: owner.id });
    await probe.jobs.updateById(jobId!, { status: "queued" });

    expect((await jobs.freeze(projectId, true)).cancelled).toBe(1);
    await jobs.freeze(projectId, false);
    expect(
      (await probe.projects.getById(projectId)).landingDueAt,
    ).toBeDefined();
  });

  it("arms nothing when jobs that were not frozen are unfrozen, nor under the review policy (#Q6858)", async ({
    expect,
  }) => {
    const { probe, projectId, jobs } = await landingProject();
    const armed = async () =>
      !!(await probe.projects.getById(projectId)).landingDueAt;
    await probe.projects.updateById(projectId, {
      landingDueAt: null as never,
    });

    await jobs.freeze(projectId, false);
    expect(await armed()).toBe(false);

    await jobs.freeze(projectId, true);
    await probe.projects.updateById(projectId, { jobMergePolicy: "review" });
    await jobs.freeze(projectId, false);
    expect(await armed()).toBe(false);
  });
});
