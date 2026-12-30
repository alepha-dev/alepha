import {
  ChatAssistantController,
  ChatMessageController,
  JobSessionService,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobController,
  HostJobService,
  JobKeyService,
  JobSessions,
  ProjectCapabilityController,
  ProjectEventController,
  ProjectSecurityService,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { QuestController } from "@lore/plan/api";
import { createTestEpic, WorkTestEntities } from "@lore/plan/testing";
import {
  AgentRunPreamble,
  ContextLimitContinuation,
  PromptController,
} from "@lore/prompts/api";
import { RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DbCacheProvider, ormRulesOptions } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Live mid-run chatbox steering, file drops & resume-by-reply on `Job` Agent
 * Sessions (#E236, #Q5598):
 * - Mid-run message dispatches `job-message` (`machine_commands.requestedBy: user.id`),
 *   records `chat_messages.authorId: user.id`, and includes attachment refs.
 * - Running job's `ak_lorejob_*` key reads its own session's attachment via
 *   `getChatAttachment` (`chat_attachment_get`) even when `chat` capability is OFF
 *   (and another job's key is refused).
 * - Gated on `machine:read` + `prompt.permission` (403 for `machine:read`-only).
 * - Reply-to-resume works on ALL terminal statuses (`succeeded`, `failed`,
 *   context-limit -> `freshSession: true`), threading into the SAME `Job` room
 *   and minting a fresh `ak_lorejob_*` key for the replying user; refuses cleanly
 *   when the write branch's PR is already merged.
 * - `ContextLimitContinuation` auto-continuation threads into the SAME `Job` room.
 */
describe("Job Session Live Steering & Resume (#E236, #Q5598)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-job-session-steering-0123456789",
    });
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2",
          messages: true,
        },
      ],
    });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        agent: "claude",
        kind: "subscription",
        name: "Work Claude",
        secret: "sk-ant-oat01-test-key-0123456789",
      },
      w.owner,
    );
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  it("steers a running Job session with file attachment (even with chat capability OFF), enforces prompt.permission, and scopes attachment reads to the session's job key", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const assistant = w.alepha.inject(ChatAssistantController);
    const messages = w.alepha.inject(ChatMessageController);
    const jobsService = w.alepha.inject(HostJobService);
    const jobKeys = w.alepha.inject(JobKeyService);
    const caps = w.alepha.inject(ProjectCapabilityController);

    // Keep `chat` OFF and `prompts` ON to verify prompts-only file drops + steering.
    await caps.setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: false },
      },
      { user: w.owner },
    );

    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "audit-repo",
          title: "Audit repo",
          text: "Audit the project carefully.",
          source: "none",
        },
      },
      { user: w.owner },
    );

    const runOut = await prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "audit-repo" },
        body: {},
      },
      { user: w.owner },
    );
    const jobId = runOut.jobId!;
    const roomId = runOut.roomId!;

    // Pump & ack the job to running so it becomes pokeable.
    await jobsService.pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(jobId);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: dispatched.commandId!,
      status: "running",
    });

    // Member with `machine:read` only (no `quest:update`) sees `canSteer: false` and is refused (403).
    const orgId = await w.alepha
      .inject(ProjectSecurityService)
      .organizationIdOf(w.projectId);
    await w.alepha.inject(RankService).save(
      orgId,
      {
        key: "job-viewer",
        name: "Job Viewer",
        permissions: ["project:read", "machine:read"],
      },
      w.owner,
    );
    const viewer = await w.entities.users.create({
      roles: ["user"],
      email: "job-viewer@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, viewer.id, {
      rank: "job-viewer",
    });
    const viewerToken: UserAccountToken = {
      id: viewer.id,
      email: viewer.email,
      name: viewer.username,
      roles: ["user"],
    };

    const viewerSession = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId } },
      { user: viewerToken },
    );
    expect(viewerSession.hostJob?.pokeable).toBe(true);
    expect(viewerSession.hostJob?.canSteer).toBe(false);
    expect(viewerSession.hostJob?.steerPermission).toBe("machine:update");

    await expect(
      assistant.sendAssistantMessage.run(
        {
          params: { projectId: w.projectId },
          body: { roomId, body: "Please skip linting" },
        },
        { user: viewerToken },
      ),
    ).rejects.toThrow(/machine:update/i);

    // Owner uploads an attachment (with `chat` capability OFF!) and sends a mid-run steer.
    const ownerSession = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId } },
      { user: w.owner },
    );
    expect(ownerSession.hostJob?.canSteer).toBe(true);

    const uploaded = (
      await messages.uploadChatAttachment.fetch(
        {
          params: { projectId: w.projectId },
          body: {
            file: new File(["hello-steer-attachment"], "notes.txt", {
              type: "text/plain",
            }),
          },
        },
        { user: w.owner },
      )
    ).data;

    const steered = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: {
          roomId,
          body: "Check the attached notes before proceeding.",
          attachments: [uploaded.id],
        },
      },
      { user: w.owner },
    );
    expect(steered.roomId).toBe(roomId);
    expect(steered.message.authorId).toBe(w.owner.id);
    expect(steered.message.attachments).toHaveLength(1);
    expect(steered.message.attachments[0]?.id).toBe(uploaded.id);

    // Verify `job-message` command was dispatched with `requestedBy: owner.id` and attachment ref.
    const commands = await w.repos.commands.findMany({
      where: { machineId: { eq: w.machineId }, kind: { eq: "job-message" } },
    });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.requestedBy).toBe(w.owner.id);
    const payload = commands[0]?.payload as {
      jobCommandId?: string;
      message?: string;
    };
    expect(payload.jobCommandId).toBe(dispatched.commandId);
    expect(payload.message).toContain(
      "Check the attached notes before proceeding.",
    );
    expect(payload.message).toContain("chat_attachment_get");
    expect(payload.message).toContain(uploaded.id);

    // Mint an `ak_lorejob_*` key for THIS job: reading the attachment succeeds even with `chat` OFF!
    await jobKeys.mint(
      {
        id: jobId,
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        status: "running",
        startedBy: w.owner.id,
        queuedAt: dispatched.queuedAt,
        input: dispatched.input,
      },
      {},
    );
    const thisKeyRow = await jobKeys["rows"].findOne({
      where: { jobId: { eq: jobId } },
    });
    const jobActor: UserAccountToken = {
      ...w.owner,
      credential: { type: "api-key", id: thisKeyRow!.apiKeyId },
    };
    const downloaded = await messages.getChatAttachment.run(
      { params: { projectId: w.projectId, fileId: uploaded.id } },
      { user: jobActor },
    );
    expect(Buffer.from(downloaded.data, "base64").toString("utf8")).toBe(
      "hello-steer-attachment",
    );

    // A DIFFERENT job's key in the same project is refused (404) from reading this session's file.
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "other-audit",
          title: "Other audit",
          text: "Another audit.",
          source: "none",
        },
      },
      { user: w.owner },
    );
    const otherRun = await prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "other-audit" },
        body: {},
      },
      { user: w.owner },
    );
    const otherJobRow = await w.repos.jobs.getById(otherRun.jobId!);
    await jobKeys.mint(
      {
        id: otherJobRow.id,
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        status: "running",
        startedBy: w.owner.id,
        queuedAt: otherJobRow.queuedAt,
        input: otherJobRow.input,
      },
      {},
    );
    const otherKeyRow = await jobKeys["rows"].findOne({
      where: { jobId: { eq: otherJobRow.id } },
    });
    const otherJobActor: UserAccountToken = {
      ...w.owner,
      credential: { type: "api-key", id: otherKeyRow!.apiKeyId },
    };
    await expect(
      messages.getChatAttachment.run(
        { params: { projectId: w.projectId, fileId: uploaded.id } },
        { user: otherJobActor },
      ),
    ).rejects.toThrow(/not found/i);
  });

  it("resumes succeeded and context-limit-failed Job sessions in the same room, and threads ContextLimitContinuation", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const assistant = w.alepha.inject(ChatAssistantController);
    const jobsCtrl = w.alepha.inject(HostJobController);
    const jobsService = w.alepha.inject(HostJobService);
    const jobSessions = w.alepha.inject(JobSessionService);
    const quests = w.alepha.inject(QuestController);
    const continuation = w.alepha.inject(ContextLimitContinuation);

    // Preamble notes steering/reply without telling the run to stall.
    expect(AgentRunPreamble.ONE_SHOT).toMatch(/steer/i);
    expect(AgentRunPreamble.ONE_SHOT).toMatch(/autonomous/i);

    const quest = await quests.createQuest.run(
      {
        body: {
          projectId: w.projectId,
          title: "Verify reply-to-resume",
          area: "core",
          priority: "medium",
        },
      },
      { user: w.owner },
    );

    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "finish-quest",
          title: "Finish quest",
          text: "Work on {{quest.reference}}.",
          source: "none",
          args: [{ name: "quest", type: "quest" }],
        },
      },
      { user: w.owner },
    );

    // 1. Run job #1 and complete it with `succeeded`.
    const run1 = await prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "finish-quest" },
        body: { args: { quest: String(quest.shortId) } },
      },
      { user: w.owner },
    );
    const job1Id = run1.jobId!;
    const roomId = run1.roomId!;
    const machine = await w.repos.machines.getById(w.machineId);
    await jobsService.pump(w.hostId);
    const job1Dispatched = await w.repos.jobs.getById(job1Id);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job1Dispatched.commandId!,
      status: "running",
    });
    await jobsService.appendLog(machine, {
      type: "log",
      id: job1Dispatched.commandId!,
      stream: "stdout",
      data: `${JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: job1Dispatched.input.session?.id ?? "sess-1",
      })}\n`,
      offset: 0,
    });
    await endTestJob(w.alepha, w.machineId, job1Dispatched.commandId!, {
      status: "done",
      exitCode: 0,
      result: "Done with pass 1.",
    });
    await jobSessions.settled();

    // 2. Reply to the SUCCEEDED Job session -> creates job #2 in the SAME room, reusing machine/workspace/session!
    const reply1 = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { roomId, body: "One more tweak: add a comment on the helper." },
      },
      { user: w.owner },
    );
    expect(reply1.roomId).toBe(roomId);
    expect(reply1.answer?.agent).toBe("runner");
    const job2Id = reply1.answer!.agentRun!.jobId!;
    expect(job2Id).not.toBe(job1Id);

    const job2Row = await w.repos.jobs.getById(job2Id);
    expect(job2Row.machineId).toBe(w.machineId);
    expect(job2Row.input.session?.id).toBe(job1Dispatched.input.session?.id);
    expect(job2Row.input.session?.resume).toBe(true);
    expect(job2Row.input.prompt).toContain(
      "One more tweak: add a comment on the helper.",
    );

    // Both job1Id and job2Id resolve to the SAME `sessionRoomId`!
    const job1View = await jobsCtrl.getJob.run(
      { params: { jobId: job1Id } },
      { user: w.owner },
    );
    const job2View = await jobsCtrl.getJob.run(
      { params: { jobId: job2Id } },
      { user: w.owner },
    );
    expect(job1View.sessionRoomId).toBe(roomId);
    expect(job2View.sessionRoomId).toBe(roomId);

    // 3. Fail job #2 with a context-limit error -> manual reply starts a FRESH session (no `session.resume`)!
    await jobsService.pump(w.hostId);
    const job2Dispatched = await w.repos.jobs.getById(job2Id);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job2Dispatched.commandId!,
      status: "running",
    });
    await jobsService.appendLog(machine, {
      type: "log",
      id: job2Dispatched.commandId!,
      stream: "stdout",
      data: `${JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: job2Dispatched.input.session?.id ?? "sess-2",
      })}\n`,
      offset: 0,
    });
    await endTestJob(w.alepha, w.machineId, job2Dispatched.commandId!, {
      status: "failed",
      exitCode: 1,
      reason: "context_limit: prompt is too long",
    });
    await jobSessions.settled();

    const reply2 = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { roomId, body: "Pick up from where the context cut off." },
      },
      { user: w.owner },
    );
    const job3Id = reply2.answer!.agentRun!.jobId!;
    const job3Row = await w.repos.jobs.getById(job3Id);
    expect(job3Row.input.session?.resume).toBeUndefined();
    expect(job3Row.input.session?.id).not.toBe(
      job2Dispatched.input.session?.id,
    );

    // 4. Fail job #3 with a context-limit error -> `ContextLimitContinuation.continueJob` threads into the SAME room!
    await jobsService.pump(w.hostId);
    const job3Dispatched = await w.repos.jobs.getById(job3Id);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job3Dispatched.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, w.machineId, job3Dispatched.commandId!, {
      status: "failed",
      exitCode: 1,
      reason: "context_limit: maximum context length exceeded",
    });
    await jobSessions.settled();

    const autoOut = await continuation.continueJob(job3Id);
    expect(autoOut.jobId).toBeDefined();
    const autoJobId = autoOut.jobId!;
    const roomAfterAuto = await w.repos.chatRooms.getById(roomId);
    expect(roomAfterAuto.hostJobId).toBe(autoJobId);
  });

  it("resumes an ended review-epic session from a reply in at most 45 statements", async ({
    expect,
  }) => {
    const jobsService = w.alepha.inject(HostJobService);
    const project = await w.repos.projects.getById(w.projectId);
    const epic = await createTestEpic(w.alepha, project, { status: "draft" });
    const run = await w.alepha.inject(PromptController).runPrompt.run(
      {
        params: { projectId: w.projectId, name: "review-epic" },
        body: { args: { epic: String(epic.number) } },
      },
      { user: w.owner },
    );
    const machine = await w.repos.machines.getById(w.machineId);
    await jobsService.pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(run.jobId!);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: dispatched.commandId!,
      status: "running",
    });
    await jobsService.appendLog(machine, {
      type: "log",
      id: dispatched.commandId!,
      stream: "stdout",
      data: `${JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: dispatched.input.session?.id,
      })}\n`,
      offset: 0,
    });
    await endTestJob(w.alepha, w.machineId, dispatched.commandId!, {
      status: "done",
      exitCode: 0,
      result: "Review filed.",
    });
    await w.alepha.inject(JobSessionService).settled();

    // Cold, as the request after a write or a deploy is.
    for (const table of [
      "projects",
      "organization_ranks",
      "project_capabilities",
    ]) {
      await w.alepha.inject(DbCacheProvider).invalidateTable(table);
    }
    const runtimeRules = w.alepha.inject(RuntimeRulesProvider);
    const violations = w.alepha.inject(RuntimeViolationRecorder);
    runtimeRules.options.coldStart = false;
    w.alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.too-many-queries": { ...current["db.too-many-queries"], limit: 45 },
    }));
    violations.clear();

    // Over HTTP: the memo that gates share exists only in a request.
    const { data: reply } = await w.alepha
      .inject(ChatAssistantController)
      .sendAssistantMessage.fetch(
        {
          params: { projectId: w.projectId },
          body: { roomId: run.roomId!, body: "I answered the review." },
        },
        { user: w.owner },
      );

    // 52 before #Q6627. An API key's sign-in adds 4.
    violations.expectNone();
    expect(reply.answer?.agent).toBe("reviewer");
    expect(reply.answer?.agentRun?.status).toBe("running");
    const resumed = await w.repos.jobs.getById(reply.answer!.agentRun!.jobId!);
    expect(resumed.input.session?.id).toBe(dispatched.input.session?.id);
    expect(resumed.input.session?.resume).toBe(true);
    const after = await WorkTestEntities.of(w.alepha).epics.getById(epic.id);
    expect(after.agentReviewJobId).toBe(resumed.id);
  });

  it("resolves resumed-session roomIdsForJobs via indexed hostJobId without scanning agentRun, and serves event-filters/prompt without calling roomIdsForJobs (#Q5722)", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const assistant = w.alepha.inject(ChatAssistantController);
    const jobsService = w.alepha.inject(HostJobService);
    const jobSessions = w.alepha.inject(JobSessionService);
    const jobSessionsPort = w.alepha.inject(JobSessions);
    const eventCtrl = w.alepha.inject(ProjectEventController);

    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "nightly-check",
          title: "Nightly check",
          text: "Run nightly check.",
          source: "read",
        },
      },
      { user: w.owner },
    );

    const run1 = await prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "nightly-check" },
        body: { args: {}, host: w.hostId },
      },
      { user: w.owner },
    );
    expect(run1.jobId).toBeTruthy();
    const job1Id = run1.jobId!;
    const roomId = await jobSessions.roomIdForJob(job1Id);
    expect(roomId).toBeTruthy();

    // End job #1 and resume in the same session room so chat_rooms.hostJobId advances to job #2.
    await jobsService.pump(w.hostId);
    const job1Dispatched = await w.repos.jobs.getById(job1Id);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job1Dispatched.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, w.machineId, job1Dispatched.commandId!, {
      status: "done",
      exitCode: 0,
      result: "First pass done.",
    });
    await jobSessions.settled();

    const resumed = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { roomId: roomId!, body: "Follow up on pass 1." },
      },
      { user: w.owner },
    );
    const job2Id = resumed.answer!.agentRun!.jobId!;
    expect(job2Id).not.toBe(job1Id);

    const roomAfter = await w.repos.chatRooms.getById(roomId!);
    expect(roomAfter.hostJobId).toBe(job2Id);

    // Both job answer messages carry indexed hostJobId.
    const jobMsgs = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: roomId! }, agent: { eq: "runner" } },
    });
    expect(new Set(jobMsgs.map((m) => m.hostJobId))).toEqual(
      new Set([job1Id, job2Id]),
    );

    // Removing jobId from agentRun on the earlier message still resolves via indexed hostJobId.
    const msg1 = jobMsgs.find((m) => m.hostJobId === job1Id)!;
    await w.repos.chatMessages.updateById(msg1.id, {
      agentRun: { status: "done", mentionerId: w.owner.id },
    });

    // A message with only agentRun.jobId and no hostJobId is NOT scanned.
    const unscannedJobId = crypto.randomUUID();
    await w.repos.chatMessages.create({
      roomId: roomId!,
      agent: "runner",
      body: "legacy",
      references: [],
      agentRun: {
        status: "done",
        mentionerId: w.owner.id,
        jobId: unscannedJobId,
      },
    });

    const missingJobId = crypto.randomUUID();
    const resolved = await jobSessions.roomIdsForJobs([
      job1Id,
      job2Id,
      unscannedJobId,
      missingJobId,
    ]);
    expect(resolved.get(job1Id)).toBe(roomId);
    expect(resolved.get(job2Id)).toBe(roomId);
    expect(resolved.has(unscannedJobId)).toBe(false);
    expect(resolved.has(missingJobId)).toBe(false);

    // GET /api/projects/:projectId/event-filters/prompt skips roomIdsForJobs entirely.
    let roomIdsForJobsCalls = 0;
    const origRoomIdsForJobs =
      jobSessionsPort.roomIdsForJobs.bind(jobSessionsPort);
    jobSessionsPort.roomIdsForJobs = async (ids) => {
      roomIdsForJobsCalls += 1;
      return origRoomIdsForJobs(ids);
    };
    try {
      const filterOptions = await eventCtrl.getProjectEventFilterOptions.run(
        { params: { projectId: w.projectId, resource: "prompt" } },
        { user: w.owner },
      );
      expect(roomIdsForJobsCalls).toBe(0);
      expect(filterOptions.items).toContainEqual({
        value: "nightly-check",
        label: "Nightly check",
      });
      // Built-in prompts are still included alongside custom prompts.
      expect(
        filterOptions.items.some((item) => item.value === "work-quest"),
      ).toBe(true);
    } finally {
      jobSessionsPort.roomIdsForJobs = origRoomIdsForJobs;
    }
  });
});
