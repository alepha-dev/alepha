import {
  MachineCommandService,
  MachineService,
  ProjectController,
} from "@lore/core/api";
import {
  comments,
  machineCommands,
  machines,
  projects,
} from "@lore/core/schemas";
import { QuestController } from "@lore/plan/api";
import { quests } from "@lore/plan/schemas";
import {
  AppRedeployService,
  CommitQuestSetService,
  DeployController,
  ProjectErrorController,
  ProjectErrorJobs,
  ProjectErrorThreadController,
  StackController,
  StackDeployController,
  StackDeployService,
} from "@lore/ship/api";
import {
  appInstances,
  artifacts,
  commitQuestSets,
  deployments,
  projectErrorEvents,
  projectErrors,
  sigilErrorGroups,
  sigils,
} from "@lore/ship/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

class Probe {
  projects = $repository(projects);
  quests = $repository(quests);
  projectErrors = $repository(projectErrors);
  projectErrorEvents = $repository(projectErrorEvents);
  comments = $repository(comments);
  sigils = $repository(sigils);
  sigilErrorGroups = $repository(sigilErrorGroups);
  appInstances = $repository(appInstances);
  deployments = $repository(deployments);
  artifacts = $repository(artifacts);
  commitQuestSets = $repository(commitQuestSets);
  machines = $repository(machines);
  machineCommands = $repository(machineCommands);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  bootLore(alepha, ["api"]);
  const probe = alepha.inject(Probe);
  const users = alepha.inject(UserService);
  const violations = alepha.inject(RuntimeViolationRecorder);
  const rules = alepha.inject(RuntimeRulesProvider);
  rules.options.coldStart = false;
  alepha.inject(TestEntityRepositories);
  await alepha.start();

  const created = await users.createUser({ username: "owner" });
  const owner: UserAccountToken = { id: created.id, roles: ["user"] };
  const projectController = alepha.inject(ProjectController);
  const project = await projectController.createProject.run(
    {
      body: {
        title: "Acme",
        capabilities: [
          { key: "plan" },
          { key: "ship", options: { track: true, deploy: true, stacks: true } },
        ],
      },
    },
    { user: owner },
  );

  const dt = alepha.inject(DateTimeProvider);
  const errors = alepha.inject(ProjectErrorController);
  const thread = alepha.inject(ProjectErrorThreadController);
  const questController = alepha.inject(QuestController);
  const jobs = alepha.inject(ProjectErrorJobs);
  const commitSets = alepha.inject(CommitQuestSetService);
  const deploys = alepha.inject(DeployController);

  const setNow = async (iso: string) => {
    dt.pause();
    const delta = dt.of(iso).valueOf() - dt.nowMillis();
    if (delta !== 0) {
      await dt.travel(delta, "milliseconds");
    }
  };

  const createSigilAndInstance = async (
    app: string,
    env: string,
    attachInstance = true,
  ) => {
    const token = `sg_${crypto.randomUUID().replaceAll("-", "")}`;
    const sigil = await probe.sigils.create({
      projectId: project.id,
      name: `${app}/${env}`,
      tokenHash: `hash_${token}`,
      tokenPrefix: token.slice(0, 10),
    });
    if (!attachInstance) {
      return { sigil, instance: undefined };
    }
    const instance = await probe.appInstances.create({
      projectId: project.id,
      app,
      env,
      sigilId: sigil.id,
    });
    return { sigil, instance };
  };

  const deployCommit = async (options: {
    instanceId: string;
    app?: string;
    commitSha: string;
    questNumbers: number[];
    finishedAt: string;
    dirty?: boolean;
    complete?: boolean;
  }) => {
    await setNow(options.finishedAt);
    await commitSets.record({
      projectId: project.id,
      commitSha: options.commitSha.toLowerCase(),
      numbers: options.questNumbers,
      walked: [options.commitSha.toLowerCase()],
      complete: options.complete ?? true,
    });
    return probe.deployments.create({
      projectId: project.id,
      instanceId: options.instanceId,
      app: options.app ?? "app",
      tag: "latest",
      sha256: options.commitSha.toLowerCase().padEnd(64, "0"),
      status: "succeeded",
      commitSha: options.commitSha,
      dirty: options.dirty ?? false,
      finishedAt: options.finishedAt,
    });
  };

  const fileSigilError = async (options: {
    fingerprint: string;
    name: string;
    groups: Array<{ sigilId: string; lastSeenAt: string; count?: number }>;
  }) => {
    const latest = options.groups
      .map((g) => g.lastSeenAt)
      .sort()
      .at(-1)!;
    for (const g of options.groups) {
      await probe.sigilErrorGroups.create({
        sigilId: g.sigilId,
        fingerprint: options.fingerprint,
        name: options.name,
        message: `failure ${options.fingerprint}`,
        stackSample: `${options.name}: boom\n    at handler (app.ts:1:1)`,
        sourceUrl: `/api/${options.fingerprint}`,
        origin: "server",
        firstSeenAt: g.lastSeenAt,
        lastSeenAt: g.lastSeenAt,
        count: g.count ?? 1,
      });
    }
    return probe.projectErrors.create({
      projectId: project.id,
      fingerprint: options.fingerprint,
      name: options.name,
      message: `failure ${options.fingerprint}`,
      stack: `${options.name}: boom\n    at handler (app.ts:1:1)`,
      sourceUrl: `/api/${options.fingerprint}`,
      origin: "server",
      firstSeenAt: latest,
      lastSeenAt: latest,
      count: options.groups.reduce((sum, g) => sum + (g.count ?? 1), 0),
      trustedAt: latest,
    });
  };

