import type { HostCommand } from "@lore/core/schemas";
import { $inject } from "alepha";
import { BadRequestError, NotFoundError } from "alepha/server";

import type { StackEnvironment } from "../entities/stackEnvironments.ts";
import type { Stack } from "../entities/stacks.ts";
import type { StackEnvironmentResource } from "../schemas/stackEnvironmentResourceSchema.ts";
import type { StackModel } from "../schemas/stackModelSchema.ts";
import type { StackServicesResource } from "../schemas/stackServicesResourceSchema.ts";
import { StackComposeParser } from "./StackComposeParser.ts";
import { type StackInventory, StackMachines } from "./StackMachines.ts";
import { StackService } from "./StackService.ts";

/**
 * What the stack console reads and asks beyond deploys (#Q2696): each
 * service with what the machine last reported about it, and the per-service
 * verbs (restart, stop, start), which Bay keys on the member
 * `<stack>.<service>/<env>`.
 */
export class StackConsoleService {
  protected readonly stacks = $inject(StackService);
  protected readonly onMachines = $inject(StackMachines);
  protected readonly parser = $inject(StackComposeParser);

  public static readonly SERVICE_VERBS = ["restart", "stop", "start"] as const;

  /**
   * One environment's services. Before its first deploy they are the newest
   * revision's, with no state: a route can be added before anything runs, and
   * it has to belong to a service somebody can see.
   */
  async servicesOf(
    projectId: number,
    stackId: string,
    environmentId: string,
  ): Promise<StackServicesResource> {
    const stack = await this.stacks.get(projectId, stackId);
    const environment = await this.stacks.getEnvironment(stack, environmentId);
    const latest = (await this.stacks.latestRevisionsOf([stack.id])).get(
      stack.id,
    );
    const newest = latest
      ? await this.stacks.getRevision(stack, latest)
      : undefined;
    const revision =
      environment.revision && environment.revision !== latest
        ? await this.stacks.getRevision(stack, environment.revision)
        : newest;
    const deployed = environment.revision !== undefined;
    const model = revision
      ? (JSON.parse(revision.model) as StackModel)
      : undefined;
    const machineId = this.onMachines.machineIdOf(stack, environment);
    const inventory =
      deployed && machineId
        ? await this.onMachines.inventoryOf(machineId)
        : undefined;
    const { reported, members } = this.reportOf(stack, environment, inventory);
    const variables = revision
      ? this.parser.variablesByService(revision.compose)
      : new Map<string, string[]>();
    return {
      revision: environment.revision,
      deployed,
      reportedAt: inventory?.reportedAt,
      stopped: reported?.stopped,
      services: (model?.services ?? []).map((service) => {
        const member = members.get(service.name);
        return {
          name: service.name,
          kind: service.kind,
          app: service.app,
          image: service.image,
          routes: service.routes,
          digest: deployed ? revision?.digests?.[service.name] : undefined,
          state: member?.state,
          running: member?.running,
          memoryBytes: member?.memoryBytes,
          restarts: member?.restarts,
          startedAt: member?.startedAt,
          domains: member?.domains,
          mounts: service.mounts.flatMap((mount) =>
            mount.kind === "volume" && mount.source
              ? [{ volume: mount.source, target: mount.target }]
              : [],
          ),
          backupKind: service.backup?.kind,
          variables: variables.get(service.name) ?? [],
          replicaCount: member?.replicaCount,
          replicas: member?.replicas,
        };
      }),
      volumes: (model?.volumes ?? []).map((name) => {
        const backedUp = reported
          ? this.coverageOf(name, model!, reported.notBackedUp)
          : undefined;
        return { name, ...(backedUp === undefined ? {} : { backedUp }) };
      }),
      newestVariables: newest ? this.variablesOf(newest) : undefined,
    };
  }

  /**
   * What the list says of each environment, by environment id, from one read
   * per table whatever their number: which services run, and the domains it
   * answers on.
   */
  async summariesOf(
    entries: Array<{
      stack: Stack;
      environment: StackEnvironment;
      routes: Array<{ service: string; domain: string }>;
    }>,
  ): Promise<
    Map<string, Pick<StackEnvironmentResource, "serviceStates" | "addresses">>
  > {
    const [models, inventories] = await Promise.all([
      this.stacks.appliedModelsOf(entries.map((e) => e.environment)),
      this.onMachines.inventoriesOf(
        entries.flatMap(
          (e) => this.onMachines.machineIdOf(e.stack, e.environment) ?? [],
        ),
      ),
    ]);
    return new Map(
      entries.map(({ stack, environment, routes }) => {
        const machineId = this.onMachines.machineIdOf(stack, environment);
        const { reported, members } = this.reportOf(
          stack,
          environment,
          machineId ? inventories.get(machineId) : undefined,
        );
        const model = models.get(environment.id);
        return [
          environment.id,
          {
            serviceStates:
              model && reported
                ? model.services.map((service) => ({
                    name: service.name,
                    running: members.get(service.name)?.running ?? false,
                  }))
                : undefined,
            addresses: this.addressesOf(environment, routes, reported, members),
          },
        ];
      }),
    );
  }

