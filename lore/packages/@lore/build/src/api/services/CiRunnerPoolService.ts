import {
  type AgentHostRef,
  HostJobPlacement,
  HostJobs,
  HostJobStateService,
  type MachineRunners,
} from "@lore/core/api";
import { hostJobs, type MachineNewRuns } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import type { CiPipelineJob } from "../schemas/ciPipelineJobSchema.ts";
import { CiSchedulerService } from "./CiSchedulerService.ts";

/**
 * One of a project's attached machines, as the CI scheduler sees it.
 */
export interface CiRunner {
  id: string;
  slug: string;
  /**
   * Another of the project's machines answers to this slug: its own one
   * before a borrowed one, then the oldest attached.
   */
  shadowed?: boolean;
  /**
   * What it takes of the jobs that name no machine (#E274).
   */
  newRuns: MachineNewRuns;
  addedAt?: string;
  bayVersion?: string;
  /**
   * What keeps it from taking any CI job now, `busy` left out.
   */
  blocked?: "offline" | "outdated" | "draining";
  /**
   * The version it is upgrading to, when `draining` waits for one.
   */
  upgradingTo?: string;
  /**
   * What it says of Docker; a Bay before #Q6725 says nothing.
   */
  docker?: { installed?: boolean; jobs?: boolean };
  /**
   * Its write lane: its width, and the slots taken.
   */
  write: number;
  busy: number;
}

/**
 * What a job may ask of the machine it runs on.
 */
export type CiMachineNeeds = Pick<
  CiPipelineJob,
  "machine" | "docker" | "services"
>;

/**
 * The machines a project's CI jobs may go to, which of them a job accepts,
 * and what a job that waits waits for (#Q5679, #Q6725).
 */
export class CiRunnerPoolService {
  protected readonly hostJobRepo = $repository(hostJobs);
  protected readonly hostJobsPort = $inject(HostJobs);
  protected readonly hostJobState = $inject(HostJobStateService);

  /**
   * How many write slots a runner has left; none when it takes no job now.
   */
  public static free(runner: CiRunner): number {
    return runner.blocked ? 0 : Math.max(0, runner.write - runner.busy);
  }

  /**
   * Whether a job naming this machine means this one.
   */
  protected static named(
    runner: Pick<CiRunner, "slug" | "shadowed">,
    machine: string,
  ): boolean {
    return runner.slug === machine && !runner.shadowed;
  }

  /**
   * Why this machine can never run this job as it is, or `undefined` when it
   * can. The job's `services` need Docker on the machine and nothing more,
   * since Bay starts them itself; a Bay that does not say whether it has
   * Docker is given the job, as it was before it could say.
   */
  public static misfit(
    needs: CiMachineNeeds | undefined,
    runner: Pick<CiRunner, "slug" | "shadowed" | "docker">,
  ): string | undefined {
    if (needs?.machine && !this.named(runner, needs.machine)) {
      return "another machine";
    }
    if (needs?.docker && !runner.docker?.jobs) {
      if (!runner.docker)
        return "its Bay is too old to say if jobs reach Docker";
      return runner.docker.installed
        ? "Docker access is off for its jobs"
        : "no Docker";
    }
    if (
      needs?.services &&
      Object.keys(needs.services).length > 0 &&
      runner.docker?.installed === false
    ) {
      return "no Docker";
    }
    return undefined;
  }

  /**
   * The machine a job goes to (#E274): the one it names, else by the
   * chooser's rules of the shared queue (`HostJobPlacement.readyTier`), the
   * Auto machines before the Spare ones, the least busy first. None when no
   * machine the job accepts has a slot left in `freeWrite`.
   */
  public static pick(
    runners: CiRunner[],
    needs: CiMachineNeeds | undefined,
    freeWrite: Map<string, number>,
  ): string | undefined {
    const ready = runners.filter(
      (it) => (freeWrite.get(it.id) ?? 0) > 0 && !this.misfit(needs, it),
    );
    if (needs?.machine) return ready[0]?.id;
    return HostJobPlacement.readyTier(
      ready.map((it) => {
        const free = freeWrite.get(it.id) ?? 0;
        return {
          machineId: it.id,
          slug: it.slug,
          newRuns: it.newRuns,
          online: true,
          width: it.write,
          running: Math.max(0, it.write - free),
          free,
          addedAt: it.addedAt ?? "",
        };
      }),
    )[0]?.machineId;
  }

  /**
   * A project's attached machines, the oldest attached first.
   */
  public async runnersOf(projectId: number): Promise<CiRunner[]> {
    return (await this.runnersOfMany([projectId])).get(projectId) ?? [];
  }

  /**
   * The same for several projects, in as many queries as for one (#Q6748). A
   * project with no machine is absent.
   */
  public async runnersOfMany(
    projectIds: number[],
  ): Promise<Map<number, CiRunner[]>> {
    const pools = new Map<number, CiRunner[]>();
    // `inArray: []` throws rather than matching nothing.
    if (projectIds.length === 0) return pools;
    const hostsByProject = await this.hostJobsPort.agentHostsOfMany(projectIds);
    const ids = [
      ...new Set([...hostsByProject.values()].flat().map((host) => host.id)),
    ];
    if (ids.length === 0) return pools;
    const [inventories, running] = await Promise.all([
      this.hostJobState.runnersOfMany(ids),
      this.hostJobRepo.findMany({
        where: { machineId: { inArray: ids }, status: { eq: "running" } },
      }),
    ]);
    const busy = new Map<string, number>();
    for (const job of running) {
      if (
        job.machineId &&
        HostJobStateService.laneOf(job) === "write" &&
        !job.parentJobId
      ) {
        busy.set(job.machineId, (busy.get(job.machineId) ?? 0) + 1);
      }
    }
    for (const [projectId, hosts] of hostsByProject) {
      if (hosts.length === 0) continue;
      pools.set(projectId, this.poolOf(hosts, inventories, busy));
    }
    return pools;
  }