  const linkAndCompleteQuest = async (
    errorIds: number[],
    complete = true,
  ): Promise<{ questId: number; questShortId: number }> => {
    const first = await errors.forwardProjectErrorToQuest.run(
      { params: { projectId: project.id, errorId: errorIds[0]! }, body: {} },
      { user: owner },
    );
    for (const errorId of errorIds.slice(1)) {
      await errors.forwardProjectErrorToQuest.run(
        {
          params: { projectId: project.id, errorId },
          body: { questShortId: first.questShortId },
        },
        { user: owner },
      );
    }
    if (complete) {
      await probe.quests.updateById(first.questId, {
        completedAt: "2026-12-10T00:00:00.000Z",
      });
    }
    return { questId: first.questId, questShortId: first.questShortId };
  };

  return {
    alepha,
    probe,
    violations,
    rules,
    owner,
    projectId: project.id,
    projectController,
    dt,
    setNow,
    errors,
    thread,
    questController,
    jobs,
    commitSets,
    deploys,
    createSigilAndInstance,
    deployCommit,
    fileSigilError,
    linkAndCompleteQuest,
  };
};

describe("post-deploy error auto-verify and auto-resolve (#Q5388)", () => {
  let w: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    w = await setup();
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  it("auto-resolves multi-error quests (crash and RuntimeViolation) after quiet window across all reporting instances", async ({
    expect,
  }) => {
    const { sigil: sigilWeb, instance: web } = await w.createSigilAndInstance(
      "web",
      "production",
    );
    const { sigil: sigilApi, instance: api } = await w.createSigilAndInstance(
      "api",
      "production",
    );

    const tError = "2026-12-10T08:00:00.000Z";
    const tDeployWeb = "2026-12-10T10:00:00.000Z";
    const tDeployApi = "2026-12-10T14:00:00.000Z";
    const commitSha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

    const crash = await w.fileSigilError({
      fingerprint: "fp-crash-multi",
      name: "TypeError",
      groups: [
        { sigilId: sigilWeb.id, lastSeenAt: tError },
        { sigilId: sigilApi.id, lastSeenAt: tError },
      ],
    });
    const violation = await w.fileSigilError({
      fingerprint: "fp-violation-multi",
      name: "RuntimeViolation: db.slow-query",
      groups: [
        { sigilId: sigilWeb.id, lastSeenAt: tError },
        { sigilId: sigilApi.id, lastSeenAt: tError },
      ],
    });

    const { questId, questShortId } = await w.linkAndCompleteQuest([
      crash.id,
      violation.id,
    ]);

    await w.deployCommit({
      instanceId: web!.id,
      commitSha,
      questNumbers: [questShortId],
      finishedAt: tDeployWeb,
    });
    await w.deployCommit({
      instanceId: api!.id,
      commitSha,
      questNumbers: [questShortId],
      finishedAt: tDeployApi,
    });

    // 23 hours after the LATER deploy (api at 14:00) -> still within 24h quiet window.
    await w.setNow("2026-12-11T13:00:00.000Z");
    await w.jobs.verifyLiveQuestErrors.trigger();

    expect((await w.probe.projectErrors.findById(crash.id))?.status).toBe(
      `quest:${questId}`,
    );
    expect((await w.probe.projectErrors.findById(violation.id))?.status).toBe(
      `quest:${questId}`,
    );

    // 25 hours after the later deploy -> quiet window met on ALL reporting instances.
    await w.setNow("2026-12-11T15:00:00.000Z");
    await w.jobs.verifyLiveQuestErrors.trigger();

    for (const errId of [crash.id, violation.id]) {
      const updated = await w.probe.projectErrors.findById(errId);
      expect(updated?.status).toBe("resolved");
      expect(updated?.resolvedAt).toBe("2026-12-11T15:00:00.000Z");

      const events = await w.probe.projectErrorEvents.findMany({
        where: { projectErrorId: { eq: errId } },
      });
      const deployEvent = events.find((e) => e.kind === "deploy_resolved");
      expect(deployEvent).toBeDefined();
      expect(deployEvent?.questId).toBe(questId);
      expect(deployEvent?.actorId).toBeUndefined();

      const commentRows = await w.probe.comments.findMany({
        where: { subjectType: { eq: "error" }, subjectId: { eq: errId } },
      });
      expect(commentRows).toHaveLength(1);
      expect(commentRows[0]?.authorId).toBeUndefined();
      expect(commentRows[0]?.source).toEqual({ kind: "system" });
      expect(commentRows[0]?.body).toContain(`#Q${questShortId}`);
      expect(commentRows[0]?.body).toContain(commitSha);
    }
  });

  it("honors project errorAutoResolveHours (custom window, 0 disables, null resets to 24h)", async ({
    expect,
  }) => {
    const { sigil, instance } = await w.createSigilAndInstance(
      "web",
      "production",
    );
    const commitSha = "1111222233334444555566667777888899990000";

    const err = await w.fileSigilError({
      fingerprint: "fp-custom-window",
      name: "Error",
      groups: [{ sigilId: sigil.id, lastSeenAt: "2026-12-10T08:00:00.000Z" }],
    });
    const { questId, questShortId } = await w.linkAndCompleteQuest([err.id]);
    await w.deployCommit({
      instanceId: instance!.id,
      commitSha,
      questNumbers: [questShortId],
      finishedAt: "2026-12-10T10:00:00.000Z",
    });

    // Disable auto-resolve (`0`)
    const disabled = await w.projectController.updateProjectById.run(
      {
        params: { id: w.projectId },
        body: { errorAutoResolveHours: 0 },
      },
      { user: w.owner },
    );
    expect(disabled.errorAutoResolveHours).toBe(0);

    await w.setNow("2026-12-12T10:00:00.000Z"); // 48h later
    await w.jobs.verifyLiveQuestErrors.trigger();
    expect((await w.probe.projectErrors.findById(err.id))?.status).toBe(
      `quest:${questId}`,
    );

    // Custom 4-hour window
    const custom = await w.projectController.updateProjectById.run(
      {
        params: { id: w.projectId },
        body: { errorAutoResolveHours: 4 },
      },
      { user: w.owner },
    );
    expect(custom.errorAutoResolveHours).toBe(4);

    await w.setNow("2026-12-10T13:00:00.000Z"); // 3h later -> not yet
    await w.jobs.verifyLiveQuestErrors.trigger();
    expect((await w.probe.projectErrors.findById(err.id))?.status).toBe(
      `quest:${questId}`,
    );

    await w.setNow("2026-12-10T15:00:00.000Z"); // 5h later -> resolves
    await w.jobs.verifyLiveQuestErrors.trigger();
    expect((await w.probe.projectErrors.findById(err.id))?.status).toBe(
      "resolved",
    );

    // Clear override (`null`) resets to undefined (24h default)
    const cleared = await w.projectController.updateProjectById.run(
      {
        params: { id: w.projectId },
        body: { errorAutoResolveHours: null },
      },
      { user: w.owner },
    );
    expect(cleared.errorAutoResolveHours).toBeUndefined();
  });

  it("refuses to auto-resolve when any reporting instance is dirty, never-deployed, orphan, or project is unsettled", async ({
    expect,
  }) => {
    const commitSha = "abcdef0123456789abcdef0123456789abcdef01";
    const tError = "2026-12-10T08:00:00.000Z";
    const tDeploy = "2026-12-10T10:00:00.000Z";

    // 1. Dirty instance
    const { sigil: sDirty, instance: iDirty } = await w.createSigilAndInstance(
      "dirty-app",
      "prod",
    );
    const eDirty = await w.fileSigilError({
      fingerprint: "fp-dirty",
      name: "Error",
      groups: [{ sigilId: sDirty.id, lastSeenAt: tError }],
    });
    const qDirty = await w.linkAndCompleteQuest([eDirty.id]);
    await w.deployCommit({
      instanceId: iDirty!.id,
      commitSha,
      questNumbers: [qDirty.questShortId],
      finishedAt: tDeploy,
      dirty: true,
    });

    // 2. Clean instance + never-deployed reporting instance (settled trap!)
    const { sigil: sClean, instance: iClean } = await w.createSigilAndInstance(
      "clean-app",
      "prod",
    );
    const { sigil: sNever } = await w.createSigilAndInstance(
      "never-deployed-app",
      "prod",
    );
    const eNever = await w.fileSigilError({
      fingerprint: "fp-never-deployed",
      name: "Error",
      groups: [
        { sigilId: sClean.id, lastSeenAt: tError },
        { sigilId: sNever.id, lastSeenAt: tError },
      ],
    });
    const qNever = await w.linkAndCompleteQuest([eNever.id]);

    // 3. Orphan sigil (no app_instance at all)
    const { sigil: sOrphan } = await w.createSigilAndInstance(
      "orphan-app",
      "prod",
      false,
    );
    const eOrphan = await w.fileSigilError({
      fingerprint: "fp-orphan",
      name: "Error",
      groups: [{ sigilId: sOrphan.id, lastSeenAt: tError }],
    });
    const qOrphan = await w.linkAndCompleteQuest([eOrphan.id]);

    // 4. Clean error that WOULD resolve if project were settled
    const eClean = await w.fileSigilError({
      fingerprint: "fp-clean-blocked-by-unsettled",
      name: "Error",
      groups: [{ sigilId: sClean.id, lastSeenAt: tError }],
    });
    const qClean = await w.linkAndCompleteQuest([eClean.id]);

    const cleanSha = "1234567890abcdef1234567890abcdef12345678";
    await w.deployCommit({
      instanceId: iClean!.id,
      commitSha: cleanSha,
      questNumbers: [
        qNever.questShortId,
        qOrphan.questShortId,
        qClean.questShortId,
      ],
      finishedAt: tDeploy,
    });

    // 5. Partial (unsettled) deployment on another copy blocks auto-resolve project-wide
    const { instance: iPartial } = await w.createSigilAndInstance(
      "partial-app",
      "prod",
    );
    const partialSha = "9999888877776666555544443333222211110000";
    await w.deployCommit({
      instanceId: iPartial!.id,
      commitSha: partialSha,
      questNumbers: [],
      finishedAt: tDeploy,
      complete: false,
    });

    await w.setNow("2026-12-13T10:00:00.000Z"); // 72h later
    await w.jobs.verifyLiveQuestErrors.trigger();

    // All four stay linked because project is unsettled (and dirty/never/orphan fail anyway).
    expect((await w.probe.projectErrors.findById(eDirty.id))?.status).toBe(
      `quest:${qDirty.questId}`,
    );
    expect((await w.probe.projectErrors.findById(eNever.id))?.status).toBe(
      `quest:${qNever.questId}`,
    );
    expect((await w.probe.projectErrors.findById(eOrphan.id))?.status).toBe(
      `quest:${qOrphan.questId}`,
    );
    expect((await w.probe.projectErrors.findById(eClean.id))?.status).toBe(
      `quest:${qClean.questId}`,
    );

    // Now settle `partial-app` so `liveness.settled === true`.
    await w.deployCommit({
      instanceId: iPartial!.id,
      commitSha: "5555444433332222111100009999888877776666",
      questNumbers: [],
      finishedAt: "2026-12-10T11:00:00.000Z",
      complete: true,
    });
    await w.setNow("2026-12-13T10:00:00.000Z");

    await w.jobs.verifyLiveQuestErrors.trigger();

    // `eClean` now resolves, while dirty, never-deployed, and orphan STILL refuse!
    expect((await w.probe.projectErrors.findById(eClean.id))?.status).toBe(
      "resolved",
    );
    expect((await w.probe.projectErrors.findById(eDirty.id))?.status).toBe(
      `quest:${qDirty.questId}`,
    );
    expect((await w.probe.projectErrors.findById(eNever.id))?.status).toBe(
      `quest:${qNever.questId}`,
    );
    expect((await w.probe.projectErrors.findById(eOrphan.id))?.status).toBe(
      `quest:${qOrphan.questId}`,
    );
  });

  it("reopens crashes and RuntimeViolations on post-deploy regression and posts deploy_regressed + system comment", async ({
    expect,
  }) => {
    const { sigil, instance } = await w.createSigilAndInstance(
      "web",
      "production",
    );
    const commitSha = "deadbeef0123456789abcdef0123456789abcdef";

    // Even with auto-resolve disabled (`0`), regressions must still reopen!
    await w.projectController.updateProjectById.run(
      {
        params: { id: w.projectId },
        body: { errorAutoResolveHours: 0 },
      },
      { user: w.owner },
    );

    const crash = await w.fileSigilError({
      fingerprint: "fp-regressed-crash",
      name: "ReferenceError",
      groups: [{ sigilId: sigil.id, lastSeenAt: "2026-12-10T10:30:00.000Z" }],
    });
    const violation = await w.fileSigilError({
      fingerprint: "fp-regressed-violation",
      name: "RuntimeViolation: http.repeated-call",
      groups: [{ sigilId: sigil.id, lastSeenAt: "2026-12-10T10:45:00.000Z" }],
    });

    const { questId, questShortId } = await w.linkAndCompleteQuest([
      crash.id,
      violation.id,
    ]);
    await w.deployCommit({
      instanceId: instance!.id,
      commitSha,
      questNumbers: [questShortId],
      finishedAt: "2026-12-10T10:00:00.000Z",
    });

    await w.setNow("2026-12-10T11:00:00.000Z");
    await w.jobs.verifyLiveQuestErrors.trigger();

    for (const errId of [crash.id, violation.id]) {
      const row = await w.probe.projectErrors.findById(errId);
      expect(row?.status).toBe("open");
      expect(row?.resolvedAt).toBeUndefined();

      const events = await w.probe.projectErrorEvents.findMany({
        where: { projectErrorId: { eq: errId } },
      });
      const regressedEvent = events.find((e) => e.kind === "deploy_regressed");
      expect(regressedEvent).toBeDefined();
      expect(regressedEvent?.questId).toBe(questId);
      expect(regressedEvent?.actorId).toBeUndefined();

      const commentRows = await w.probe.comments.findMany({
        where: { subjectType: { eq: "error" }, subjectId: { eq: errId } },
      });
      expect(commentRows).toHaveLength(1);
      expect(commentRows[0]?.authorId).toBeUndefined();
      expect(commentRows[0]?.source).toEqual({ kind: "system" });
      expect(commentRows[0]?.body).toContain(`#Q${questShortId}`);
      expect(commentRows[0]?.body).toContain(commitSha);
    }
  });

  it("leaves incomplete quests and non-sigil (run/uptime) errors untouched", async ({
    expect,
  }) => {
    const { sigil, instance } = await w.createSigilAndInstance(
      "web",
      "production",
    );
    const commitSha = "facefeed0123456789abcdef0123456789abcdef";

    // Incomplete quest
    const errOpenQuest = await w.fileSigilError({
      fingerprint: "fp-open-quest",
      name: "Error",
      groups: [{ sigilId: sigil.id, lastSeenAt: "2026-12-10T08:00:00.000Z" }],
    });
    const qOpen = await w.linkAndCompleteQuest([errOpenQuest.id], false);

    // Non-sigil error (uptime) linked to a completed quest
    const uptimeErr = await w.probe.projectErrors.create({
      projectId: w.projectId,
      fingerprint: `uptime:${w.projectId}:mon-1`,
      name: "UptimeOutage",
      message: "Monitor down",
      stack: "Monitor down",
      sourceUrl: "https://example.app",
      origin: "server",
      firstSeenAt: "2026-12-10T08:00:00.000Z",
      lastSeenAt: "2026-12-10T08:00:00.000Z",
      count: 1,
      trustedAt: "2026-12-10T08:00:00.000Z",
    });
    const qUptime = await w.linkAndCompleteQuest([uptimeErr.id], true);

    await w.deployCommit({
      instanceId: instance!.id,
      commitSha,
      questNumbers: [qOpen.questShortId, qUptime.questShortId],
      finishedAt: "2026-12-10T10:00:00.000Z",
    });

    await w.setNow("2026-12-12T10:00:00.000Z");
    await w.jobs.verifyLiveQuestErrors.trigger();

    expect(
      (await w.probe.projectErrors.findById(errOpenQuest.id))?.status,
    ).toBe(`quest:${qOpen.questId}`);
    expect((await w.probe.projectErrors.findById(uptimeErr.id))?.status).toBe(
      `quest:${qUptime.questId}`,
    );
  });

  it("refuses to auto-resolve when concurrent ingest updates lastSeenAt (CAS safety)", async ({
    expect,
  }) => {
    const { sigil, instance } = await w.createSigilAndInstance(
      "web",
      "production",
    );
    const commitSha = "cafebabe0123456789abcdef0123456789abcdef";

    const err = await w.fileSigilError({
      fingerprint: "fp-cas-race",
      name: "Error",
      groups: [{ sigilId: sigil.id, lastSeenAt: "2026-12-10T08:00:00.000Z" }],
    });
    const { questId, questShortId } = await w.linkAndCompleteQuest([err.id]);
    await w.deployCommit({
      instanceId: instance!.id,
      commitSha,
      questNumbers: [questShortId],
      finishedAt: "2026-12-10T10:00:00.000Z",
    });

    // Simulate a concurrent ingest bumping `project_errors.lastSeenAt` right
    // after the job reads the linked row, before its conditional `updateOne`.
    const originalFindMany = w.probe.sigilErrorGroups.findMany.bind(
      w.probe.sigilErrorGroups,
    );
    let raced = false;
    const jobsRepo = (
      w.jobs as unknown as {
        errorGroups: { findMany: typeof originalFindMany };
      }
    ).errorGroups;
    const realJobFindMany = jobsRepo.findMany.bind(jobsRepo);
    jobsRepo.findMany = async (...args) => {
      const result = await realJobFindMany(...args);
      if (!raced) {
        raced = true;
        await w.probe.projectErrors.updateById(err.id, {
          lastSeenAt: "2026-12-11T14:59:59.000Z",
          count: 2,
        });
      }
      return result;
    };

    await w.setNow("2026-12-11T15:00:00.000Z");
    await w.jobs.verifyLiveQuestErrors.trigger();

    const row = await w.probe.projectErrors.findById(err.id);
    expect(row?.status).toBe(`quest:${questId}`);
    expect(row?.lastSeenAt).toBe("2026-12-11T14:59:59.000Z");

    const events = await w.probe.projectErrorEvents.findMany({
      where: {
        projectErrorId: { eq: err.id },
        kind: { eq: "deploy_resolved" },
      },
    });
    expect(events).toHaveLength(0);
    const commentRows = await w.probe.comments.findMany({
      where: { subjectType: { eq: "error" }, subjectId: { eq: err.id } },
    });
    expect(commentRows).toHaveLength(0);
  });

  it("verifies >10 projects with multi-app path-scoped instances without db.repeated-query (#Q5543)", async ({
    expect,
  }) => {
    const tError = "2026-12-10T08:00:00.000Z";
    const tDeploy = "2026-12-10T10:00:00.000Z";
    const tRegress = "2026-12-10T12:00:00.000Z";

    const expectedResolved: Array<{
      errorId: number;
      questId: number;
      questShortId: number;
      commitSha: string;
    }> = [];
    const expectedRegressed: Array<{
      errorId: number;
      questId: number;
      questShortId: number;
      commitSha: string;
    }> = [];
    const expectedLinked: Array<{ errorId: number; questId: number }> = [];

    // Seed 12 projects, each with 3 path-scoped apps (36 instances total)
    // and quest-linked sigil errors covering auto-resolve, regression,
    // still-quiet, and cross-project fingerprint isolation.
    for (let p = 0; p < 12; p++) {
      const proj = await w.projectController.createProject.run(
        {
          body: {
            title: `Multi Project ${p}`,
            capabilities: [
              { key: "plan" },
              { key: "ship", options: { track: true } },
            ],
          },
        },
        { user: w.owner },
      );

      const appEntries: Array<{
        app: string;
        sigilId: string;
        instanceId: string;
      }> = [];
      for (let a = 0; a < 3; a++) {
        const app = `proj-${p}-app-${a}`;
        const token = `sg_${crypto.randomUUID().replaceAll("-", "")}`;
        const sigil = await w.probe.sigils.create({
          projectId: proj.id,
          name: `${app}/production`,
          tokenHash: `hash_${token}`,
          tokenPrefix: token.slice(0, 10),
        });
        const instance = await w.probe.appInstances.create({
          projectId: proj.id,
          app,
          env: "production",
          sigilId: sigil.id,
        });
        appEntries.push({ app, sigilId: sigil.id, instanceId: instance.id });
      }

      const mode = p < 6 ? "resolve" : p < 9 ? "regress" : "wait";
      // Intentionally share a fingerprint between a resolving project (p=0)
      // and a waiting/regressing project (p=9) to prove cross-project
      // sigil_error_groups isolation.
      const fingerprint =
        p === 0 || p === 9 ? "fp-shared-across-projects" : `fp-proj-${p}`;
      const groupLastSeen = mode === "regress" ? tRegress : tError;

      for (const entry of appEntries) {
        await w.probe.sigilErrorGroups.create({
          sigilId: entry.sigilId,
          fingerprint,
          name: "RuntimeViolation: db.slow-query",
          message: `failure ${p}`,
          stackSample: "Error: boom\n    at handler (app.ts:1:1)",
          sourceUrl: `/api/${p}`,
          origin: "server",
          firstSeenAt: tError,
          lastSeenAt: groupLastSeen,
          count: 1,
        });
      }

      const err = await w.probe.projectErrors.create({
        projectId: proj.id,
        fingerprint,
        name: "RuntimeViolation: db.slow-query",
        message: `failure ${p}`,
        stack: "Error: boom\n    at handler (app.ts:1:1)",
        sourceUrl: `/api/${p}`,
        origin: "server",
        firstSeenAt: tError,
        lastSeenAt: groupLastSeen,
        count: 3,
        trustedAt: groupLastSeen,
      });

      const forwarded = await w.errors.forwardProjectErrorToQuest.run(
        { params: { projectId: proj.id, errorId: err.id }, body: {} },
        { user: w.owner },
      );
      const commitSha = `${p.toString(16).padStart(2, "0")}${"cafe".repeat(9)}ab`;
      await w.probe.quests.updateById(forwarded.questId, {
        completedAt: "2026-12-10T09:00:00.000Z",
        commits: [
          {
            sha: commitSha,
            message: `fix #Q${forwarded.questShortId}`,
            at: "2026-12-10T09:00:00.000Z",
          },
        ],
      });

      const priorSha = `${p.toString(16).padStart(2, "0")}${"beef".repeat(9)}cd`;
      const priorDeployTime = "2026-12-10T07:00:00.000Z";
      const deployTime = mode === "wait" ? "2026-12-11T10:00:00.000Z" : tDeploy;
      await w.setNow(deployTime);
      await w.commitSets.record({
        projectId: proj.id,
        commitSha: priorSha,
        numbers: [],
        walked: [priorSha],
        complete: true,
      });
      await w.commitSets.record({
        projectId: proj.id,
        commitSha,
        numbers: [forwarded.questShortId],
        walked: [commitSha],
        complete: true,
      });
      for (const entry of appEntries) {
        await w.commitSets.record({
          projectId: proj.id,
          commitSha: priorSha,
          scope: { app: entry.app, paths: `apps/${entry.app}` },
          numbers: [],
          walked: [priorSha],
          complete: true,
        });
        await w.probe.deployments.create({
          projectId: proj.id,
          instanceId: entry.instanceId,
          app: entry.app,
          tag: "latest",
          sha256: priorSha.padEnd(64, "0"),
          status: "succeeded",
          commitSha: priorSha,
          dirty: false,
          finishedAt: priorDeployTime,
        });
        await w.commitSets.record({
          projectId: proj.id,
          commitSha,
          scope: { app: entry.app, paths: `apps/${entry.app}` },
          numbers: [forwarded.questShortId],
          walked: [commitSha],
          complete: true,
        });
        await w.probe.deployments.create({
          projectId: proj.id,
          instanceId: entry.instanceId,
          app: entry.app,
          tag: "latest",
          sha256: commitSha.padEnd(64, "0"),
          status: "succeeded",
          commitSha,
          dirty: false,
          finishedAt: deployTime,
        });
      }

      if (mode === "resolve") {
        expectedResolved.push({
          errorId: err.id,
          questId: forwarded.questId,
          questShortId: forwarded.questShortId,
          commitSha,
        });
      } else if (mode === "regress") {
        expectedRegressed.push({
          errorId: err.id,
          questId: forwarded.questId,
          questShortId: forwarded.questShortId,
          commitSha,
        });
      } else {
        expectedLinked.push({
          errorId: err.id,
          questId: forwarded.questId,
        });
      }
    }

    // 25h after tDeploy (resolved projects pass 24h quiet window; wait
    // projects deployed at 2026-12-11T10:00 only have 1h elapsed).
    await w.setNow("2026-12-11T11:00:00.000Z");
    w.violations.clear();
    await w.jobs.verifyLiveQuestErrors.trigger();

    w.violations.expectNone("db.repeated-query");
    w.violations.expectNone("db.unbounded-read");

    for (const item of expectedResolved) {
      const row = await w.probe.projectErrors.findById(item.errorId);
      expect(row?.status).toBe("resolved");
      expect(row?.resolvedAt).toBe("2026-12-11T11:00:00.000Z");
      const events = await w.probe.projectErrorEvents.findMany({
        where: { projectErrorId: { eq: item.errorId } },
      });
      expect(
        events.some(
          (e) => e.kind === "deploy_resolved" && e.questId === item.questId,
        ),
      ).toBe(true);
      const commentRows = await w.probe.comments.findMany({
        where: {
          subjectType: { eq: "error" },
          subjectId: { eq: item.errorId },
        },
      });
      expect(commentRows).toHaveLength(1);
      expect(commentRows[0]?.body).toContain(`#Q${item.questShortId}`);
      expect(commentRows[0]?.body).toContain(item.commitSha);
    }

    for (const item of expectedRegressed) {
      const row = await w.probe.projectErrors.findById(item.errorId);
      expect(row?.status).toBe("open");
      const events = await w.probe.projectErrorEvents.findMany({
        where: { projectErrorId: { eq: item.errorId } },
      });
      expect(
        events.some(
          (e) => e.kind === "deploy_regressed" && e.questId === item.questId,
        ),
      ).toBe(true);
      const commentRows = await w.probe.comments.findMany({
        where: {
          subjectType: { eq: "error" },
          subjectId: { eq: item.errorId },
        },
      });
      expect(commentRows).toHaveLength(1);
      expect(commentRows[0]?.body).toContain(`#Q${item.questShortId}`);
      expect(commentRows[0]?.body).toContain(item.commitSha);
    }

    for (const item of expectedLinked) {
      const row = await w.probe.projectErrors.findById(item.errorId);
      expect(row?.status).toBe(`quest:${item.questId}`);
    }
  });

  describe("a copy deployed outside Lore (#Q6509)", () => {
    const shipped = "c3".repeat(20);

    /**
     * What CI leaves behind before it records: the build with its commit,
     * and the quests of that commit.
     */
    const push = async (commitSha: string, numbers: number[]) => {
      await w.commitSets.record({
        projectId: w.projectId,
        commitSha,
        numbers,
        walked: [commitSha],
        complete: true,
      });
      return await w.probe.artifacts.create({
        projectId: w.projectId,
        app: "web",
        tag: "latest",
        runtime: "bun",
        format: "archive",
        sha256: "d".repeat(64),
        size: 10,
        fileId: crypto.randomUUID(),
        commitSha,
        dirty: false,
      });
    };

    const record = (instanceId: string, commitSha: string) =>
      w.deploys.recordDeployment.run(
        {
          params: { projectId: w.projectId, instanceId },
          body: { commitSha, tag: "latest" },
        },
        { user: w.owner },
      );

    it("reopens an error that recurs after the recorded deploy, and resolves one that stays quiet", async ({
      expect,
    }) => {
      const { sigil, instance } = await w.createSigilAndInstance(
        "web",
        "production",
      );
      const before = "2026-12-10T08:00:00.000Z";
      const file = (fingerprint: string) =>
        w.fileSigilError({
          fingerprint,
          name: "TypeError",
          groups: [{ sigilId: sigil.id, lastSeenAt: before }],
        });
      const recurring = await file("fp-recorded-recurs");
      const quiet = await file("fp-recorded-quiet");
      const { questId, questShortId } = await w.linkAndCompleteQuest([
        recurring.id,
        quiet.id,
      ]);
      const statusOf = async (id: number) =>
        (await w.probe.projectErrors.findById(id))?.status;
      const recur = async (at: string) => {
        await w.probe.sigilErrorGroups.updateMany(
          { fingerprint: { eq: "fp-recorded-recurs" } },
          { lastSeenAt: at },
        );
        await w.probe.projectErrors.updateById(recurring.id, {
          lastSeenAt: at,
        });
      };

      // Nothing recorded: a recurrence is invisible, as it was before.
      await w.setNow("2026-12-10T10:00:00.000Z");
      const artifact = await push(shipped, [questShortId]);
      await recur("2026-12-10T09:30:00.000Z");
      await w.jobs.verifyLiveQuestErrors.trigger();
      expect(await statusOf(recurring.id)).toBe(`quest:${questId}`);

      const run = await record(instance!.id, shipped.toUpperCase());
      expect(run.status).toBe("succeeded");
      expect(await w.probe.deployments.findById(run.id)).toMatchObject({
        artifactId: artifact.id,
        sha256: artifact.sha256,
        commitSha: shipped,
        dirty: false,
        finishedAt: "2026-12-10T10:00:00.000Z",
      });

      await recur("2026-12-10T11:00:00.000Z");
      await w.setNow("2026-12-10T11:30:00.000Z");
      await w.jobs.verifyLiveQuestErrors.trigger();
      expect(await statusOf(recurring.id)).toBe("open");
      expect(await statusOf(quiet.id)).toBe(`quest:${questId}`);

      await w.setNow("2026-12-11T10:30:00.000Z");
      await w.jobs.verifyLiveQuestErrors.trigger();
      expect(await statusOf(quiet.id)).toBe("resolved");
    });

    it("owes no redeploy of a copy Lore cannot deploy, and reports none as blocked", async ({
      expect,
    }) => {
      const { instance } = await w.createSigilAndInstance("web", "production");
      await w.setNow("2026-12-10T10:00:00.000Z");
      await push(shipped, []);
      await record(instance!.id, shipped);
      const redeploys = w.alepha.inject(AppRedeployService);
      await redeploys.schedule(instance!, "protection changed");
      await w.setNow("2026-12-10T10:05:00.000Z");
      await redeploys.runDue();
      const after = await w.probe.appInstances.getById(instance!.id);
      expect(after.redeployDueAt ?? null).toBeNull();
      expect(after.redeployError ?? null).toBeNull();
      expect(await w.probe.deployments.findMany({})).toHaveLength(1);
    });

    it("records nothing for a commit the stored build does not come from, nor without a build", async ({
      expect,
    }) => {
      const { instance } = await w.createSigilAndInstance("web", "production");
      await expect(record(instance!.id, shipped)).rejects.toThrow(
        "has no artifact tagged 'latest'",
      );
      await push(shipped, []);
      await expect(record(instance!.id, "e4".repeat(20))).rejects.toThrow(
        "was built from c3c3c3c3c3c3, not e4e4e4e4e4e4",
      );
      expect(await w.probe.deployments.findMany({})).toEqual([]);
    });
  });

  describe("a copy deployed by its stack (#Q6510)", () => {
    /**
     * The `web` service of the stack `shop`, on an enrolled machine of the
     * project.
     */
    const createShop = async () => {
      const service = w.alepha.inject(MachineService);
      const { machine } = await service.create({
        projectId: w.projectId,
        createdBy: w.owner.id,
        slug: "bay-shop",
      });
      await service.enrol(machine, {
        version: "1.2.0",
        platform: "linux",
        arch: "arm64",
      });
      await w.probe.machines.updateById(machine.id, {
        config: { apps: { enabled: true } },
      });
      const stacks = w.alepha.inject(StackController);
      const stack = await stacks.createStack.run(
        {
          params: { projectId: w.projectId },
          body: { name: "shop", machineId: machine.id },
        },
        { user: w.owner },
      );
      const params = { projectId: w.projectId, stackId: stack.id };
      const environment = await stacks.createStackEnvironment.run(
        { params, body: { env: "production" } },
        { user: w.owner },
      );
      await stacks.uploadStackRevision.run(
        {
          params,
          body: {
            file: new File(
              [
                "name: shop\nservices:\n  web:\n    image: registry.example.test/web:latest\n",
              ],
              "compose.yml",
            ),
          },
        },
        { user: w.owner },
      );
      return {
        machineId: machine.id,
        params: { ...params, environmentId: environment.id },
      };
    };

    it("reopens an error that recurs after the stack's deploy, and resolves one that stays quiet", async ({
      expect,
    }) => {
      await w.setNow("2026-12-10T10:00:00.000Z");
      const { sigil, instance } = await w.createSigilAndInstance(
        "web",
        "production",
      );
      const shop = await createShop();
      const before = "2026-12-10T08:00:00.000Z";
      const file = (fingerprint: string) =>
        w.fileSigilError({
          fingerprint,
          name: "TypeError",
          groups: [{ sigilId: sigil.id, lastSeenAt: before }],
        });
      const recurring = await file("fp-stack-recurs");
      const quiet = await file("fp-stack-quiet");
      const { questId, questShortId } = await w.linkAndCompleteQuest([
        recurring.id,
        quiet.id,
      ]);
      const statusOf = async (id: number) =>
        (await w.probe.projectErrors.findById(id))?.status;

      const commitSha = "d5".repeat(20);
      const digest = "e6".repeat(32);
      await w.commitSets.record({
        projectId: w.projectId,
        commitSha,
        numbers: [questShortId],
        walked: [commitSha],
        complete: true,
      });
      await w.probe.artifacts.create({
        projectId: w.projectId,
        app: "web",
        tag: "latest",
        runtime: "bun",
        format: "image",
        sha256: digest,
        size: 10,
        reference: "registry.example.test/web:latest",
        commitSha,
        dirty: false,
      });

      const { commandId } = await w.alepha
        .inject(StackDeployController)
        .deployStackEnvironment.run(
          { params: shop.params, body: {} },
          { user: w.owner },
        );
      const command = await w.probe.machineCommands.getById(commandId);
      await w.alepha.inject(StackDeployService).recordOutcome(
        { ...command, hostId: command.machineId },
        {
          stack: "shop",
          env: "production",
          revision: 1,
          plan: { created: ["web"], changed: [], removed: [] },
          members: [{ service: "web", kind: "service" }],
          digests: {
            web: `registry.example.test/web:latest@sha256:${digest}`,
          },
        },
      );
      await w.alepha.inject(MachineCommandService).ack(shop.machineId, {
        type: "ack",
        id: commandId,
        status: "done",
      });
      expect(
        await w.probe.deployments.findMany({
          where: { instanceId: { eq: instance!.id } },
        }),
      ).toEqual([
        expect.objectContaining({
          tag: "shop@r1",
          status: "succeeded",
          commitSha,
          dirty: false,
        }),
      ]);

      const at = "2026-12-10T11:00:00.000Z";
      await w.probe.sigilErrorGroups.updateMany(
        { fingerprint: { eq: "fp-stack-recurs" } },
        { lastSeenAt: at },
      );
      await w.probe.projectErrors.updateById(recurring.id, { lastSeenAt: at });
      await w.setNow("2026-12-10T11:30:00.000Z");
      await w.jobs.verifyLiveQuestErrors.trigger();
      expect(await statusOf(recurring.id)).toBe("open");
      expect(await statusOf(quiet.id)).toBe(`quest:${questId}`);

      await w.setNow("2026-12-11T10:30:00.000Z");
      await w.jobs.verifyLiveQuestErrors.trigger();
      expect(await statusOf(quiet.id)).toBe("resolved");
    });
  });
});