  /** One environment's part of its machine's last report. */
  protected reportOf(
    stack: { name: string },
    environment: { env: string },
    inventory: StackInventory | undefined,
  ) {
    const mine = (row: { stack: string; env: string }) =>
      row.stack === stack.name && row.env === environment.env;
    return {
      reported: inventory?.stacks.find(mine),
      members: new Map(
        (inventory?.apps ?? []).filter(mine).map((app) => [app.service, app]),
      ),
    };
  }

  /**
   * Its own routes first, then what the machine resolved from the file's
   * labels, each domain once. A route the machine does not serve is pending;
   * with no report of a deployed environment, nobody knows.
   */
  protected addressesOf(
    environment: StackEnvironment,
    routes: Array<{ service: string; domain: string }>,
    reported: object | undefined,
    members: Map<string, { service: string; domains?: string[] }>,
  ): NonNullable<StackEnvironmentResource["addresses"]> {
    const served = [...members.values()].flatMap((member) =>
      (member.domains ?? []).map((domain) => ({
        domain,
        service: member.service,
      })),
    );
    const known = reported !== undefined || environment.revision === undefined;
    return [
      ...routes.map(({ service, domain }) => ({
        domain,
        service,
        ...(known && !served.some((s) => s.domain === domain)
          ? { pending: true }
          : {}),
      })),
      ...served.filter((s) => !routes.some((r) => r.domain === s.domain)),
    ];
  }

  /**
   * Whether a backup covers a volume: some service mounting it declares a
   * hook. A Bay that names the volumes it leaves out is believed first. An app
   * service's databases are backed up as an app's, which no hook says, so a
   * volume of theirs alone is left unsaid rather than called uncovered.
   */
  protected coverageOf(
    volume: string,
    model: StackModel,
    notBackedUp: string[] | undefined,
  ): boolean | undefined {
    if (notBackedUp) {
      return !notBackedUp.includes(volume);
    }
    const mounting = model.services.filter((service) =>
      service.mounts.some((m) => m.kind === "volume" && m.source === volume),
    );
    if (mounting.some((service) => service.backup)) {
      return true;
    }
    return mounting.length > 0 && mounting.every((s) => s.kind === "app")
      ? undefined
      : false;
  }

  /** A revision's variables, each with the services that read it. */
  protected variablesOf(revision: { model: string; compose: string }) {
    const model = JSON.parse(revision.model) as StackModel;
    const byService = [...this.parser.variablesByService(revision.compose)];
    return model.variables.map(({ name, required }) => ({
      name,
      required,
      services: byService
        .filter(([, names]) => names.includes(name))
        .map(([service]) => service),
    }));
  }

  /**
   * Restarts, stops or starts one service of a stack environment. `stop` is
   * durable on Bay, as for an app: the way back is `start` or a deploy.
   */
  async serviceAction(input: {
    projectId: number;
    stackId: string;
    environmentId: string;
    service: string;
    verb: (typeof StackConsoleService.SERVICE_VERBS)[number];
    requestedBy?: string;
  }): Promise<HostCommand> {
    const stack = await this.stacks.get(input.projectId, input.stackId);
    const environment = await this.stacks.getEnvironment(
      stack,
      input.environmentId,
    );
    if (!environment.revision) {
      throw new BadRequestError(
        `${stack.name}/${environment.env} has never been deployed`,
      );
    }
    const model = JSON.parse(
      (await this.stacks.getRevision(stack, environment.revision)).model,
    ) as StackModel;
    if (!model.services.some((s) => s.name === input.service)) {
      throw new NotFoundError(
        `${stack.name}/${environment.env} has no service ${input.service}`,
      );
    }
    const payload = {
      app: `${stack.name}.${input.service}`,
      environment: environment.env,
    };
    const machineId = this.onMachines.machineIdOf(stack, environment);
    if (!machineId) {
      throw new BadRequestError(
        `${stack.name}/${environment.env} runs on no machine lent to this project`,
      );
    }
    const machine = await this.onMachines.machineFor(
      stack.projectId,
      machineId,
      `${stack.name}/${environment.env}`,
    );
    return this.onMachines.asHostCommand(
      await this.onMachines.enqueue(
        machine,
        { kind: input.verb, payload },
        input.requestedBy,
      ),
    );
  }
}
