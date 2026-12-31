import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { machineCommands } from "../entities/machineCommands.ts";
import { machineInventories } from "../entities/machineInventories.ts";
import { machineProjects } from "../entities/machineProjects.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { agentHostStatusOf } from "../schemas/agentHostStatus.ts";
import { agentSpecOf } from "../schemas/agentRegistry.ts";
import type {
  HostJobTool,
  HostJobToolModel,
  HostJobToolQuota,
} from "../schemas/hostInventoryJobsSchema.ts";
import type { MachineNewRuns } from "../schemas/machineNewRunsSchema.ts";
import { HostJobs } from "./HostJobs.ts";
import { HostJobService, type MachineRunners } from "./HostJobService.ts";

/**
 * Agent machines (#Q3985, on machines since #Q4968): the machines that run
 * agent CLI jobs, which are those whose inventory reports a runners part
 * (`bay set runners:enabled true`). Its operator installs an agent CLI by
 * hand; a job signs it in with the project's agent account, sent in its
 * spec. The status is derived from the agent CLIs the inventory reports
 * (`agentHostStatusOf`).
 *
 * A project runs its agent jobs on any of its machines that run jobs, its
 * own or lent ones (#Q4223), its default one when a run names none.
 */
export class AgentHostService {
  /**
   * The agent CLIs a machine reports as answering (#Q4220): found, and its
   * version command did not fail.
   */
  public static agentsOf(tools: HostJobTool[] | undefined | null): string[] {
    return (tools ?? [])
      .filter((tool) => tool.kind === "agent" && tool.found && !tool.error)
      .map((tool) => tool.name);
  }

  protected readonly machines = $repository(machines);
  protected readonly loans = $repository(machineProjects);
  protected readonly inventories = $repository(machineInventories);
  protected readonly commands = $repository(machineCommands);
  protected readonly port = $inject(HostJobs);

  constructor() {
    // The agent kind finds its machine through the port.
    this.port.registerAgentHosts({
      list: async (projectId, options) => {
        const rows = await this.listWithLoans(projectId);
        const openStopping =
          rows.length && options?.includeStopping !== false
            ? await this.commands.findMany({
                where: {
                  machineId: { inArray: rows.map((r) => r.machine.id) },
                  kind: { inArray: [...HostJobService.STOPPING_KINDS] },
                  status: { inArray: ["pending", "sent", "running"] },
                },
              })
            : [];
        const stoppingIds = new Set(openStopping.map((c) => c.machineId));
        return rows.map(({ machine, runners, addedAt, newRuns }) => {
          const tools = runners.tools;
          const { status } = agentHostStatusOf({
            agentHost: true,
            jobsTools: tools,
          });
          const hostAgents = tools
            ? tools
                .filter(
                  (tool) =>
                    tool.kind === "agent" &&
                    tool.found &&
                    !tool.error &&
                    tool.signedIn === true &&
                    agentSpecOf(tool.name) !== undefined,
                )
                .map((tool) => tool.name)
            : undefined;
          const signedOutAgents = tools
            ? tools
                .filter(
                  (tool) =>
                    tool.kind === "agent" &&
                    tool.found &&
                    !tool.error &&
                    tool.signedIn === false &&
                    agentSpecOf(tool.name) !== undefined,
                )
                .map((tool) => tool.name)
            : undefined;
          const hostAgentQuotas: Record<string, HostJobToolQuota[]> = {};
          const hostAgentModels: Record<string, HostJobToolModel[]> = {};
          for (const tool of tools ?? []) {
            if (tool.kind !== "agent" || !tool.found || tool.error) continue;
            if (tool.quota?.length) hostAgentQuotas[tool.name] = tool.quota;
            if (tool.models?.length) hostAgentModels[tool.name] = tool.models;
          }
          const messageAgents = tools
            ? tools
                .filter(
                  (tool) =>
                    tool.kind === "agent" &&
                    tool.found &&
                    !tool.error &&
                    tool.messages === true,
                )
                .map((tool) => tool.name)
            : undefined;
          return {
            id: machine.id,
            slug: machine.slug,
            addedAt,
            ...(machine.projectId === projectId ? {} : { lent: true }),
            ...(status ? { status } : {}),
            ...(machine.offlineSince || !machine.connectedAt
              ? { offline: true }
              : {}),
            ...(machine.version ? { bayVersion: machine.version } : {}),
            ...(machine.pendingUpgradeVersion
              ? { pendingUpgradeVersion: machine.pendingUpgradeVersion }
              : {}),
            ...(stoppingIds.has(machine.id) ? { stopping: true } : {}),
            ...(tools ? { agents: AgentHostService.agentsOf(tools) } : {}),
            ...(messageAgents ? { messageAgents } : {}),
            ...(hostAgents ? { hostAgents } : {}),
            ...(signedOutAgents ? { signedOutAgents } : {}),
            ...(Object.keys(hostAgentQuotas).length ? { hostAgentQuotas } : {}),
            ...(Object.keys(hostAgentModels).length ? { hostAgentModels } : {}),
            agentAccounts: true,
            newRuns,
            maxChatJobs: Math.max(1, runners.lanes?.chat ?? 1),
          };
        });
      },
    });
  }

  /**
   * The machines a project may run agent jobs on: its own and those lent to
   * it, whose inventory reports runners without error, by slug.
   */
  public async list(projectId: number): Promise<Machine[]> {
    return (await this.listWithLoans(projectId)).map(({ machine }) => machine);
  }

  /**
   * The same, each with its runners part, when it came to the project
   * (created there, or lent) and its New runs value there (#E274).
   */
  public async listWithLoans(projectId: number): Promise<
    Array<{
      machine: Machine;
      runners: MachineRunners;
      addedAt: string;
      newRuns: MachineNewRuns;
    }>
  > {
    const loans = await this.loans.findMany({
      where: { projectId: { eq: projectId } },
    });
    // Only the project's own machines and the ones lent to it, never the
    // whole table (#Q5337): this runs on every bots request and MCP
    // call.
    const lent = [...new Set(loans.map((loan) => loan.machineId))];
    const candidates = await this.machines.findMany({
      where: lent.length
        ? {
            or: [{ projectId: { eq: projectId } }, { id: { inArray: lent } }],
          }
        : { projectId: { eq: projectId } },
    });
    if (candidates.length === 0) return [];
    const inventories = await this.inventories.findMany({
      where: { machineId: { inArray: candidates.map((m) => m.id) } },
    });
    const out: Array<{
      machine: Machine;
      runners: MachineRunners;
      addedAt: string;
      newRuns: MachineNewRuns;
    }> = [];
    for (const machine of candidates) {
      const runners = inventories.find((row) => row.machineId === machine.id)
        ?.data?.runners as MachineRunners | undefined;
      if (!runners || typeof runners !== "object" || runners.error) continue;
      const loan = loans.find((it) => it.machineId === machine.id);
      out.push({
        machine,
        runners,
        addedAt:
          machine.projectId === projectId
            ? String(machine.createdAt)
            : String(loan!.createdAt),
        // A home machine with no row of its own (before #Q6749's
        // migration) takes the column's default.
        newRuns: loan?.newRuns ?? "auto",
      });
    }
    return out.sort((a, b) => a.machine.slug.localeCompare(b.machine.slug));
  }
}