  protected poolOf(
    hosts: AgentHostRef[],
    inventories: Map<string, MachineRunners>,
    busy: Map<string, number>,
  ): CiRunner[] {
    const byAge = [...hosts].sort(
      (a, b) =>
        Number(a.lent ?? false) - Number(b.lent ?? false) ||
        Date.parse(a.addedAt ?? "") - Date.parse(b.addedAt ?? ""),
    );
    return [...hosts]
      .sort((a, b) => Date.parse(a.addedAt ?? "") - Date.parse(b.addedAt ?? ""))
      .map((host): CiRunner => {
        const inventory = inventories.get(host.id);
        const blocked = host.offline
          ? "offline"
          : !CiSchedulerService.supportsCi(host.bayVersion)
            ? "outdated"
            : host.pendingUpgradeVersion || host.stopping
              ? "draining"
              : undefined;
        return {
          id: host.id,
          slug: host.slug,
          shadowed: byAge.find((it) => it.slug === host.slug)?.id !== host.id,
          newRuns: host.newRuns ?? "auto",
          addedAt: host.addedAt,
          bayVersion: host.bayVersion,
          blocked,
          upgradingTo: host.pendingUpgradeVersion,
          docker: inventory?.docker,
          write:
            !inventory || inventory.error
              ? 0
              : Math.max(0, inventory.lanes?.write ?? 1),
          busy: busy.get(host.id) ?? 0,
        };
      });
  }

  /**
   * What a standalone job waits for among these machines, or `null` when one
   * of them can take it now. A machine the job does not accept is said so
   * only when it changes the answer. A By name machine counts only for the
   * job that names it (#E274).
   */
  public static waitReason(
    runners: CiRunner[],
    needs?: CiMachineNeeds,
  ): string | null {
    if (runners.length === 0) {
      return "No runner machine attached to this project.";
    }
    const { machine } = needs ?? {};
    const candidates = machine
      ? runners.filter((it) => this.named(it, machine))
      : runners.filter((it) => it.newRuns !== "named");
    if (!machine && candidates.length === 0) return this.namedReason(runners);
    if (candidates.length === 0) {
      return `Waits for machine "${machine}", which is not attached to this project or runs no jobs.`;
    }
    const fitting = candidates.filter((it) => !this.misfit(needs, it));
    if (fitting.some((it) => this.free(it) > 0)) return null;
    if (!machine && fitting.length === candidates.length)
      return this.poolReason(candidates);
    const listed = (fitting.length > 0 ? fitting : candidates)
      .map((it) => `${it.slug} (${this.misfit(needs, it) ?? this.stateOf(it)})`)
      .join(", ");
    if (machine) return `Waits for its machine: ${listed}.`;
    return needs?.docker
      ? `Waits for a machine whose jobs can use Docker: ${listed}.`
      : `Waits for a machine with Docker, for its services: ${listed}.`;
  }

  /**
   * The same for a job that names no machine, when every one is By name.
   */
  protected static namedReason(runners: CiRunner[]): string {
    const available = runners.filter((it) => !it.blocked);
    if (available.length === 0) return this.poolReason(runners);
    const one = available.length === 1;
    return `No runner takes jobs that name no machine: ${available.map((it) => it.slug).join(", ")} ${one ? "takes" : "take"} only the jobs that name ${one ? "it" : "them"}. Set one to Auto or Spare with lore machine runs, or name one in the pipeline's job.`;
  }

  /**
   * What one machine is doing that keeps it from taking a job.
   */
  protected static stateOf(runner: CiRunner): string {
    if (runner.blocked === "offline") return "offline";
    if (runner.blocked === "outdated") {
      return `Bay ${runner.bayVersion ?? "unknown"} is too old for CI`;
    }
    if (runner.blocked === "draining") return this.drainingOf(runner);
    if (runner.write === 0) return "no write-lane slot";
    return `busy, ${Math.min(runner.busy, runner.write)}/${runner.write} write`;
  }

  protected static drainingOf(runner: CiRunner): string {
    return runner.upgradingTo ? `→ ${runner.upgradingTo}` : "upgrading";
  }

  /**
   * The same for a job any of the machines could take.
   */
  protected static poolReason(runners: CiRunner[]): string {
    const online = runners.filter((it) => it.blocked !== "offline");
    if (online.length === 0) {
      return `No online runner (${runners.length} attached runner${runners.length === 1 ? " is" : "s are"} offline).`;
    }
    const capable = online.filter((it) => it.blocked !== "outdated");
    if (capable.length === 0) {
      const outdated = online
        .map((it) => `${it.slug} (${it.bayVersion ?? "unknown"})`)
        .join(", ");
      return `Runner Bay version too old for CI (requires >= ${CiSchedulerService.MIN_BAY_CI_VERSION}): ${outdated}.`;
    }
    const available = capable.filter((it) => !it.blocked);
    if (available.length === 0) {
      const draining = capable
        .map((it) => `${it.slug} (${this.drainingOf(it)})`)
        .join(", ");
      return `CI runner draining for Bay upgrade: ${draining}.`;
    }
    const total = available.reduce((sum, it) => sum + it.write, 0);
    if (total === 0) {
      return "Online CI runners have no write-lane slots available.";
    }
    const busy = available.reduce(
      (sum, it) => sum + Math.min(it.busy, it.write),
      0,
    );
    return `All CI runners busy (${busy}/${total} write).`;
  }
}
