import { AgentJobs, HostJobController } from "@lore/core/api";
import { ackMachineCommand, endTestJob } from "@lore/core/testing/machines";
import { EpicController, PlanPrompts, QuestController } from "@lore/plan/api";
import { createTestEpic, createTestQuest } from "@lore/plan/testing";
import { PromptTriggers } from "@lore/prompts/api";
import type { RuntimeViolation } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Triggers on a prompt (#E174, #Q4277), E172's automations moved onto the
 * prompt: events that fill an arg (one run per item) or start one at once,
 * queued behind a running one (#Q4354),
 * a schedule, `check`, the freeze (#Q4917) and the ceilings, self-disable,
 * and the
 * guards (its own job's events, needs-human, outside text, accepted
 * statuses).
 */
describe("prompt triggers", () => {
  let w: AutomationWorld;
  let time: DateTimeProvider;
  beforeEach(async () => {
    w = await automationWorld();
    time = w.alepha.inject(DateTimeProvider);
    time.pause();
  });
  afterEach(async () => {
    await w.stop();
  });

  const set = (name: string, body: Record<string, unknown>) =>
    w.controller.updatePrompt.run(
      { params: { projectId: w.projectId, name }, body: body as never },
      { user: w.owner },
    );
  const agentJobs = () =>
    w.repos.jobs.findMany({ where: { kind: { eq: "agent" } } });
  const row = (name: string) =>
    w.repos.prompts.getOne({
      where: { projectId: { eq: w.projectId }, name: { eq: name } },
    });
  const project = () =>
    w.entities.projects.getOne({ where: { id: { eq: w.projectId } } });
  const endJob = async (jobId: string, status: "done" | "failed") => {
    const job = await w.repos.jobs.getOne({ where: { id: { eq: jobId } } });
    await ackMachineCommand(w.alepha, job.machineId!, {
      id: job.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, job.machineId!, job.commandId!, {
      status,
      exitCode: status === "done" ? 0 : 1,
    });
  };

  it("parses the one trigger word, events and a schedule together, and reads it back", ({
    expect,
  }) => {
    const triggers = w.alepha.inject(PromptTriggers);
    expect(
      triggers.parseOn("event:quest.created,feedback.created,weekly@mon@7"),
    ).toEqual({
      eventKeys: ["quest.created", "feedback.created"],
      schedule: "weekly",
      weekday: 1,
      dailyHour: 7,
    });
    expect(triggers.parseOn("daily@7")).toEqual({
      schedule: "daily",
      dailyHour: 7,
    });
    expect(triggers.parseOn("manual")).toEqual({});
    expect(() => triggers.parseOn("weekly@fun@7")).toThrow("A weekday");
    expect(() => triggers.parseOn("sometimes")).toThrow("is no trigger");
    expect(
      triggers.onOf({
        eventKeys: ["epic.ready"],
        schedule: "weekly",
        weekday: 1,
        dailyHour: 7,
      }),
    ).toBe("event:epic.ready,weekly@mon@7");
    // Monday 2026-11-23 07:00 UTC, from a Sunday.
    expect(
      triggers.nextRunAfter(
        { schedule: "weekly", weekday: 1, dailyHour: 7 },
        Date.parse("2026-11-22T10:30:00.000Z"),
      ),
    ).toBe("2026-11-23T07:00:00.000Z");
  });

  it("refuses a trigger that would leave an arg empty, and an unknown event", async ({
    expect,
  }) => {
    await expect(set("work-quest", { on: "daily@7" })).rejects.toThrow(
      "A schedule leaves the arg 'quest' (quest) empty",
    );
    await expect(set("work-quest", { on: "event:epic.ready" })).rejects.toThrow(
      `The event "epic.ready" leaves the arg 'quest' (quest) empty`,
    );
    await expect(
      set("triage", { on: "event:nothing.happened" }),
    ).rejects.toThrow('Unknown event "nothing.happened"');
    const done = await set("work-quest", { on: "event:quest.created" });
    expect(done.on).toBe("event:quest.created");
    // A built-in's trigger is writable: its row exists now.
    expect((await row("work-quest")).builtin).toBe(true);
  });

  it("fills a quest arg from quest.created and runs once per quest, skipping a quest tagged needs-human", async ({
    expect,
  }) => {
    await set("work-quest", { on: "event:quest.created" });
    const quests = w.alepha.inject(QuestController);
    for (const [title, tags] of [
      ["Fix the cart", []],
      ["Fix the login", []],
      ["Decide the pricing", ["needs-human"]],
    ] as const) {
      await quests.createQuest.run(
        {
          body: {
            projectId: w.projectId,
            title,
            description: title,
            area: "general",
            priority: "medium",
            tags: [...tags],
          } as never,
        },
        { user: w.owner },
      );
    }
    await w.drain();
    const jobs = await agentJobs();
    expect(jobs).toHaveLength(2);
    expect(jobs.map((it) => it.cause)).toEqual([
      { kind: "event", event: "quest.created" },
      { kind: "event", event: "quest.created" },
    ]);
    expect(
      jobs
        .map((it) => it.args?.[0]?.title ?? "")
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(["Fix the cart", "Fix the login"]);
    expect((await row("work-quest")).lastSkippedReason).toContain(
      "is tagged needs-human",
    );
  });

  it("starts nothing for an event from outside the team until it is trusted (#Q4368)", async ({
    expect,
  }) => {
    await set("triage", { on: "event:feedback.created", settleSeconds: 0 });
    const triggers = w.alepha.inject(PromptTriggers);
    const event = (outside: boolean) => ({
      id: crypto.randomUUID(),
      projectId: w.projectId,
      name: "feedback.created",
      subjectKind: "feedback",
      fields: {
        project: "p",
        title: "t",
        ...(outside ? { outside: true } : {}),
      },
      occurredAt: new Date().toISOString(),
    });
    await triggers.receive(event(true) as never);
    await w.drain();
    expect(await agentJobs()).toHaveLength(0);
    await triggers.receive(event(false) as never);
    await w.drain();
    expect(await agentJobs()).toHaveLength(1);
  });

  it("starts a prompt without args at once with no settle window, and queues a burst during its run as one follow-up", async ({
    expect,
  }) => {
    await set("triage", { on: "event:feedback.created", settleSeconds: 0 });
    await w.submit("One");
    await w.drain();
    const [first] = await agentJobs();
    expect(first?.input.key?.feedbackIds).toHaveLength(1);
    expect(first?.cause).toEqual({ kind: "event", event: "feedback.created" });

    for (const title of ["Two", "Three", "Four"]) await w.submit(title);
    await w.drain();
    expect(await agentJobs()).toHaveLength(1);
    expect(await w.waiting()).toHaveLength(1);

    await endJob(first!.id, "done");
    await w.drain();
    const jobs = await agentJobs();
    expect(jobs).toHaveLength(2);
    expect(jobs.find((it) => it.id !== first!.id)?.cause).toEqual({
      kind: "event",
      event: "feedback.created",
    });
    expect(await w.waiting()).toHaveLength(0);
  });

  it("settles a burst of 8 feedback items into ONE triage run 300 s after the first, its key listing all 8 (#Q4501)", async ({
    expect,
  }) => {
    const done = await set("triage", { on: "event:feedback.created" });
    expect(done.settleSeconds).toBe(300);
    await w.submit("One");
    await w.drain();
    // The window opened with the first event; nothing runs yet.
    expect(await agentJobs()).toHaveLength(0);
    expect((await row("triage")).pending).toBe(true);

    // Later events add nothing and never restart the window.
    await time.travel(200, "seconds");
    for (const title of ["2", "3", "4", "5", "6", "7", "8"]) {
      await w.submit(title);
    }
    await w.drain();
    expect(await agentJobs()).toHaveLength(0);
    const settles = await w.repos.executions.findMany({
      where: { jobName: { eq: "prompts.settle" } },
    });
    expect(settles).toHaveLength(1);

    // 300 s after the FIRST event, not after the last.
    await time.travel(101, "seconds");
    await w.drain();
    const jobs = await agentJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.input.key?.feedbackIds).toHaveLength(8);
    expect(jobs[0]?.cause).toEqual({
      kind: "event",
      event: "feedback.created",
    });
    expect((await row("triage")).pending).toBe(false);
  });

  it("settles a triggered run reading its project a few times, not once per check, breaking no runtime rule (#Q5352)", async ({
    expect,
  }) => {
    await set("triage", { on: "event:feedback.created" });
    for (const title of ["1", "2", "3"]) await w.submit(title);
    await w.drain();
    const violations: RuntimeViolation[] = [];
    w.alepha.events.on("runtime:rule:violated", (violation) => {
      if (violation.route === "prompts.settle") violations.push(violation);
    });
    let projectReads = 0;
    w.alepha.events.on("repository:read:before", ({ tableName }) => {
      if (tableName === "projects") projectReads += 1;
    });

    await time.travel(301, "seconds");
    await w.drain(["prompts.settle"]);

    expect(await agentJobs()).toHaveLength(1);
    // The gate, the freeze check, the reader's permissions (twice) and the
    // triage's own read: the run's resolution (its host, account, agent,
    // repository) reads through the project cache. 18 before #Q5352.
    expect(projectReads).toBeLessThanOrEqual(6);
    expect(violations).toEqual([]);
  });

  it("leaves one follow-up for the events that arrive during a settled run, started by its end (#Q4501)", async ({
    expect,
  }) => {
    await set("triage", { on: "event:feedback.created", settleSeconds: 60 });
    await w.submit("One");
    await w.drain();
    await time.travel(61, "seconds");
    await w.drain();
    const [first] = await agentJobs();
    expect(first).toBeDefined();

    for (const title of ["Two", "Three"]) await w.submit(title);
    await w.drain();
    await time.travel(61, "seconds");
    await w.drain();
    // Its window ended while the first runs: still one job, still pending.
    expect(await agentJobs()).toHaveLength(1);
    expect((await row("triage")).pending).toBe(true);

    await endJob(first!.id, "done");
    await w.drain();
    const jobs = await agentJobs();
    expect(jobs).toHaveLength(2);
    // Everything pending: the two of the burst, and the first, which the
    // test's host did not triage.
    expect(
      jobs.find((it) => it.id !== first!.id)?.input.key?.feedbackIds,
    ).toHaveLength(3);
    expect((await row("triage")).pending).toBe(false);
  });

  it("never starts the follow-up before the burst's window is over, even when the running job ends first (#Q4501)", async ({
    expect,
  }) => {
    await set("triage", { on: "event:feedback.created", settleSeconds: 60 });
    await w.submit("One");
    await w.drain();
    await time.travel(61, "seconds");
    await w.drain();
    const [first] = await agentJobs();

    // A burst starts while the first job runs, and the job ends at once.
    await w.submit("Two");
    await w.drain();
    await endJob(first!.id, "done");
    await w.drain();
    expect(await agentJobs()).toHaveLength(1);

    // The rest of the burst, inside the window, still lands in the one run.
    await time.travel(30, "seconds");
    await w.submit("Three");
    await w.drain();
    expect(await agentJobs()).toHaveLength(1);

    await time.travel(31, "seconds");
    await w.drain();
    const jobs = await agentJobs();
    expect(jobs).toHaveLength(2);
    expect(
      jobs.find((it) => it.id !== first!.id)?.input.key?.feedbackIds,
    ).toHaveLength(3);
  });

  it("re-arms a settled burst a ceiling refused, for when the hour frees up (#Q4501)", async ({
    expect,
  }) => {
    await set("triage", {
      on: "event:feedback.created",
      settleSeconds: 60,
      maxRunsPerHour: 1,
    });
    await w.submit("One");
    await w.drain();
    await time.travel(61, "seconds");
    await w.drain();
    const [first] = await agentJobs();
    await endJob(first!.id, "done");
    await w.drain();

    await w.submit("Two");
    await w.drain();
    await time.travel(61, "seconds");
    await w.drain();
    expect(await agentJobs()).toHaveLength(1);
    const refused = await row("triage");
    expect(refused.lastSkippedReason).toContain("Ceiling reached");
    // Still pending, its settle job pushed again for when a run fits.
    expect(refused.pending).toBe(true);

    await time.travel(1, "hours");
    await w.drain();
    expect(await agentJobs()).toHaveLength(2);
    expect((await row("triage")).pending).toBe(false);
  });

  it("never makes a run by hand wait out the settle window (#Q4501)", async ({
    expect,
  }) => {
    await set("triage", { on: "event:feedback.created" });
    await w.submit("One");
    const out = await w.controller.runPrompt.run(
      { params: { projectId: w.projectId, name: "triage" }, body: {} },
      { user: w.owner },
    );
    expect(out.jobId).toBeDefined();
  });

  it("runs a prompt with its owner's stored roles, the default role added", async ({
    expect,
  }) => {
    const triggers = w.alepha.inject(PromptTriggers) as unknown as {
      ownerToken: (userId: string) => Promise<{ roles?: string[] }>;
    };
    const bare = await w.entities.users.create({ roles: [] });
    expect((await triggers.ownerToken(bare.id)).roles).toEqual(["user"]);

    // A stored role the realm does not declare is dropped, as a token
    // drops it; the default role is added beside the stored ones.
    const member = await w.entities.users.create({
      roles: ["admin", "retired-role"],
    });
    expect((await triggers.ownerToken(member.id)).roles).toEqual([
      "admin",
      "user",
    ]);
  });

  it("runs on its schedule from the hourly check, with its stored arg, claimed once", async ({
    expect,
  }) => {
    const epic = await createTestEpic(w.alepha, await project(), {
      status: "ready",
    });
    await set("work-epic", {
      on: "daily@7",
      argValues: { epic: String(epic.number) },
    });
    const due = (await row("work-epic")).nextRunAt!;
    const triggers = w.alepha.inject(PromptTriggers);
    expect(await triggers.tick(due)).toBe(1);
    expect(await triggers.tick(due)).toBe(0);
    const [job] = await agentJobs();
    expect(job).toMatchObject({
      prompt: "work-epic",
      cause: { kind: "schedule" },
      args: [expect.objectContaining({ value: String(epic.number) })],
    });
    expect((await row("work-epic")).nextRunAt! > due).toBe(true);
  });

  it("runs a choice arg on its first option from a schedule, which stores no value for it (#Q4415)", async ({
    expect,
  }) => {
    await w.controller.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "release",
          text: "Release with a {{bump.value}} bump.",
          args: [
            {
              name: "bump",
              type: "choice",
              accepts: ["minor", "patch", "major"],
            },
          ],
        } as never,
      },
      { user: w.owner },
    );
    await set("release", { on: "daily@7" });
    const due = (await row("release")).nextRunAt!;
    expect(await w.alepha.inject(PromptTriggers).tick(due)).toBe(1);
    const [job] = await agentJobs();
    expect(job).toMatchObject({
      prompt: "release",
      cause: { kind: "schedule" },
      args: [expect.objectContaining({ name: "bump", value: "minor" })],
    });

    // A stored value outside the options is refused when the trigger is set.
    await expect(
      set("release", { on: "daily@7", argValues: { bump: "huge" } }),
    ).rejects.toThrow("is one of minor, patch, major, not 'huge'");
  });

  it("runs a choice arg on its first option from an event, beside the item the event fills (#Q4415)", async ({
    expect,
  }) => {
    await w.controller.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "size-feedback",
          text: "Size {{feedback.reference}} as {{size.value}}.",
          args: [
            { name: "feedback", type: "feedback" },
            { name: "size", type: "choice", accepts: ["small", "large"] },
          ],
        } as never,
      },
      { user: w.owner },
    );
    await set("size-feedback", { on: "event:feedback.created" });
    await w.submit("One");
    await w.drain();
    const [job] = await agentJobs();
    expect(job).toMatchObject({
      prompt: "size-feedback",
      cause: { kind: "event", event: "feedback.created" },
    });
    expect(job?.args).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "size", value: "small" }),
      ]),
    );
  });

  const freeze = (frozen: boolean) =>
    w.alepha
      .inject(HostJobController)
      .setJobsFrozen.run(
        { params: { projectId: w.projectId }, body: { frozen } },
        { user: w.owner },
      );

  it("checks for work first, and skips while the jobs are frozen, recording why", async ({
    expect,
  }) => {
    await set("work-loose-quests", { on: "hourly", check: ["quests"] });
    const triggers = w.alepha.inject(PromptTriggers);
    const due = (await row("work-loose-quests")).nextRunAt!;
    expect(await triggers.tick(due)).toBe(0);
    expect((await row("work-loose-quests")).lastSkippedReason).toBe(
      "Nothing to do",
    );

    await createTestQuest(w.alepha, await project(), { title: "Loose" });
    await freeze(true);
    const next = (await row("work-loose-quests")).nextRunAt!;
    expect(await triggers.tick(next)).toBe(0);
    expect((await row("work-loose-quests")).lastSkippedReason).toBe(
      "Jobs are frozen in this project",
    );
    await freeze(false);
    const then = (await row("work-loose-quests")).nextRunAt!;
    expect(await triggers.tick(then)).toBe(1);
  });

  it("freezes the jobs: cancels the queued ones, leaves a running one, starts no trigger, still runs by hand (#Q4917)", async ({
    expect,
  }) => {
    // One run going, a burst queued behind it.
    await set("triage", { on: "event:feedback.created" });
    const prompts = w.controller;
    const hand = (name: string) =>
      prompts.runPrompt.run(
        { params: { projectId: w.projectId, name }, body: {} },
        { user: w.owner },
      );
    const first = await hand("security-check");
    await hand("triage");
    const before = await agentJobs();
    const running = before.find((it) => it.id === first.jobId)!;
    await ackMachineCommand(w.alepha, running.machineId!, {
      id: running.commandId!,
      status: "running",
    });
    const queued = (await agentJobs()).filter((it) => it.status === "queued");
    expect(queued.length).toBeGreaterThan(0);

    const out = await freeze(true);
    expect(out.frozenAt).toBeDefined();
    expect(out.cancelled).toBe(queued.length);
    const after = await agentJobs();
    for (const job of queued) {
      expect(after.find((it) => it.id === job.id)?.status).toBe("cancelled");
    }
    expect(after.find((it) => it.id === running.id)?.status).toBe("running");

    // The list says it, and a second freeze keeps the first time.
    const list = await w.alepha
      .inject(HostJobController)
      .listProjectJobs.run(
        { params: { projectId: w.projectId }, query: {} },
        { user: w.owner },
      );
    expect(list.frozenAt).toBe(out.frozenAt);
    expect((await freeze(true)).frozenAt).toBe(out.frozenAt);

    // A trigger starts nothing.
    await w.submit("While frozen");
    await w.drain();
    expect(
      (await agentJobs()).filter((it) => it.cause?.kind === "event"),
    ).toHaveLength(0);

    // A follow-up nobody asked for, as the pull request lander starts one,
    // is refused at the queue itself.
    await expect(
      w.alepha.inject(AgentJobs).start({
        projectId: w.projectId,
        startedBy: w.owner.id,
        subjectType: "pull_request",
        subjectId: "1",
        prompt: "Rebase PR #1.",
        source: { mode: "none" },
      }),
    ).rejects.toThrow("Jobs are frozen in this project");

    // A run by hand still starts.
    const count = (await agentJobs()).length;
    const byHand = await hand("triage");
    expect(byHand.jobId).toBeDefined();
    expect(await agentJobs()).toHaveLength(count + 1);

    expect((await freeze(false)).frozenAt).toBeUndefined();
    expect((await project()).jobsFrozenAt ?? undefined).toBeUndefined();
  });

  it("stops at its ceiling with prompt.ceiling.reached once, and disables itself after three failed runs in a row", async ({
    expect,
  }) => {
    await set("security-check", { on: "hourly", maxRunsPerHour: 1 });
    const triggers = w.alepha.inject(PromptTriggers);
    const events = (name: string) =>
      w.repos.events.findMany({ where: { name: { eq: name } } });
    const tick = async () =>
      triggers.tick((await row("security-check")).nextRunAt!);

    expect(await tick()).toBe(1);
    const [first] = await agentJobs();
    await endJob(first!.id, "failed");
    expect(await tick()).toBe(0);
    expect(await tick()).toBe(0);
    expect(await events("prompt.ceiling.reached")).toHaveLength(1);

    await set("security-check", { maxRunsPerHour: 60 });
    for (let i = 0; i < 2; i++) {
      expect(await tick()).toBe(1);
      const running = (await agentJobs()).find(
        (it) => it.status === "queued" || it.status === "running",
      );
      await endJob(running!.id, "failed");
    }
    const disabled = await row("security-check");
    expect(disabled.enabled).toBe(false);
    expect(disabled.consecutiveFailures).toBe(3);
    expect(disabled.lastSkippedReason).toContain(
      "Disabled after 3 failed runs",
    );
    expect(await events("prompt.disabled")).toHaveLength(1);
    expect(await tick()).toBe(0);
  });

  it("records a skip for an item its arg does not accept, never a run", async ({
    expect,
  }) => {
    await set("review-epic", { on: "event:epic.ready" });
    const epics = w.alepha.inject(EpicController);
    const epic = await epics.createEpic.run(
      { params: { projectId: w.projectId }, body: { title: "Cart flow" } },
      { user: w.owner },
    );
    await epics.setEpicStatus.run(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: w.owner },
    );
    await w.drain();
    // review-epic accepts a draft or ready epic: a ready one runs.
    expect(await agentJobs()).toHaveLength(1);

    await set("work-epic", { on: "event:epic.created" });
    await epics.createEpic.run(
      { params: { projectId: w.projectId }, body: { title: "Second" } },
      { user: w.owner },
    );
    await w.drain();
    // work-epic does not accept a draft: a recorded skip.
    expect(await agentJobs()).toHaveLength(1);
    expect((await row("work-epic")).lastSkippedReason).toContain(
      "accepts a epic ready or in_progress",
    );
  });

  it("excludes dependency-blocked ready epics from workableEpics and skips triggered work-epic while allowing review-epic (#Q5411)", async ({
    expect,
  }) => {
    const planPrompts = w.alepha.inject(PlanPrompts);
    const epics = w.alepha.inject(EpicController);
    const p = await project();
    const predecessor = await createTestEpic(w.alepha, p, {
      status: "in_progress",
    });
    const blocked = await epics.createEpic.run(
      {
        params: { projectId: w.projectId },
        body: { title: "Follow-up", dependsOn: predecessor.id },
      },
      { user: w.owner },
    );
    await createTestQuest(w.alepha, p, { epicId: blocked.id });

    // Trigger both work-epic and review-epic on epic.ready.
    await set("work-epic", { on: "event:epic.ready" });
    await set("review-epic", { on: "event:epic.ready" });

    await epics.setEpicStatus.run(
      { params: { id: blocked.id }, body: { status: "ready" } },
      { user: w.owner },
    );
    await w.drain();

    // workableEpics ignores the blocked ready epic (predecessor is in_progress).
    expect(await planPrompts.workableEpics(w.projectId)).toBe(false);

    // Triggered work-epic skipped cleanly without incrementing failures;
    // review-epic still ran for the blocked epic.
    const jobs = await agentJobs();
    expect(jobs.map((it) => it.prompt)).toEqual(["review-epic"]);
    const workRow = await row("work-epic");
    expect(workRow.lastSkippedReason).toContain(
      `depends on Epic #E${predecessor.number}`,
    );
    expect(workRow.consecutiveFailures).toBe(0);
    expect(workRow.enabled).toBe(true);

    // Landing predecessor still excludes it from workableEpics.
    await w.entities.epics.updateById(predecessor.id, { status: "landing" });
    expect(await planPrompts.workableEpics(w.projectId)).toBe(false);

    // Completed predecessor unblocks workableEpics.
    await w.entities.epics.updateById(predecessor.id, { status: "completed" });
    expect(await planPrompts.workableEpics(w.projectId)).toBe(true);
  });
});
