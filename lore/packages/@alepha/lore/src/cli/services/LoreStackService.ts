import type {
  ProjectController,
  ProjectMachineController,
} from "@lore/core/api";
import type { StackController, StackDeployController } from "@lore/ship/api";
import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $client } from "alepha/server/links";

import { LoreClientService } from "./LoreClientService.ts";

/**
 * What the `lore stack` commands share (#Q2700): naming a stack (the project
 * slug unless `--name` says otherwise), an environment (created on its first
 * deploy), a host by slug, and following a stack deploy to its end.
 */
export class LoreStackService {
  protected readonly client = $inject(LoreClientService);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected readonly projects = $client<ProjectController>(this.client.scope());
  protected readonly stacks = $client<StackController>(this.client.scope());
  protected readonly deploys = $client<StackDeployController>(
    this.client.scope(),
  );
  protected readonly machines = $client<ProjectMachineController>(
    this.client.scope(),
  );

  /**
   * How often a follow asks, and how long it waits. A client giving up, never
   * a deploy cancelled: the deploy goes on, and the message says where.
   */
  public static readonly POLL_INTERVAL_MS = 2_000;
  public static readonly FOLLOW_TIMEOUT_MS = 30 * 60 * 1_000;

  /**
   * The stack's name: `--name`, else the project slug.
   */
  public async stackName(
    project: string,
    projectId: number,
    flag?: string,
  ): Promise<string> {
    if (flag) {
      return flag.trim().toLowerCase();
    }
    if (!/^\d+$/.test(project)) {
      return project;
    }
    const found = await this.projects.getProjectById({
      params: { id: projectId },
    });
    return found.slug ?? project;
  }

  public async findStack(projectId: number, name: string) {
    const { items } = await this.stacks.listStacks({ params: { projectId } });
    return items.find((stack) => stack.name === name);
  }

  public async getStack(projectId: number, name: string) {
    const stack = await this.findStack(projectId, name);
    if (!stack) {
      throw new AlephaError(
        `This project has no stack named ${name}. Create it with \`lore stack create --file compose.yml --machine <machine>\`.`,
      );
    }
    return stack;
  }

  public environmentOf(
    stack: Awaited<ReturnType<LoreStackService["getStack"]>>,
    env: string,
  ) {
    const environment = stack.environments.find((e) => e.env === env);
    if (!environment) {
      throw new AlephaError(
        `Stack ${stack.name} has no environment ${env}. Deploy it once to create it: \`lore stack deploy --env ${env}\`.`,
      );
    }
    return environment;
  }

  /**
   * The id of the machine `slug` names among those lent to the project.
   */
  public async machineId(projectId: number, slug: string): Promise<string> {
    const { items } = await this.machines.listMachines({
      params: { projectId },
    });
    const found = items.find((it) => it.slug === slug);
    if (!found) {
      throw new AlephaError(
        items.length
          ? `No machine '${slug}' is lent to this project. It has: ${items.map((it) => it.slug).join(", ")}.`
          : "No machine is lent to this project. Enrol one with lore machine create.",
      );
    }
    return found.id;
  }

  /**
   * Waits for a logs request's answer: the machine uploads it within seconds
   * when it is connected. Gives up after two minutes with what it knows.
   */
  public async awaitLogs(
    target: { projectId: number; stackId: string; environmentId: string },
    request: string,
  ) {
    const startedAt = this.dateTime.nowMillis();
    for (;;) {
      const answer = await this.deploys.readStackLogs({
        params: { ...target, request },
      });
      if (
        answer.status === "done" ||
        answer.status === "failed" ||
        answer.status === "expired"
      ) {
        return answer;
      }
      if (this.dateTime.nowMillis() - startedAt > 120_000) {
        return {
          ...answer,
          reason:
            "the machine did not answer within two minutes; is it connected?",
        };
      }
      await this.dateTime.wait(LoreStackService.POLL_INTERVAL_MS);
    }
  }

  /**
   * Waits for a queued removal of a stack environment (#Q3153) to be done or
   * failed, or for the client to give up. Giving up cancels nothing: the
   * command runs when the machine connects.
   */
  public async awaitRemoval(
    target: { projectId: number; stackId: string; environmentId: string },
    commandId: string,
  ): Promise<{ status: string; reason?: string }> {
    const startedAt = this.dateTime.nowMillis();
    for (;;) {
      const row = await this.deploys.getStackRemoval({
        params: { ...target, commandId },
      });
      if (row.status === "done" || row.status === "failed") {
        return { status: row.status, reason: row.reason };
      }
      if (this.dateTime.nowMillis() - startedAt > 180_000) {
        return { status: row.status, reason: row.reason };
      }
      await this.dateTime.wait(LoreStackService.POLL_INTERVAL_MS);
    }
  }

  /**
   * Follows one stack deploy to its end, reporting each new step, and answers
   * the final row.
   */
  public async follow(
    target: { projectId: number; stackId: string; environmentId: string },
    deploymentId: string,
    report: (line: string) => void,
  ) {
    const startedAt = this.dateTime.nowMillis();
    let last = "";
    for (;;) {
      const { items } = await this.deploys.listStackDeployments({
        params: target,
      });
      const row = items.find((item) => item.id === deploymentId);
      if (!row) {
        throw new AlephaError(
          `The deploy ${deploymentId} is not in this environment's log.`,
        );
      }
      const now = row.step ? `${row.status} (${row.step})` : row.status;
      if (now !== last) {
        report(now);
        last = now;
      }
      if (row.status === "succeeded" || row.status === "failed") {
        return row;
      }
      if (
        this.dateTime.nowMillis() - startedAt >
        LoreStackService.FOLLOW_TIMEOUT_MS
      ) {
        throw new AlephaError(
          `Stopped following deploy ${deploymentId} after 30 minutes. It is still going on the machine: \`lore stack ps\` and the stack's Deploys tab say where it is.`,
        );
      }
      await this.dateTime.wait(LoreStackService.POLL_INTERVAL_MS);
    }
  }
}
