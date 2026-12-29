import {
  ForgePushWebhookService,
  HostJobQueueService,
  HostJobs,
  HostJobService,
  HostJobSpecService,
  HostJobStateService,
  MachineCommandTransport,
  type WorkflowRunChange,
} from "@lore/core/api";
import type { MachineJobCiStep } from "@lore/core/machine";
import {
  hostJobs,
  type Machine,
  machineCommands,
  projects,
} from "@lore/core/schemas";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { LoreShipApi } from "@lore/ship/api";
import { DeployTestEntities } from "@lore/ship/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers, users } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";

class RecordingTransport extends MachineCommandTransport {
  public readonly pushed: Array<{ machineId: string; frame: unknown }> = [];
  override async push(
    machine: Machine,
    frame: Parameters<MachineCommandTransport["push"]>[1],
  ): Promise<boolean> {
    this.pushed.push({ machineId: machine.id, frame });
    return true;
  }
}

class SeamRepos {
  public readonly users = $repository(users);
  public readonly projects = $repository(projects);
  public readonly jobs = $repository(hostJobs);
  public readonly commands = $repository(machineCommands);
}

async function bootSeamWorld() {
  const alepha = Alepha.create({ env: { DATABASE_URL: ":memory:" } })
    .with({ provide: MachineCommandTransport, use: RecordingTransport })
    .with(AlephaOrm)
    .with(AlephaSecurity)
    .with(AlephaServer)
    .with(AlephaApiUsers)
    .with(AlephaEmail)
    .with(DeployTestEntities)
    .with(LoreShipApi)
    .with(SeamRepos);
  await registerTestMachines(alepha);
  await alepha.start();
  const repos = alepha.inject(SeamRepos);
  const owner = await repos.users.create({
    username: "owner",
    email: "owner@example.app",
    roles: ["admin"],
  });
  const project = await repos.projects.create({
    title: "CI Seam",
    slug: "ci-seam",
    createdBy: owner.id,
  });
  return { alepha, project, repos };
}

