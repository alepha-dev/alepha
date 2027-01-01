import {
  HostJobService,
  ProjectCapabilityController,
  UnfinishedJobCheck,
} from "@lore/core/api";
import { comments } from "@lore/core/schemas";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { EpicController } from "@lore/plan/api";
import { createTestQuest } from "@lore/plan/testing";
import {
  ContextLimitContinuation,
  PromptController,
  PromptRunService,
} from "@lore/prompts/api";
import { AlephaError } from "alepha";
import { RepositoryProvider } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Automatic fresh-session continuation when a quest or epic agent job fails
 * because it hit the model's context-window limit (#Q4982).
 */
describe("context-limit auto-continuation", () => {
  let w: AutomationWorld;
  let prompts: PromptController;
  let continuation: ContextLimitContinuation;

  beforeEach(async () => {
    w = await automationWorld();
    prompts = w.alepha.inject(PromptController);
    continuation = w.alepha.inject(ContextLimitContinuation);
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
  });

  afterEach(async () => {
    await w.stop();
  });

  const run = (name: string, body: Record<string, unknown> = {}) =>
    prompts.runPrompt.run(
      { params: { projectId: w.projectId, name }, body: body as never },
      { user: w.owner },
    );

  const jobOf = (id: string | undefined) =>
    w.repos.jobs.getOne({ where: { id: { eq: id as string } } });

  const sessionStarted = (jobId: string) =>
    w.repos.logs.create({
      jobId,
      stream: "stdout",
      offset: 0,
      data: `${JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-4-6", cwd: "/w" })}\n`,
    });

  const failJob = async (
    jobId: string,
    reason: string,
    status: "failed" | "timed_out" = "failed",
  ) => {
    const row = await jobOf(jobId);
    if (!row.commandId) {
      throw new AlephaError(`Job ${jobId} was never dispatched`);
    }
    await ackMachineCommand(w.alepha, row.machineId!, {
      id: row.commandId,
      status: "running",
    });
    await endTestJob(w.alepha, row.machineId!, row.commandId, {
      status,
      reason,
    });
    return jobOf(jobId);
  };

  it("classifies context-limit reasons distinctly from quota and ordinary errors", ({
    expect,
  }) => {
    for (const reason of [
      "the agent exited with status 1: context_limit: Prompt is too long",
      "Prompt is too long",
      "context_length_exceeded: maximum context length is 200000 tokens",
      "Request exceeds the model's context window",
      "input length and max_tokens exceed context limit",
      "too many tokens in prompt",
    ]) {
      expect(
        ContextLimitContinuation.isContextLimitReason(reason),
        reason,
      ).toBe(true);
    }

    for (const reason of [
      "quota_exceeded: Execution failed: CAPIError: 402",
      "RESOURCE_EXHAUSTED: token limit quota exceeded",
      "You have exceeded your monthly quota",
      "Credit balance is too low",
      "the agent exited with status 1",
      "",
      undefined,
    ]) {
      expect(
        ContextLimitContinuation.isContextLimitReason(reason),
        String(reason),
      ).toBe(false);
    }
  });

  it("continues a work-quest job in its workspace and branch with a fresh session, preserved model, note, and lineage", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const quest = await createTestQuest(w.alepha, project);
    const first = await jobOf(
      (
        await run("work-quest", {
          args: { quest: String(quest.shortId) },
          model: "claude-sonnet-4-6",
        })
      ).jobId,
    );
    await sessionStarted(first.id);
    await w.repos.jobs.updateById(first.id, {
      status: "failed",
      reason:
        "the agent exited with status 1: context_limit: Prompt is too long",
      endedAt: "2026-12-11T12:00:00.000Z",
    });

    const outcome = await continuation.continueJob(first.id);
    expect(outcome.jobId).toBeDefined();

    const next = await jobOf(outcome.jobId);
    expect(next.id).not.toBe(first.id);
    expect(next.machineId).toBe(first.machineId);
    expect(next.input.agent).toBe(first.input.agent);
    expect(next.input.model).toBe("claude-sonnet-4-6");
    expect(next.input.workspace).toBe(first.input.workspace);
    expect(next.input.source).toEqual({
      mode: "write",
      branch: `q/${quest.shortId}`,
      resume: true,
    });
    // Fresh agent session: never resumes the overflowed conversation.
    expect(next.input.session?.id).toBeDefined();
    expect(next.input.session?.id).not.toBe(first.input.session?.id);
    expect(next.input.session?.resume).toBeUndefined();
    // Brief continuation note prepended to prompt.
    expect(next.input.prompt).toContain("Automatic continuation");
    expect(next.input.prompt).toContain(first.id.slice(0, 8));
    // Lineage recorded on cause.
    expect(next.cause).toEqual({
      kind: "continuation",
      parentJobId: first.id,
      attempt: 1,
      reason: "context_limit",
      origin: "hand",
    });

    // Idempotent: a duplicate call for the same failed job does nothing.
    const dup = await continuation.continueJob(first.id);
    expect(dup.jobId).toBeUndefined();
    expect(dup.skipped).toContain("already");
  });

  it("skips when the quest or epic is already completed, and filters out non-quest/epic prompts", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const quest = await createTestQuest(w.alepha, project);

    // Completed quest: no continuation.
    const qJob = await jobOf(
      (await run("work-quest", { args: { quest: String(quest.shortId) } }))
        .jobId,
    );
    await w.entities.quests.updateById(quest.id, {
      completedAt: "2026-12-11T12:00:00.000Z",
    });
    await w.repos.jobs.updateById(qJob.id, {
      status: "failed",
      reason: "context_limit: Prompt is too long",
    });
    const completedOut = await continuation.continueJob(qJob.id);
    expect(completedOut.jobId).toBeUndefined();
    expect(completedOut.skipped).toContain("no unfinished work");

    // Open epic: continues; completed epic: skipped.
    const epicApi = w.alepha.inject(EpicController);
    const epic = await epicApi.createEpic.run(
      {
        params: { projectId: w.projectId },
        body: { title: "Big Epic", description: "Lots of quests" },
      },
      { user: w.owner },
    );
    await createTestQuest(w.alepha, project, { epicId: epic.id });
    await epicApi.setEpicStatus.run(
      {
        params: { id: epic.id },
        body: { status: "ready" },
      },
      { user: w.owner },
    );
    const eJob = await jobOf(
      (await run("work-epic", { args: { epic: String(epic.number) } })).jobId,
    );
    await w.repos.jobs.updateById(eJob.id, {
      status: "failed",
      reason: "context_limit: maximum context length exceeded",
    });
    const epicOut = await continuation.continueJob(eJob.id);
    expect(epicOut.jobId).toBeDefined();

    await w.repos.jobs.updateById(epicOut.jobId!, {
      status: "failed",
      reason: "context_limit: maximum context length exceeded",
    });
    // A landing epic stops it as a completed one does (#Q5102): its work
    // is done, its pull request Lore's to land.
    await w.entities.epics.updateById(epic.id, { status: "landing" });
    const landingEpicOut = await continuation.continueJob(epicOut.jobId!);
    expect(landingEpicOut.jobId).toBeUndefined();
    expect(landingEpicOut.skipped).toContain("no unfinished work");
    await w.entities.epics.updateById(epic.id, { status: "completed" });
    const doneEpicOut = await continuation.continueJob(epicOut.jobId!);
    expect(doneEpicOut.jobId).toBeUndefined();
    expect(doneEpicOut.skipped).toContain("no unfinished work");

    // Non-quest/epic prompt: out of scope.
    const secJob = await jobOf((await run("security-check")).jobId);
    await w.repos.jobs.updateById(secJob.id, {
      status: "failed",
      reason: "context_limit: Prompt is too long",
    });
    const secOut = await continuation.continueJob(secJob.id);
    expect(secOut.jobId).toBeUndefined();
    expect(secOut.skipped).toContain("not a quest or epic");

    // Custom prompt with a quest arg: in scope!
    const openQuest = await createTestQuest(w.alepha, project);
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "custom-quest-work",
          title: "Custom Quest Work",
          text: "Finish {{quest.reference}}",
          args: [{ name: "quest", type: "quest" }],
          source: "write",
        },
      },
      { user: w.owner },
    );
    const customJob = await jobOf(
      (
        await run("custom-quest-work", {
          args: { quest: String(openQuest.shortId) },
        })
      ).jobId,
    );
    await w.repos.jobs.updateById(customJob.id, {
      status: "failed",
      reason: "context_limit: Prompt is too long",
    });
    const customOut = await continuation.continueJob(customJob.id);
    expect(customOut.jobId).toBeDefined();
  });

  it("handles work-loose-quests unfinished work check and enforces the retry cap and trigger failure rules", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const quest = await createTestQuest(w.alepha, project);

    // Configure work-loose-quests with a trigger so we also test consecutiveFailures.
    await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "work-loose-quests" },
        body: { on: "hourly", enabled: true },
      },
      { user: w.owner },
    );

    // Start root job as a schedule-triggered run.
    const runs = w.alepha.inject(PromptRunService);
    const rootOut = await runs.run(
      w.projectId,
      w.owner,
      "work-loose-quests",
      {},
      { kind: "schedule" },
    );
    let currentId = rootOut.jobId!;

    // Attempts 1, 2, 3 succeed via the real host:job:ended -> prompts.context-continue
    // pipeline and do NOT increment consecutiveFailures.
    for (
      let attempt = 1;
      attempt <= ContextLimitContinuation.MAX_ATTEMPTS;
      attempt++
    ) {
      await failJob(currentId, "context_limit: Prompt is too long");
      const promptRow = await prompts.getPrompt.run(
        { params: { projectId: w.projectId, name: "work-loose-quests" } },
        { user: w.owner },
      );
      expect(promptRow.consecutiveFailures).toBe(0);
      expect(promptRow.enabled).toBe(true);

      await w.drain(["prompts.context-continue", "prompts.dequeue"]);
      const all = await w.repos.jobs.findMany({
        where: {
          projectId: { eq: w.projectId },
          prompt: { eq: "work-loose-quests" },
        },
      });
      const nextJob = all.find(
        (it) =>
          it.cause?.kind === "continuation" &&
          it.cause.parentJobId === currentId,
      );
      expect(nextJob).toBeDefined();
      expect(nextJob!.cause).toEqual({
        kind: "continuation",
        parentJobId: currentId,
        attempt,
        reason: "context_limit",
        origin: "schedule",
      });
      currentId = nextJob!.id;
    }

    // Attempt 4 exceeds MAX_ATTEMPTS: cap terminates the chain and trigger failure IS recorded.
    await failJob(currentId, "context_limit: Prompt is too long");
    await w.drain(["prompts.context-continue", "prompts.dequeue"]);
    const capped = await continuation.continueJob(currentId);
    expect(capped.jobId).toBeUndefined();
    expect(capped.skipped).toContain("cap");

    const promptAfterCap = await prompts.getPrompt.run(
      { params: { projectId: w.projectId, name: "work-loose-quests" } },
      { user: w.owner },
    );
    expect(promptAfterCap.consecutiveFailures).toBe(1);

    // When no loose quests remain, work-loose-quests does not continue.
    await w.entities.quests.updateById(quest.id, {
      completedAt: "2026-12-11T12:00:00.000Z",
    });
    const freshLoose = await jobOf((await run("work-loose-quests")).jobId);
    await w.repos.jobs.updateById(freshLoose.id, {
      status: "failed",
      reason: "context_limit: Prompt is too long",
    });
    const noWork = await continuation.continueJob(freshLoose.id);
    expect(noWork.jobId).toBeUndefined();
    expect(noWork.skipped).toContain("no unfinished work");
  });

  it("respects frozen project, disabled prompts capability, offline host, and active duplicate gates", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const quest = await createTestQuest(w.alepha, project);
    const first = await jobOf(
      (await run("work-quest", { args: { quest: String(quest.shortId) } }))
        .jobId,
    );
    await w.repos.jobs.updateById(first.id, {
      status: "failed",
      reason: "context_limit: Prompt is too long",
    });

    // Frozen project blocks continuation.
    await w.entities.projects.updateById(w.projectId, {
      jobsFrozenAt: "2026-12-11T12:00:00.000Z",
    });
    expect((await continuation.continueJob(first.id)).skipped).toContain(
      "frozen",
    );
    await w.entities.projects.updateById(w.projectId, {
      jobsFrozenAt: null as never,
    });

    // Offline host blocks continuation.
    await w.repos.machines.updateById(w.hostId, {
      offlineSince: "2026-12-11T10:00:00.000Z",
    });
    expect((await continuation.continueJob(first.id)).skipped).toContain(
      "offline",
    );
    await w.repos.machines.updateById(w.hostId, {
      offlineSince: null as never,
    });

    // Active run for the same prompt + args blocks duplicate continuation.
    const active = await jobOf(
      (await run("work-quest", { args: { quest: String(quest.shortId) } }))
        .jobId,
    );
    expect(["queued", "running"]).toContain(active.status);
    expect((await continuation.continueJob(first.id)).skipped).toContain(
      "already active",
    );
    await w.repos.jobs.updateById(active.id, { status: "cancelled" });

    // Disabled prompts capability blocks continuation.
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "prompts" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    expect((await continuation.continueJob(first.id)).skipped).toContain(
      "Prompts is off",
    );
  });

  it("does not misclassify 429 rate-limit token messages as context limits, releases pending triggers on skipped continuation, and avoids leaking a model across agents (#Q4982)", async ({
    expect,
  }) => {
    expect(
      ContextLimitContinuation.isContextLimitFailure({
        kind: "agent",
        status: "failed",
        reason: "HTTP 429 rate limit exceeded: token limit per minute",
      }),
    ).toBe(false);

    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const quest = await createTestQuest(w.alepha, project);

    await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "work-loose-quests" },
        body: {
          trigger: { event: "quest.created", settle: 0 },
        } as never,
      },
      { user: w.owner },
    );

    const first = await jobOf(
      (
        await w.alepha
          .inject(PromptRunService)
          .run(
            w.projectId,
            w.owner,
            "work-loose-quests",
            { model: "claude-sonnet-4-6" },
            { kind: "event", event: "quest.created" },
          )
      ).jobId,
    );

    // Mark the prompt row pending as if an event arrived mid-run, then mark
    // the host offline so continuation is skipped with releaseQueue=true.
    const row = await w.repos.prompts.getOne({
      where: {
        projectId: { eq: w.projectId },
        name: { eq: "work-loose-quests" },
      },
    });
    await w.repos.prompts.updateById(row.id, {
      pending: true,
      pendingAt: "2026-01-01T00:00:00.000Z",
    });
    await w.repos.machines.updateById(w.hostId, {
      offlineSince: "2026-12-11T10:00:00.000Z",
    });

    await failJob(first.id, "context_limit: Prompt is too long");
    await w.drain([
      "prompts.context-continue",
      "prompts.dequeue",
      "prompts.settle",
    ]);

    const after = await w.repos.prompts.getOne({
      where: { id: { eq: row.id } },
    });
    // `settle` ran and cleared `pending` instead of leaving it stranded.
    expect(after.pending).toBe(false);

    // Bring host back online with a second agent and verify continuing on a
    // different agent does NOT inherit the claude model ID.
    await w.repos.machines.updateById(w.hostId, {
      offlineSince: null as never,
    });
    await setTestRunners(w.alepha, w.machineId, {
      tools: [
        { name: "claude", kind: "agent", found: true, version: "2" },
        { name: "copilot", kind: "agent", found: true, version: "1" },
      ],
    });
    const switched = await jobOf(
      (
        await run("work-loose-quests", {
          continue: first.id,
          agent: "copilot",
        })
      ).jobId,
    );
    expect(quest.id).toBeGreaterThan(0);
    expect(switched.input.agent).toBe("copilot");
    expect(switched.input.model).not.toBe("claude-sonnet-4-6");
  });
});

