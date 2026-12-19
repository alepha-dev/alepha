/**
 * The machine a spec needs to run jobs on (#Q4968), and the link it answers
 * on: what `@lore/core/testing/hosts` was for the Go Bay's hosts.
 *
 * Its own subpath, `@lore/core/testing/machines`, beside `./testing`: it
 * boots the machine services, and browser specs load `./testing`.
 *
 * @module
 */
import type { Alepha } from "alepha";
import { FileService } from "alepha/api/files";
import { RepositoryProvider } from "alepha/orm";

import { machineCommands } from "../api/entities/machineCommands.ts";
import { machineInventories } from "../api/entities/machineInventories.ts";
import { machineProjects } from "../api/entities/machineProjects.ts";
import { type Machine, machines } from "../api/entities/machines.ts";
import type { HostJobTool } from "../api/schemas/hostInventoryJobsSchema.ts";
import { CoreBuckets } from "../api/services/CoreBuckets.ts";
import type { MachineRunners } from "../api/services/HostJobService.ts";
import { MachineCommandService } from "../api/services/MachineCommandService.ts";
import { MachineCommandTransport } from "../api/services/MachineCommandTransport.ts";
import { MachineService } from "../api/services/MachineService.ts";
import type { MachineJobOutcome } from "../machine/schemas/machineFrameSchemas.ts";
import { createTestProject } from "./entities.ts";

/**
 * A link that is always up: every command is sent at once, and nothing
 * answers until the spec acks it ({@link ackMachineCommand}).
 */
export class ConnectedMachineTransport extends MachineCommandTransport {
  override async push(): Promise<boolean> {
    return true;
  }
}

/**
 * The tools a machine that runs agent jobs reports by default: Claude Code,
 * found and signed in.
 */
export const TEST_RUNNER_TOOLS: HostJobTool[] = [
  { kind: "agent", name: "claude", found: true, signedIn: true },
];

/**
 * A machine in a project, created the way `MachineService.create` makes one,
 * marked connected, and with a runners part in its inventory unless
 * `runners: false`: a machine that runs jobs. Without `projectId` a project
 * owned by `createdBy` is created for it.
 */
export const createTestMachine = async (
  alepha: Alepha,
  options: {
    slug?: string;
    projectId?: number;
    createdBy?: string;
    runners?: Partial<MachineRunners> | false;
    lendTo?: number[];
    version?: string;
  } = {},
): Promise<Machine & { projectId: number }> => {
  const projectId =
    options.projectId ??
    (await createTestProject(alepha, { createdBy: options.createdBy })).id;
  const { machine } = await alepha.inject(MachineService).create({
    projectId,
    slug: options.slug ?? "machine-1",
    createdBy: options.createdBy,
  });
  const repos = repositories(alepha);
  const now = new Date().toISOString();
  const connected = await repos.machines.updateById(machine.id, {
    connectedAt: now,
    lastSeenAt: now,
    version: options.version ?? "1.3.0",
  });
  if (options.runners !== false) {
    await setTestRunners(alepha, machine.id, options.runners ?? {});
  }
  for (const lent of options.lendTo ?? []) {
    await repos.loans.create({ machineId: machine.id, projectId: lent });
  }
  return { ...connected, projectId };
};

/**
 * Writes the machine's runners part, as Bay reports it in its inventory:
 * the lanes and the tools its jobs user has.
 */
export const setTestRunners = async (
  alepha: Alepha,
  machineId: string,
  runners: Partial<MachineRunners>,
): Promise<void> => {
  const repos = repositories(alepha);
  const part: MachineRunners = {
    user: "bay-jobs",
    asSelf: false,
    running: [],
    lanes: { write: 1, read: 1, chat: 1 },
    tools: TEST_RUNNER_TOOLS,
    ...runners,
  };
  const at = new Date().toISOString();
  const row = await repos.inventories.findOne({
    where: { machineId: { eq: machineId } },
  });
  if (row) {
    await repos.inventories.updateById(row.id, {
      at,
      data: { ...row.data, runners: part },
    });
  } else {
    await repos.inventories.create({ machineId, at, data: { runners: part } });
  }
};

/**
 * What Bay does at a command's end: the job's `outcome.json` uploaded first
 * (a `job-run` with an outcome), then the ack. A `running` ack is sent alone.
 * Fails a `job-run` acked `failed` with step `busy` back to the queue, as
 * Bay's busy lane does.
 */
export const ackMachineCommand = async (
  alepha: Alepha,
  machineId: string,
  frame: {
    id: string;
    status: "running" | "done" | "failed";
    step?: string;
    reason?: string;
    outcome?: MachineJobOutcome;
  },
): Promise<void> => {
  const commands = alepha.inject(MachineCommandService);
  if (frame.outcome) {
    const repos = repositories(alepha);
    const command = await repos.commands.getById(frame.id);
    const stored = await alepha.inject(FileService).uploadFile(
      new File([JSON.stringify(frame.outcome)], "outcome.json", {
        type: "application/json",
      }),
      { bucket: CoreBuckets.RESULT_BUCKET },
    );
    await commands.storeResult(command, stored.id);
  }
  await commands.ack(machineId, {
    type: "ack",
    id: frame.id,
    status: frame.status,
    ...(frame.step ? { step: frame.step } : {}),
    ...(frame.reason ? { reason: frame.reason } : {}),
  });
};

/**
 * Ends a running job the way Bay does: its outcome uploaded, then the ack
 * that settles its `job-run` command (`done` for a run that exited 0,
 * `failed` otherwise, the step naming a timeout or a cancel).
 */
export const endTestJob = async (
  alepha: Alepha,
  machineId: string,
  commandId: string,
  outcome: MachineJobOutcome,
): Promise<void> => {
  await ackMachineCommand(alepha, machineId, {
    id: commandId,
    status: outcome.status === "done" ? "done" : "failed",
    ...(outcome.status === "done"
      ? {}
      : {
          ...(outcome.step || outcome.status !== "failed"
            ? { step: outcome.step ?? outcome.status }
            : {}),
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        }),
    outcome,
  });
};

/**
 * The machine tables, read through the repositories the app already
 * declares, so the helpers here work after `alepha.start()` too.
 */
const repositories = (alepha: Alepha) => {
  const provider = alepha.inject(RepositoryProvider);
  return {
    machines: provider.getRepository(machines),
    inventories: provider.getRepository(machineInventories),
    loans: provider.getRepository(machineProjects),
    commands: provider.getRepository(machineCommands),
  };
};