describe("@lore/core CI seams (#Q5505)", () => {
  it("routes kind: ci to write lane, honors lanes.write === 0, and exempts CI from freeze", async ({
    expect,
  }) => {
    const { alepha, project } = await bootSeamWorld();
    try {
      expect(
        HostJobStateService.laneOf({
          kind: "ci",
          input: { timeoutSeconds: 60 },
        }),
      ).toBe("write");

      const machine = await createTestMachine(alepha, {
        projectId: project.id,
        slug: "runner-zero",
      });
      await setTestRunners(alepha, machine.id, {
        lanes: { write: 0, read: 2, chat: 1 },
      });

      const jobs = alepha.inject(HostJobService);
      // Freeze project jobs: CI must still be allowed to start and stay queued.
      await jobs.freeze(project.id, true);

      const ciJob = await jobs.start({
        projectId: project.id,
        machineId: machine.id,
        kind: "ci",
        input: { timeoutSeconds: 120 },
      });
      // lanes.write === 0 -> stays queued (not dispatched).
      expect(ciJob.status).toBe("queued");

      // Re-freezing must not cancel queued kind: "ci" jobs.
      const frozen = await jobs.freeze(project.id, true);
      expect(frozen.cancelled).toBe(0);
      expect((await jobs.getRow(ciJob.id)).status).toBe("queued");
    } finally {
      await alepha.stop();
    }
  });

  it("dispatches parentJobId child CI bypassing write slot cap, blocks move, and cancels child when parent ends", async ({
    expect,
  }) => {
    const { alepha, project, repos } = await bootSeamWorld();
    try {
      const machine = await createTestMachine(alepha, {
        projectId: project.id,
        slug: "runner-one",
      });
      const machine2 = await createTestMachine(alepha, {
        projectId: project.id,
        slug: "runner-two",
      });
      await setTestRunners(alepha, machine.id, {
        lanes: { write: 1, read: 2, chat: 1 },
        tools: [{ kind: "agent", name: "claude", found: true, signedIn: true }],
      });
      await setTestRunners(alepha, machine2.id, {
        lanes: { write: 1, read: 2, chat: 1 },
      });

      const jobs = alepha.inject(HostJobService);
      const queue = alepha.inject(HostJobQueueService);

      // Start parent write-lane agent job (occupies the single write slot).
      const parent = await jobs.start({
        projectId: project.id,
        machineId: machine.id,
        kind: "agent",
        input: {
          agent: "claude",
          hostLogin: true,
          workspace: "q1",
          source: { mode: "write", branch: "lore/q1" },
          prompt: "work",
          timeoutSeconds: 600,
        },
      });
      expect(parent.status).toBe("running");

      // Standalone CI job queues because write slot is full.
      const standalone = await jobs.start({
        projectId: project.id,
        machineId: machine.id,
        kind: "ci",
        input: { timeoutSeconds: 120 },
      });
      expect(standalone.status).toBe("queued");

      // Child CI job with parentJobId dispatches immediately despite free.write === 0.
      const child = await jobs.start({
        projectId: project.id,
        machineId: machine.id,
        kind: "ci",
        parentJobId: parent.id,
        input: { timeoutSeconds: 120 },
      });
      expect(child.status).toBe("running");
      expect(child.parentJobId).toBe(parent.id);

      // Create another queued child (simulating unstarted child) to verify move() refuses it.
      const queuedChild = await repos.jobs.create({
        projectId: project.id,
        machineId: machine.id,
        kind: "ci",
        status: "queued",
        parentJobId: parent.id,
        input: { timeoutSeconds: 120 },
        queuedAt: new Date().toISOString(),
      });
      await expect(queue.move(queuedChild.id, machine2.id)).rejects.toThrow(
        /child job/i,
      );

      // The machine picked the child up: one it had not would end at once
      // (#Q6536).
      await ackMachineCommand(alepha, machine.id, {
        id: (await jobs.getRow(child.id)).commandId!,
        status: "running",
      });

      // Ending parent cancels its queued child and sends job-cancel to its running child.
      const parentRow = await jobs.getRow(parent.id);
      await ackMachineCommand(alepha, machine.id, {
        id: parentRow.commandId!,
        status: "done",
      });

      expect((await jobs.getRow(queuedChild.id)).status).toBe("cancelled");
      const cancelCmds = await repos.commands.findMany({
        where: { machineId: { eq: machine.id }, kind: { eq: "job-cancel" } },
      });
      const childRow = await jobs.getRow(child.id);
      expect(
        cancelCmds.some((c) => c.payload.jobCommandId === childRow.commandId),
      ).toBe(true);
    } finally {
      await alepha.stop();
    }
  });

  it("uses HostJobs.registerSpecBuilder for kind: ci and forwards ciSteps in host:job:ended", async ({
    expect,
  }) => {
    const { alepha, project } = await bootSeamWorld();
    try {
      const machine = await createTestMachine(alepha, {
        projectId: project.id,
        slug: "runner-spec",
      });
      await setTestRunners(alepha, machine.id, {
        lanes: { write: 1, read: 2, chat: 1 },
      });

      const port = alepha.inject(HostJobs);
      port.registerSpecBuilder("ci", async (job, origin) => ({
        kind: "ci",
        project: "ci-seam",
        origin,
        jobId: job.id,
      }));

      const jobs = alepha.inject(HostJobService);
      const specService = alepha.inject(HostJobSpecService);

      const endedEvents: Array<{
        jobId: string;
        ciSteps?: MachineJobCiStep[];
      }> = [];
      alepha.events.on("host:job:ended", (payload) => {
        endedEvents.push({ jobId: payload.job.id, ciSteps: payload.ciSteps });
      });

      const ciJob = await jobs.start({
        projectId: project.id,
        machineId: machine.id,
        kind: "ci",
        input: { timeoutSeconds: 120 },
      });
      const row = await jobs.getRow(ciJob.id);
      const spec = await specService.spec(row, "https://lore.example.app");
      expect(spec).toEqual({
        kind: "ci",
        project: "ci-seam",
        origin: "https://lore.example.app",
        jobId: ciJob.id,
      });

      // Upload outcome.json with ciSteps and ack command done.
      const ciSteps: MachineJobCiStep[] = [
        {
          index: 0,
          name: "Verify",
          status: "succeeded",
          exitCode: 0,
          durationMs: 1234,
        },
      ];
      await ackMachineCommand(alepha, machine.id, {
        id: row.commandId!,
        status: "done",
        outcome: { status: "done", exitCode: 0, ciSteps },
      });

      expect(endedEvents).toHaveLength(1);
      expect(endedEvents[0]?.ciSteps).toEqual(ciSteps);
    } finally {
      await alepha.stop();
    }
  });

  it("exposes ForgePushWebhookService.notifyWorkflowRun for native CI listeners", async ({
    expect,
  }) => {
    const { alepha } = await bootSeamWorld();
    try {
      const prs = alepha.inject(ForgePushWebhookService);
      const seen: WorkflowRunChange[] = [];
      prs.onWorkflowRun(async (change) => {
        seen.push(change);
      });
      const payload = {
        connection: { id: "conn-1", projectId: 1 } as any,
        id: 42,
        name: "Deploy",
        conclusion: "failure",
        branch: "main",
        url: "/ci-seam/settings/pipelines/runs/r1",
        headSha: "a".repeat(40),
      };
      await prs.notifyWorkflowRun(payload);
      expect(seen).toEqual([payload]);
    } finally {
      await alepha.stop();
    }
  });
});