/**
 * A write job that exits 0 with its own work left (#Q5150): not reported
 * succeeded, continued in its own session at most twice, then its quests
 * handed back with a comment.
 */
describe("a job that exits 0 unfinished", () => {
  let w: AutomationWorld;
  let prompts: PromptController;

  beforeEach(async () => {
    w = await automationWorld();
    prompts = w.alepha.inject(PromptController);
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
  });

  afterEach(async () => {
    await w.stop();
  });

  const jobOf = (id: string | undefined) =>
    w.repos.jobs.getOne({ where: { id: { eq: id as string } } });

  /**
   * The job's agent reported its session, so a continuation resumes it.
   */
  const sessionStarted = (jobId: string) =>
    w.repos.logs.create({
      jobId,
      stream: "stdout",
      offset: 0,
      data: `${JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-4-6", cwd: "/w" })}\n`,
    });

  /**
   * The job's key accepted the quest: stamped with the job, in progress.
   */
  const holds = (questId: number, jobId: string) =>
    w.entities.quests.updateById(questId, {
      acceptedAt: "2026-12-14T21:40:00.000Z",
      acceptedBy: w.owner.id,
      agentJobId: jobId,
      workedByJobId: jobId,
    } as never);

  /**
   * Bay reports the job done, its agent having exited 0.
   */
  const exitZero = async (jobId: string) => {
    const row = await jobOf(jobId);
    if (!row.commandId) throw new AlephaError(`Job ${jobId} never dispatched`);
    await ackMachineCommand(w.alepha, row.machineId!, {
      id: row.commandId,
      status: "running",
    });
    await endTestJob(w.alepha, row.machineId!, row.commandId, {
      status: "done",
      exitCode: 0,
    });
    return jobOf(jobId);
  };

  const continuationOf = async (jobId: string, prompt = "work-loose-quests") =>
    (
      await w.repos.jobs.findMany({
        where: {
          projectId: { eq: w.projectId },
          prompt: { eq: prompt },
        },
      })
    ).find(
      (it) =>
        it.cause?.kind === "continuation" && it.cause.parentJobId === jobId,
    );

  it("reads as unfinished with a quest in progress, continues it in its own session twice, then hands the quest back with a comment", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const quest = await createTestQuest(w.alepha, project);
    const first = await jobOf(
      (
        await prompts.runPrompt.run(
          {
            params: { projectId: w.projectId, name: "work-loose-quests" },
            body: {},
          },
          { user: w.owner },
        )
      ).jobId,
    );
    let current = first;
    for (
      let attempt = 1;
      attempt <= ContextLimitContinuation.MAX_UNFINISHED_ATTEMPTS;
      attempt++
    ) {
      await sessionStarted(current.id);
      await holds(quest.id, current.id);
      const ended = await exitZero(current.id);
      expect(ended.status).toBe("failed");
      expect(ended.reason).toBe(
        `unfinished: the agent exited 0 with quest #Q${quest.shortId} still in progress`,
      );
      await w.drain(["prompts.context-continue", "prompts.dequeue"]);
      const next = await continuationOf(current.id);
      expect(next).toBeDefined();
      expect(next!.cause).toEqual({
        kind: "continuation",
        parentJobId: current.id,
        attempt,
        reason: "unfinished",
        origin: "hand",
      });
      // Its own conversation, workspace and branch.
      expect(next!.input.session).toEqual({
        id: current.input.session!.id,
        resume: true,
      });
      expect(next!.input.workspace).toBe(current.input.workspace);
      expect(next!.input.source).toMatchObject({
        mode: "write",
        branch: current.input.source!.branch,
        resume: true,
      });
      expect(next!.input.prompt).toContain("ended before its work was done");
      expect(next!.input.prompt).toContain("quest_accept");
      current = next!;
    }

    // Still unfinished past the cap: no third run, the quest back in To do
    // with a comment naming the job.
    await sessionStarted(current.id);
    await holds(quest.id, current.id);
    expect((await exitZero(current.id)).status).toBe("failed");
    await w.drain(["prompts.context-continue", "prompts.dequeue"]);
    expect(await continuationOf(current.id)).toBeUndefined();
    const back = await w.entities.quests.getOne({
      where: { id: { eq: quest.id } },
    });
    expect(back.acceptedAt).toBeUndefined();
    expect(back.agentJobId).toBeUndefined();
    const said = await w.alepha
      .inject(RepositoryProvider)
      .getRepository(comments)
      .findMany({ where: { subjectId: { eq: quest.id } } });
    expect(
      said.some(
        (it) =>
          it.body.includes(current.id.slice(0, 8)) &&
          it.body.includes("unfinished:"),
      ),
    ).toBe(true);
  });

  const lastComment = async (questId: number) =>
    (
      await w.alepha
        .inject(RepositoryProvider)
        .getRepository(comments)
        .findMany({
          where: { subjectId: { eq: questId } },
          orderBy: [{ column: "id", direction: "desc" }],
          limit: 1,
        })
    )[0]?.body ?? "";

  const PROMISE = "Lore continues such a job by itself";

  for (const name of ["dependency-update", "vendor-sync", "work-feedback"]) {
    it(`continues ${name} too, and its quest's comment promises it only while one is due (#Q6054)`, async ({
      expect,
    }) => {
      const project = await w.entities.projects.getOne({
        where: { id: { eq: w.projectId } },
      });
      const quest = await createTestQuest(w.alepha, project);
      const args: Record<string, string> = {};
      if (name === "work-feedback") {
        args.feedback = String((await w.file()).shortId);
      }
      let current = await jobOf(
        (
          await prompts.runPrompt.run(
            { params: { projectId: w.projectId, name }, body: { args } },
            { user: w.owner },
          )
        ).jobId,
      );
      for (
        let attempt = 1;
        attempt <= ContextLimitContinuation.MAX_UNFINISHED_ATTEMPTS;
        attempt++
      ) {
        await sessionStarted(current.id);
        await holds(quest.id, current.id);
        expect((await exitZero(current.id)).reason).toMatch(/^unfinished:/);
        expect(await lastComment(quest.id)).toContain(PROMISE);
        await w.drain(["prompts.context-continue", "prompts.dequeue"]);
        const next = await continuationOf(current.id, name);
        expect(next?.cause).toMatchObject({ attempt, reason: "unfinished" });
        expect(next!.input.session).toEqual({
          id: current.input.session!.id,
          resume: true,
        });
        expect(next!.input.workspace).toBe(current.input.workspace);
        expect(next!.input.source!.branch).toBe(current.input.source!.branch);
        current = next!;
      }

      await sessionStarted(current.id);
      await holds(quest.id, current.id);
      expect((await exitZero(current.id)).reason).toMatch(/^unfinished:/);
      const last = await lastComment(quest.id);
      expect(last).toContain(current.id.slice(0, 8));
      expect(last).not.toContain(PROMISE);
      expect(last).toContain("**Run again**");
      await w.drain(["prompts.context-continue", "prompts.dequeue"]);
      expect(await continuationOf(current.id, name)).toBeUndefined();
    });
  }

  it("promises no continuation for a job with no prompt (#Q6054)", ({
    expect,
  }) => {
    const reason = "unfinished: the agent exited 0 with quest #Q1";
    expect(UnfinishedJobCheck.isContinued({ reason })).toBe(false);
    expect(
      UnfinishedJobCheck.isContinued({ reason, prompt: "dependency-update" }),
    ).toBe(true);
  });

  const failedEvents = () =>
    w.repos.events.findMany({
      where: {
        projectId: { eq: w.projectId },
        name: { eq: "agent.job.failed" },
      },
    });

  const startLoose = async () =>
    jobOf(
      (
        await prompts.runPrompt.run(
          {
            params: { projectId: w.projectId, name: "work-loose-quests" },
            body: {},
          },
          { user: w.owner },
        )
      ).jobId,
    );

  it("tells no failure while a continuation follows, and the chain's last attempt tells once (#Q5866)", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const quest = await createTestQuest(w.alepha, project);
    let current = await startLoose();
    for (
      let attempt = 1;
      attempt <= ContextLimitContinuation.MAX_UNFINISHED_ATTEMPTS;
      attempt++
    ) {
      await sessionStarted(current.id);
      await holds(quest.id, current.id);
      expect((await exitZero(current.id)).status).toBe("failed");
      await w.drain(["prompts.context-continue", "prompts.dequeue"]);
      // Continued: not over, nothing said.
      expect(await failedEvents()).toHaveLength(0);
      current = (await continuationOf(current.id))!;
      expect(current).toBeDefined();
    }

    // Past the cap: the last attempt tells, once.
    await sessionStarted(current.id);
    await holds(quest.id, current.id);
    expect((await exitZero(current.id)).status).toBe("failed");
    await w.drain(["prompts.context-continue", "prompts.dequeue"]);
    const events = await failedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.fields.job_id).toBe(current.id);
    expect(String(events[0]?.fields.reason)).toMatch(/^unfinished:/);
  });

  it("tells the failure when its queued continuation does not start (#Q5866)", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const quest = await createTestQuest(w.alepha, project);
    const first = await startLoose();
    await sessionStarted(first.id);
    await holds(quest.id, first.id);
    expect((await exitZero(first.id)).status).toBe("failed");
    expect(await failedEvents()).toHaveLength(0);
    // Frozen before the continuation runs: it is skipped, the chain ends.
    await w.entities.projects.updateById(w.projectId, {
      jobsFrozenAt: "2026-12-21T12:00:00.000Z",
    });
    await w.drain(["prompts.context-continue", "prompts.dequeue"]);
    expect(await continuationOf(first.id)).toBeUndefined();
    const events = await failedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.fields.job_id).toBe(first.id);
  });
});

describe("a run its machine lost (#Q5216)", () => {
  let w: AutomationWorld;
  let prompts: PromptController;

  beforeEach(async () => {
    w = await automationWorld();
    prompts = w.alepha.inject(PromptController);
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
  });

  afterEach(async () => {
    await w.stop();
  });

  const jobOf = (id: string | undefined) =>
    w.repos.jobs.getOne({ where: { id: { eq: id as string } } });

  /** Bay's report of a job a restart killed: failed, its step `lost`. */
  const lose = async (jobId: string) => {
    const row = await jobOf(jobId);
    if (!row.commandId) throw new AlephaError(`Job ${jobId} never dispatched`);
    await ackMachineCommand(w.alepha, row.machineId!, {
      id: row.commandId,
      status: "running",
    });
    await endTestJob(w.alepha, row.machineId!, row.commandId, {
      status: "failed",
      step: "lost",
      reason:
        "lost: bay restarted while this job ran, and its agent did not survive it",
    });
    return jobOf(jobId);
  };

  const continuationOf = async (jobId: string) =>
    (
      await w.repos.jobs.findMany({ where: { projectId: { eq: w.projectId } } })
    ).find(
      (it) =>
        it.cause?.kind === "continuation" && it.cause.parentJobId === jobId,
    );

  it("ends failed, never cancelled, and is continued once whatever its prompt, its session resumed", async ({
    expect,
  }) => {
    const first = await jobOf(
      (
        await prompts.runPrompt.run(
          {
            params: { projectId: w.projectId, name: "security-check" },
            body: {},
          },
          { user: w.owner },
        )
      ).jobId,
    );
    await w.repos.logs.create({
      jobId: first.id,
      stream: "stdout",
      offset: 0,
      data: `${JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-4-6", cwd: "/w" })}\n`,
    });
    const ended = await lose(first.id);
    expect(ended.status).toBe("failed");
    expect(ended.reason).toMatch(/^lost: bay restarted/);
    expect(ContextLimitContinuation.continuableOf(ended)).toBe("lost");

    await w.drain(["prompts.context-continue", "prompts.dequeue"]);
    const next = await continuationOf(first.id);
    expect(next).toBeDefined();
    expect(next!.prompt).toBe("security-check");
    expect(next!.cause).toEqual({
      kind: "continuation",
      parentJobId: first.id,
      attempt: 1,
      reason: "lost",
      origin: "hand",
    });
    expect(next!.input.session).toEqual({
      id: first.input.session!.id,
      resume: true,
    });
    expect(next!.input.workspace).toBe(first.input.workspace);
    expect(next!.input.prompt).toContain("was lost when its machine restarted");

    // Lost again: once is the cap, never a loop.
    expect((await lose(next!.id)).status).toBe("failed");
    await w.drain(["prompts.context-continue", "prompts.dequeue"]);
    expect(await continuationOf(next!.id)).toBeUndefined();
  });

  it("continues a run lost before its agent started, in a session of its own", async ({
    expect,
  }) => {
    const first = await jobOf(
      (
        await prompts.runPrompt.run(
          {
            params: { projectId: w.projectId, name: "security-check" },
            body: {},
          },
          { user: w.owner },
        )
      ).jobId,
    );
    // No session reported: the machine lost it while it pulled.
    expect((await lose(first.id)).status).toBe("failed");
    await w.drain(["prompts.context-continue", "prompts.dequeue"]);
    const next = await continuationOf(first.id);
    expect(next).toBeDefined();
    expect(next!.input.session?.resume).toBeUndefined();
    expect(next!.input.workspace).toBe(first.input.workspace);
  });

  it("counts a lost run in its chain, once in a row, so lost and unfinished cannot alternate forever", ({
    expect,
  }) => {
    const cause = (reason: string, attempt: number) => ({
      kind: "continuation" as const,
      reason,
      attempt,
    });
    // A hand run, or any continuation but a lost one's: continued.
    expect(ContextLimitContinuation.withinCap("lost", undefined)).toBe(true);
    expect(
      ContextLimitContinuation.withinCap("lost", cause("unfinished", 2)),
    ).toBe(true);
    // A lost run's continuation lost again: not continued.
    expect(ContextLimitContinuation.withinCap("lost", cause("lost", 1))).toBe(
      false,
    );
    // The lost continuation took the chain's next slot (3), so the run that
    // follows it, ending unfinished, is past the unfinished cap of 2.
    expect(ContextLimitContinuation.nextAttempt(cause("unfinished", 2))).toBe(
      3,
    );
    expect(
      ContextLimitContinuation.withinCap("unfinished", cause("lost", 3)),
    ).toBe(false);
  });

  it("ends cancelled when a member had asked to stop it, and is not continued", async ({
    expect,
  }) => {
    const first = await jobOf(
      (
        await prompts.runPrompt.run(
          {
            params: { projectId: w.projectId, name: "security-check" },
            body: {},
          },
          { user: w.owner },
        )
      ).jobId,
    );
    await ackMachineCommand(w.alepha, first.machineId!, {
      id: first.commandId!,
      status: "running",
    });
    await w.alepha.inject(HostJobService).cancel(first.id);
    // The machine restarted since: it answers the cancel with a lost job.
    await endTestJob(w.alepha, first.machineId!, first.commandId!, {
      status: "failed",
      step: "lost",
      reason:
        "lost: this bay runs no such job: it restarted since the job started, or never started it",
    });
    const ended = await jobOf(first.id);
    expect(ended.status).toBe("cancelled");
    await w.drain(["prompts.context-continue", "prompts.dequeue"]);
    expect(await continuationOf(first.id)).toBeUndefined();
  });
});
