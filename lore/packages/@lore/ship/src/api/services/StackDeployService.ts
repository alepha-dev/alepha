import { machineAppOutcomeSchema } from "@lore/core/machine";
import { acceptedRuntimes, projects } from "@lore/core/schemas";
import type { HostCommand } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { FileService } from "alepha/api/files";
import { BAY_OWNED_SECRET_KEYS } from "alepha/cli/infra-lib";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import { artifacts } from "../entities/artifacts.ts";
import { type Deployment, deployments } from "../entities/deployments.ts";
import {
  type StackDeployment,
  stackDeployments,
} from "../entities/stackDeployments.ts";
import { stackEnvironments } from "../entities/stackEnvironments.ts";
import { stackRevisions } from "../entities/stackRevisions.ts";
import { LORE_MANAGED_SECRET_KEYS } from "../schemas/loreManagedSecretKeys.ts";
import type { StackDeployOutcome } from "../schemas/stackDeployOutcomeSchema.ts";
import type { StackModel } from "../schemas/stackModelSchema.ts";
import { AppPersonaModeService } from "./AppPersonaModeService.ts";
import { AppRedeployService } from "./AppRedeployService.ts";
import { AppSecretService } from "./AppSecretService.ts";
import { AppService } from "./AppService.ts";
import { ArtifactService } from "./ArtifactService.ts";
import { DeployGate } from "./DeployGate.ts";
import type { RegistryCredential } from "./ImageRegistryClient.ts";
import { RegistryCredentialService } from "./RegistryCredentialService.ts";
import { StackMachines } from "./StackMachines.ts";
import { StackService } from "./StackService.ts";
import { StackTargets } from "./StackTargets.ts";
import { StackVariableService } from "./StackVariableService.ts";

/**
 * Deploying a stack environment: one `stack-deploy` command queued to its
 * host, recorded as a `stack_deployments` row, and the machine-facing
 * answers that command needs (the bundle, the variables, the registry
 * credentials) resolved from that row and nothing else.
 *
 * ## Everything is checked before anything is queued
 *
 * The host (the environment's own, else the stack's default) must be lent
 * to the project, run stacks, and accept deploys: the same message as an app
 * deploy when it does not, and Bay refuses on its side too. The revision must
 * run on the host's target and every variable it needs must be set.
 *
 * ## A copy that is one of the stack's services
 *
 * A copy with no machine of its own and no stack environment, named like one of
 * the revision's services in an environment of the same name (`hub` /
 * `production` beside the stack environment `production` that runs the
 * service `hub`), is **paired** with it: the stack deploy is its deploy.
 * Lore records a `deployments` row for the copy on the same command, and
 * hands its Lore-managed rows (`TEST_ACCOUNTS_KEY`, ...) to the machine as stack variables suffixed with the service's name
 * (`TEST_ACCOUNTS_KEY_HUB`), which the compose file passes on. A change to
 * such a copy's environment redeploys the stack environment's revision.
 *
 * Which commit the copy runs is known once the machine says which image it
 * pinned for the service (#Q6510): see {@link recordCommits}.
 *
 * ## A rollback is a deploy of an earlier revision
 *
 * Lore sends the earlier bundle again rather than naming the machine's own
 * revision number: the two numberings differ, and the bundle is what Lore
 * holds. The images resolve again on the machine; the digests the earlier
 * deploy pinned are on its revision row for the record.
 */
export class StackDeployService {
  protected readonly rows = $repository(stackDeployments);
  protected readonly appDeployments = $repository(deployments);
  protected readonly instances = $repository(appInstances);
  protected readonly artifacts = $repository(artifacts);
  protected readonly environments = $repository(stackEnvironments);
  protected readonly revisions = $repository(stackRevisions);
  protected readonly projects = $repository(projects);
  protected readonly stacks = $inject(StackService);
  protected readonly variables = $inject(StackVariableService);
  protected readonly appSecrets = $inject(AppSecretService);
  protected readonly apps = $inject(AppService);
  protected readonly redeploys = $inject(AppRedeployService);
  protected readonly gate = $inject(DeployGate);
  protected readonly registries = $inject(RegistryCredentialService);
  protected readonly targets = $inject(StackTargets);
  protected readonly onMachines = $inject(StackMachines);
  protected readonly files = $inject(FileService);
  protected readonly dateTime = $inject(DateTimeProvider);

  async deploy(input: {
    projectId: number;
    stackId: string;
    environmentId: string;
    revision?: number;
    createdBy?: string;
    /**
     * Why Lore queued it itself (a paired copy's environment changed),
     * written first on the paired copies' deploy logs.
     */
    reason?: string;
  }): Promise<StackDeployment> {
    const stack = await this.stacks.get(input.projectId, input.stackId);
    const environment = await this.stacks.getEnvironment(
      stack,
      input.environmentId,
    );
    const where = `${stack.name}/${environment.env}`;

    const machine = await this.deployMachineOf(stack, environment, where);

    const revisions = await this.stacks.revisionsOf(stack);
    const revision =
      input.revision === undefined
        ? revisions[0]
        : revisions.find((r) => r.number === input.revision);
    if (!revision) {
      throw new NotFoundError(
        input.revision === undefined
          ? `${stack.name} has no revision yet: upload a compose file first`
          : `${stack.name} has no revision ${input.revision}`,
      );
    }
    const model = JSON.parse(revision.model) as StackModel;
    this.targets.assert(model, ["bay"]);
    this.onMachines.assertIngress(model, machine);
    await this.variables.assertComplete(model, environment, stack.name);

    // The copies paired with the stack, each with a deploy row below.
    const paired = await this.pairedCopies(
      stack.projectId,
      environment.env,
      model,
    );

    const routes = await this.stacks.routesOf([environment.id]);
    const project = await this.projects.findById(stack.projectId);
    const stackDeploy = {
      kind: "stack-deploy" as const,
      payload: {
        app: "",
        environment: environment.env,
        project: project?.slug,
        stack: stack.name,
        artifact: {
          id: revision.id,
          sha256: revision.sha256,
          size: revision.size,
        },
        routes: routes.map((r) => ({ service: r.service, domain: r.domain })),
        baseDomain: environment.baseDomain,
      },
    };
    // The deploy rows are written before the frame is pushed (#Q5261): a
    // machine that already holds the bundle asks for the secrets at once,
    // and those are resolved from these rows.
    let row: StackDeployment | undefined;
    await this.onMachines.enqueue(machine, stackDeploy, input.createdBy, {
      beforeSend: async (command) => {
        row = await this.rows.create({
          projectId: stack.projectId,
          environmentId: environment.id,
          revisionId: revision.id,
          revision: revision.number,
          sha256: revision.sha256,
          // The machine's id: the column is a soft reference.
          hostId: machine.id,
          commandId: command.id,
          status: "queued",
          createdBy: input.createdBy,
        });
        const now = new Date(this.dateTime.nowMillis()).toISOString();
        for (const instance of paired) {
          await this.appDeployments.create({
            projectId: instance.projectId,
            instanceId: instance.id,
            app: instance.app,
            tag: `${stack.name}@r${revision.number}`,
            sha256: revision.sha256,
            status: "queued",
            commandId: command.id,
            // What the variables carry for persona sign-in (#Q4596).
            personaMode: AppPersonaModeService.modeOf(instance),
            createdBy: input.createdBy,
            log: [
              ...(input.reason ? [{ at: now, text: input.reason }] : []),
              {
                at: now,
                text: `Queued with ${where} revision ${revision.number} on ${machine.slug}`,
              },
            ],
          });
        }
      },
    });
    return row as StackDeployment;
  }

  /**
   * The copies a stack environment's deploy also deploys (see "A copy that
   * is one of the stack's services" above): in the project, in an
   * environment of the same name, named like one of the model's services,
   * with no machine and no stack environment of their own.
   */
  async pairedCopies(
    projectId: number,
    env: string,
    model: StackModel,
  ): Promise<AppInstance[]> {
    const names = model.services.map((s) => s.name);
    if (names.length === 0) {
      return [];
    }
    const copies = await this.instances.findMany({
      where: {
        projectId: { eq: projectId },
        env: { eq: env },
        app: { inArray: names },
      },
    });
    return copies.filter((c) => !c.machineId && !c.stackEnvironmentId);
  }

  /**
   * The stack environment a copy is paired with, and its applied revision,
   * or undefined: one that has deployed, in the copy's project, named like
   * the copy's environment, whose revision has a service named like the copy.
   */
  async pairOf(
    instance: AppInstance,
  ): Promise<
    { stackId: string; environmentId: string; revision: number } | undefined
  > {
    if (instance.machineId || instance.stackEnvironmentId) {
      return undefined;
    }
    const stacks = await this.stacks.list(instance.projectId);
    if (stacks.length === 0) {
      return undefined;
    }
    const environments = await this.stacks.environmentsOf(
      stacks.map((s) => s.id),
    );
    for (const environment of environments) {
      if (environment.env !== instance.env || !environment.revision) {
        continue;
      }
      const stack = stacks.find((s) => s.id === environment.stackId);
      if (!stack) continue;
      const revision = await this.stacks.getRevision(
        stack,
        environment.revision,
      );
      const model = JSON.parse(revision.model) as StackModel;
      if (model.services.some((s) => s.name === instance.app)) {
        return {
          stackId: stack.id,
          environmentId: environment.id,
          revision: environment.revision,
        };
      }
    }
    return undefined;
  }

  /**
   * Deploy again the revision a paired copy's stack environment runs, to
   * carry a change to the copy's environment (#Q4603). Answers the copy's
   * own deploy row, or undefined when the copy is paired with none.
   */
  async redeployPaired(input: {
    instance: AppInstance;
    reason: string;
    createdBy?: string;
  }): Promise<Deployment | undefined> {
    const pair = await this.pairOf(input.instance);
    if (!pair) {
      return undefined;
    }
    const row = await this.deploy({
      projectId: input.instance.projectId,
      stackId: pair.stackId,
      environmentId: pair.environmentId,
      revision: pair.revision,
      createdBy: input.createdBy,
      reason: input.reason,
    });
    return await this.appDeployments.findOne({
      where: {
        commandId: { eq: row.commandId },
        instanceId: { eq: input.instance.id },
      },
    });
  }

  /**
   * The machine a stack environment deploys to, checked: lent to the
   * project and running apps.
   */
  protected async deployMachineOf(
    stack: { projectId: number; machineId?: string },
    environment: { machineId?: string },
    where: string,
  ) {
    const machineId = this.onMachines.machineIdOf(stack, environment);
    if (!machineId) {
      throw new BadRequestError(
        `${where} has no machine, so there is nowhere to deploy it. Choose one on the stack's Settings.`,
      );
    }
    return await this.onMachines.machineFor(stack.projectId, machineId, where, {
      deploy: true,
    });
  }

  /**
   * Deploys an app instance that is a member of a stack environment: its
   * artifact goes into its own app service alone, blue/green on Bay, against
   * the stack's CURRENT revision. Nothing of the compose file is applied, and
   * no other service is touched (#Q2695).
   *
   * Recorded as an ordinary `deployments` row of the instance, whose status
   * follows the host command rather than a run in this Worker.
   */
  async deployMember(input: {
    instance: AppInstance;
    tag: string;
    createdBy?: string;
  }): Promise<Deployment> {
    const { instance } = input;
    const environment = instance.stackEnvironmentId
      ? await this.environments.findById(instance.stackEnvironmentId)
      : undefined;
    if (!environment) {
      throw new BadRequestError(
        `${instance.app}/${instance.env} is not a member of a stack environment`,
      );
    }
    const stack = await this.stacks.get(
      instance.projectId,
      environment.stackId,
    );
    const where = `${stack.name}/${environment.env}`;
    const machine = await this.deployMachineOf(stack, environment, where);
    if (!environment.revision) {
      throw new BadRequestError(
        `${where} has never been deployed, so ${instance.app} has no service to go into yet: deploy the stack first`,
      );
    }
    const revision = await this.stacks.getRevision(stack, environment.revision);
    const model = JSON.parse(revision.model) as StackModel;
    const service = model.services.find(
      (s) => s.kind === "app" && s.app === instance.app,
    );
    if (!service) {
      throw new BadRequestError(
        `${where} revision ${revision.number} has no app service for ${instance.app} (x-lore.app: ${instance.app})`,
      );
    }
    const archives = await this.artifacts.findMany({
      where: {
        projectId: { eq: instance.projectId },
        app: { eq: instance.app },
        tag: { eq: input.tag },
        format: { eq: ArtifactService.ARCHIVE },
      },
    });
    if (archives.length === 0) {
      throw new NotFoundError(
        `${instance.app} has no archive tagged '${input.tag}'. Push one with \`lore artifacts push\`, or deploy a tag that exists.`,
      );
    }
    const accepted = acceptedRuntimes("bay");
    const artifact =
      accepted
        .map(
          (runtime) =>
            archives.find((it) => it.runtime === runtime) ??
            archives.find((it) =>
              ArtifactService.runtimesOf(it).includes(runtime),
            ),
        )
        .find((it) => it !== undefined) ?? archives[0];
    this.gate.assertRuntime({
      host: this.gate.machineTarget(machine),
      app: instance.app,
      tag: input.tag,
      runtimes: ArtifactService.runtimesOf(artifact),
      available: [
        ...new Set(archives.flatMap((it) => ArtifactService.runtimesOf(it))),
      ],
    });
    await this.refuseManagedDatabase(
      environment.id,
      service.replicas ?? 1,
      artifact.manifest,
      `${stack.name}.${service.name}/${environment.env}`,
    );
    const memberDeploy = {
      kind: "deploy" as const,
      payload: {
        app: instance.app,
        environment: environment.env,
        stack: stack.name,
        service: service.name,
        instanceId: instance.id,
        artifact: {
          id: artifact.id,
          sha256: artifact.sha256,
          size: artifact.size ?? 0,
        },
      },
    };
    // The deploy row is written before the frame is pushed (#Q5261): the
    // machine's pulls for this command are resolved from it.
    let created: Deployment | undefined;
    await this.onMachines.enqueue(machine, memberDeploy, input.createdBy, {
      beforeSend: async (command) => {
        created = await this.appDeployments.create({
          projectId: instance.projectId,
          instanceId: instance.id,
          artifactId: artifact.id,
          app: artifact.app,
          tag: artifact.tag,
          sha256: artifact.sha256,
          ...ArtifactService.commitOf(artifact),
          status: "queued",
          commandId: command.id,
          createdBy: input.createdBy,
          log: [
            {
              at: new Date(this.dateTime.nowMillis()).toISOString(),
              text: `Queued for ${service.name} in ${where} on ${machine.slug}`,
            },
          ],
        });
      },
    });
    return created as Deployment;
  }

  /**
   * Refuses an app service at more than one replica whose database the host
   * would manage: a build that declares a database, in a stack whose
   * variables give it no `DATABASE_URL`, gets a SQLite file the host keeps,
   * and one process at a time writes it. Bay refuses it too; saying so here
   * spares a queued deploy that can only fail, in Bay's own words.
   *
   * A build pushed before Lore read manifests has none: unknown, so allowed,
   * and the host has the last word.
   */
  protected async refuseManagedDatabase(
    environmentId: string,
    replicas: number,
    manifest: string | undefined,
    member: string,
  ): Promise<void> {
    if (replicas <= 1 || !manifest) {
      return;
    }
    let hasDatabase = false;
    try {
      const parsed = JSON.parse(manifest) as {
        resources?: { hasDatabase?: unknown };
      };
      hasDatabase = parsed.resources?.hasDatabase === true;
    } catch {
      return;
    }
    if (!hasDatabase) {
      return;
    }
    // Opened as the deploy opens it: a `sqlite://` URL is still a file one
    // process writes, so it is refused like none, as Bay does.
    const url = (await this.variables.open(environmentId)).DATABASE_URL;
    if (url && !url.startsWith("sqlite:")) {
      return;
    }
    throw new BadRequestError(
      `${member} cannot run ${replicas} replicas: Bay manages its SQLite database, which one process at a time writes. Put Postgres in the stack and give the app its DATABASE_URL (and REDIS_URL for shared cache, locks and sessions), then scale it`,
    );
  }

  /**
   * Asks the host for the tail of one service's logs: a `logs` command for
   * the member `<stack>.<service>`, which is how Bay keys it. Answers the
   * command id to read the answer with. A read, so it does not need the
   * host to accept deploys, only to be lent and connected-capable.
   */
  async requestLogs(input: {
    projectId: number;
    stackId: string;
    environmentId: string;
    service: string;
    lines: number;
    grep?: string;
    sinceSeconds?: number;
    replica?: number;
    createdBy?: string;
  }): Promise<HostCommand> {
    const stack = await this.stacks.get(input.projectId, input.stackId);
    const environment = await this.stacks.getEnvironment(
      stack,
      input.environmentId,
    );
    if (!/^[a-z0-9]([a-z0-9_.-]{0,98}[a-z0-9])?$/.test(input.service)) {
      throw new BadRequestError(`${input.service} is not a service name`);
    }
    const machineId = this.onMachines.machineIdOf(stack, environment);
    if (!machineId) {
      throw new BadRequestError(
        `${stack.name}/${environment.env} runs on no machine this project can read logs from`,
      );
    }
    const machine = await this.onMachines.machineFor(
      stack.projectId,
      machineId,
      `${stack.name}/${environment.env}`,
    );
    const command = await this.onMachines.enqueue(
      machine,
      {
        kind: "logs",
        payload: {
          app: `${stack.name}.${input.service}`,
          environment: environment.env,
          logs: {
            lines: Math.min(Math.max(input.lines, 1), 2000),
            ...(input.grep ? { grep: input.grep } : {}),
            ...(input.sinceSeconds === undefined
              ? {}
              : { sinceSeconds: input.sinceSeconds }),
            ...(input.replica === undefined ? {} : { replica: input.replica }),
          },
        },
      },
      input.createdBy,
    );
    return this.onMachines.asHostCommand(command);
  }

  /**
   * A logs request's answer: its status, and the lines once the machine has
   * uploaded them. Scoped to a command of one of this stack environment's
   * services, so a command id from elsewhere reads as unknown.
   */
  async readLogs(input: {
    projectId: number;
    stackId: string;
    environmentId: string;
    commandId: string;
  }): Promise<{
    status: string;
    reason?: string;
    truncated?: number;
    lines?: Array<{ at?: string; level?: string; text?: string; raw: string }>;
  }> {
    const stack = await this.stacks.get(input.projectId, input.stackId);
    const environment = await this.stacks.getEnvironment(
      stack,
      input.environmentId,
    );
    const onMachine = await this.onMachines.command(input.commandId);
    const command = onMachine
      ? this.onMachines.asHostCommand(onMachine)
      : undefined;
    if (
      !command ||
      command.kind !== "logs" ||
      command.payload.environment !== environment.env ||
      !command.payload.app.startsWith(`${stack.name}.`)
    ) {
      throw new NotFoundError(
        "No such logs request for this stack environment",
      );
    }
    if (command.status !== "done" || !command.resultFileId) {
      return { status: command.status, reason: command.reason };
    }
    try {
      const file = await this.files.streamFile(command.resultFileId);
      // A machine answers with its outcome: one entry per line, by stream.
      const outcome = machineAppOutcomeSchema.parse(
        JSON.parse(await file.text()),
      );
      return {
        status: "done",
        ...(outcome.truncated ? { truncated: outcome.truncated } : {}),
        lines: (outcome.logs ?? []).map((l) => ({
          level: l.stream === "stderr" ? "error" : undefined,
          text: l.text,
          raw: l.text,
        })),
      };
    } catch {
      return { status: "expired", reason: "Logs are kept for 24 hours" };
    }
  }

  /**
   * Follows the machine: every ack (and every sweep) moves the deploy row
   * riding on that command, a stack deploy or a member's app deploy.
   */
  protected readonly onMachineCommandProgressed = $hook({
    on: "machine:command:progressed",
    handler: async ({ command }) => {
      await this.progressed({
        command: this.onMachines.asHostCommand(command),
        ...(await this.outcomeOf(command)),
      });
    },
  });

  /**
   * What a machine's app `deploy` reports beyond its ack (#Q5091): the
   * address it serves, where the app key came from, and a warning, read
   * from the `outcome.json` Bay uploads before its last ack. A host carries
   * them on the ack itself. Best effort: an unreadable outcome moves the row
   * on its status alone.
   */
  protected async outcomeOf(command: {
    kind: string;
    status: string;
    resultFileId?: string;
  }): Promise<{ url?: string; appSecretSource?: string; warning?: string }> {
    if (
      command.kind !== "deploy" ||
      (command.status !== "done" && command.status !== "failed") ||
      !command.resultFileId
    ) {
      return {};
    }
    try {
      const file = await this.files.streamFile(command.resultFileId);
      const outcome = machineAppOutcomeSchema.parse(
        JSON.parse(await file.text()),
      );
      return {
        ...(outcome.url ? { url: outcome.url } : {}),
        ...(outcome.appSecretSource
          ? { appSecretSource: outcome.appSecretSource }
          : {}),
        ...(outcome.warning ? { warning: outcome.warning } : {}),
      };
    } catch {
      return {};
    }
  }

  protected async progressed({
    command,
    url,
    appSecretSource,
    warning,
  }: {
    command: HostCommand;
    url?: string;
    appSecretSource?: string;
    warning?: string;
  }): Promise<void> {
    {
      const stackRow = await this.rows.findOne({
        where: { commandId: { eq: command.id } },
      });
      if (stackRow) {
        await this.sync([stackRow]);
      }
      // A member's app deploy, or the paired copies of a stack deploy.
      const appRows = await this.appDeployments.findMany({
        where: { commandId: { eq: command.id } },
      });
      for (const appRow of appRows) {
        if (appRow.status !== "queued" && appRow.status !== "running") {
          continue;
        }
        const status = this.statusOf(command);
        const now = new Date(this.dateTime.nowMillis()).toISOString();
        const terminal = status === "succeeded" || status === "failed";
        // A stack deploy's address is the stack's, not a paired copy's.
        const address =
          command.kind === "stack-deploy" ? undefined : this.addressOf(url);
        if (status === "succeeded") {
          // Before the row is terminal: no newer block can be there yet.
          const copy = await this.instances.findById(appRow.instanceId);
          if (copy) await this.redeploys.delivered(copy);
        }
        await this.appDeployments.updateById(appRow.id, {
          status,
          ...(status !== "queued" && !appRow.startedAt
            ? { startedAt: command.runningAt ?? now }
            : {}),
          ...(terminal ? { finishedAt: command.finishedAt ?? now } : {}),
          ...(status === "failed"
            ? { error: command.reason ?? "The machine reported a failure" }
            : {}),
          // Where the copy answers, as the machine reports it (#Q3155), so
          // `alepha deploy` and `lore deploy` can print it. Read through the
          // copy's own URL rule: it becomes an href.
          ...(status === "succeeded" && address ? { url: address } : {}),
          log: [
            ...appRow.log,
            {
              at: now,
              text:
                command.step && !terminal
                  ? `On the machine: ${command.step}`
                  : `The machine reports ${command.status}`,
            },
            // Said where the deploy is read: the 2026-11-10 recovery test
            // reported identical data while every MFA user was locked out,
            // because nothing said the key was new.
            ...(appSecretSource
              ? [{ at: now, text: this.secretSourceLine(appSecretSource) }]
              : []),
            ...(warning
              ? [{ at: now, text: `Warning: ${warning}`.slice(0, 500) }]
              : []),
          ].slice(-200),
        });
        // A copy with no address of its own takes the machine's, so its
        // page links somewhere; one that has an address keeps it, unless
        // Lore set its domains: then the address is the canonical one Bay
        // just served, so the Apps table and `lore deploy` name it (#Q3796).
        if (status === "succeeded" && address) {
          const instance = await this.instances.findById(appRow.instanceId);
          if (
            instance &&
            (!instance.url ||
              (instance.domains?.length && instance.url !== address))
          ) {
            await this.apps.setUrl(instance, address);
          }
        }
      }
    }
  }

  /**
   * The address a `done` ack carries, kept only when it is an http(s) URL
   * (#Q3155): `AppService.readUrl`'s rule, swallowed rather than thrown,
   * since a bad address must not fail a deploy that succeeded.
   */
  protected addressOf(url: string | undefined): string | undefined {
    if (!url) {
      return undefined;
    }
    try {
      return this.apps.readUrl(url) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * An environment's deploys, newest first, each with its status brought up
   * to date from its command.
   */
  async list(environmentId: string, limit = 50): Promise<StackDeployment[]> {
    const rows = await this.rows.findMany({
      where: { environmentId: { eq: environmentId } },
      orderBy: { column: "createdAt", direction: "desc" },
      limit,
    });
    return await this.sync(rows);
  }

  /**
   * The newest deploy of each environment, by environment id, brought up to
   * date. Two reads for any number of environments.
   */
  async newestOf(
    environmentIds: string[],
  ): Promise<Map<string, StackDeployment>> {
    if (environmentIds.length === 0) {
      return new Map();
    }
    const newest = await this.rows.aggregate({
      select: { environmentId: true, createdAt: { max: true } },
      where: { environmentId: { inArray: environmentIds } },
      groupBy: ["environmentId"],
    });
    const at = newest.flatMap((row) => row.createdAt.max ?? []);
    if (at.length === 0) {
      return new Map();
    }
    const rows = await this.rows.findMany({
      where: {
        environmentId: { inArray: environmentIds },
        createdAt: { inArray: at },
      },
      orderBy: { column: "createdAt", direction: "asc" },
    });
    return new Map(
      (await this.sync(rows)).map((row) => [row.environmentId, row]),
    );
  }

  /**
   * What the page of deploys cannot say, since it stops at 50: which deploy
   * the environment runs (the newest that succeeded, a rollback included) and
   * every revision it was ever asked to run.
   */
  async historyOf(
    environmentId: string,
  ): Promise<{ live?: string; deployedRevisions: number[] }> {
    const [[live], revisions] = await Promise.all([
      this.rows.findMany({
        where: {
          environmentId: { eq: environmentId },
          status: { eq: "succeeded" },
        },
        columns: ["id"],
        orderBy: { column: "createdAt", direction: "desc" },
        limit: 1,
      }),
      this.rows.findMany({
        where: { environmentId: { eq: environmentId } },
        distinct: ["revision"],
        columns: ["revision"],
      }),
    ]);
    return {
      live: live?.id,
      deployedRevisions: revisions
        .map((row) => row.revision)
        .toSorted((a, b) => b - a),
    };
  }

  /**
   * Brings open rows up to date from their commands, and writes a terminal
   * status back so it outlives the command's pruning.
   */
  protected async sync(rows: StackDeployment[]): Promise<StackDeployment[]> {
    const open = rows.filter(
      (r) => r.status === "queued" || r.status === "running",
    );
    if (open.length === 0) {
      return rows;
    }
    const ids = open.map((r) => r.commandId);
    const commands: HostCommand[] = (
      await this.onMachines.commandsByIds(ids)
    ).map((c) => this.onMachines.asHostCommand(c));
    const byId = new Map(commands.map((c) => [c.id, c]));
    const out: StackDeployment[] = [];
    for (const row of rows) {
      const command = byId.get(row.commandId);
      if (!command || (row.status !== "queued" && row.status !== "running")) {
        out.push(row);
        continue;
      }
      const status = this.statusOf(command);
      const patch = {
        status,
        step: command.step,
        error: command.status === "failed" ? command.reason : undefined,
        finishedAt: command.finishedAt,
      };
      if (status !== row.status || command.step !== row.step) {
        await this.rows.updateById(row.id, {
          status,
          step: command.step ?? null,
          error: patch.error ?? null,
          finishedAt: command.finishedAt ?? null,
        });
        if (status === "succeeded") {
          await this.environments.updateById(row.environmentId, {
            revision: row.revision,
          });
        }
      }
      out.push({ ...row, ...patch });
    }
    return out;
  }

  protected statusOf(command: HostCommand): StackDeployment["status"] {
    switch (command.status) {
      case "done":
        return "succeeded";
      case "failed":
        return "failed";
      case "running":
        return "running";
      default:
        return "queued";
    }
  }

  // -------------------------------------------------------------------------
  // what the machine pulls, by command id
  // -------------------------------------------------------------------------

  /**
   * The deploy a `stack-deploy` command belongs to, or undefined: every
   * machine-facing answer below is resolved from this row, so a command can
   * only ever reach its own environment's variables and its own project's
   * registry credentials.
   */
  protected async deploymentOf(
    command: HostCommand,
  ): Promise<StackDeployment | undefined> {
    if (command.kind !== "stack-deploy") {
      return undefined;
    }
    return await this.rows.findOne({
      where: { commandId: { eq: command.id } },
    });
  }

  /**
   * The bundle a `stack-deploy` names, when it is the revision its deploy
   * row recorded and the digest matches.
   */
  async bundleFor(
    command: HostCommand,
  ): Promise<{ fileId: string; size: number; sha256: string } | undefined> {
    const deployment = await this.deploymentOf(command);
    const named = command.payload.artifact;
    if (!deployment || !named || named.id !== deployment.revisionId) {
      return undefined;
    }
    const revision = await this.revisions.findById(deployment.revisionId);
    if (!revision || revision.sha256 !== named.sha256) {
      return undefined;
    }
    return {
      fileId: revision.fileId,
      size: revision.size,
      sha256: revision.sha256,
    };
  }

  /**
   * The environment's variables, opened, for the command that deploys it.
   */
  async variablesFor(
    command: HostCommand,
  ): Promise<Record<string, string> | undefined> {
    const deployment = await this.deploymentOf(command);
    if (!deployment) {
      return undefined;
    }
    return {
      ...(await this.variables.open(deployment.environmentId)),
      ...(await this.pairedVariablesFor(command)),
    };
  }

  /**
   * The Lore-managed rows of the copies paired with a stack deploy (the
   * copies its command recorded a deploy row for), each suffixed with the
   * copy's service: `TEST_ACCOUNTS_KEY` of `hub` is `TEST_ACCOUNTS_KEY_HUB`.
   * Never a value a person typed: only the names Lore writes itself.
   */
  protected async pairedVariablesFor(
    command: HostCommand,
  ): Promise<Record<string, string>> {
    const rows = await this.appDeployments.findMany({
      where: { commandId: { eq: command.id } },
    });
    if (rows.length === 0) {
      return {};
    }
    const opened = await this.appSecrets.openManagedMany(
      rows.map((row) => row.instanceId),
    );
    const out: Record<string, string> = {};
    for (const row of rows) {
      const secrets = opened.get(row.instanceId);
      if (!secrets) {
        continue;
      }
      const suffix = StackDeployService.variableSuffix(row.app);
      for (const key of LORE_MANAGED_SECRET_KEYS.keys()) {
        const value = secrets[key];
        if (value !== undefined) {
          out[`${key}_${suffix}`] = value;
        }
      }
    }
    return out;
  }

  /**
   * A service name as the suffix of a variable name: upper case, anything
   * but a letter or a digit as `_` (`edge-api` is `EDGE_API`).
   */
  public static variableSuffix(service: string): string {
    return service.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  }

  /**
   * A member deploy's app variables, opened, without Bay's own names, when
   * the command really is that copy's deploy: the deploy row of that
   * instance carries this command id.
   */
  async memberSecretsFor(
    command: HostCommand,
  ): Promise<Record<string, string> | undefined> {
    const instanceId = await this.memberInstanceFor(command);
    if (!instanceId) {
      return undefined;
    }
    return await this.appSecrets.open(instanceId, {
      except: BAY_OWNED_SECRET_KEYS,
    });
  }

  /**
   * The deploy log's line for where the instance's key came from.
   */
  protected secretSourceLine(source: string): string {
    switch (source) {
      case "kept":
        return "APP_SECRET: kept, the instance's own key";
      case "snapshot":
        return "APP_SECRET: restored from the instance's backup, with its data";
      case "lore":
        return "APP_SECRET: the key Lore holds for this copy";
      case "minted":
        return "APP_SECRET: minted by the machine, a new key";
      default:
        return `APP_SECRET: ${source.slice(0, 20)}`;
    }
  }

  /**
   * Append a line to the log of the app deploy riding on this command, the
   * row carrying its `commandId`. Nothing when there is none.
   */
  async noteOnDeploy(command: HostCommand, text: string): Promise<void> {
    const row = await this.appDeployments.findOne({
      where: { commandId: { eq: command.id } },
    });
    if (!row) {
      return;
    }
    await this.appDeployments.updateById(row.id, {
      log: [
        ...row.log,
        { at: new Date(this.dateTime.nowMillis()).toISOString(), text },
      ].slice(-200),
    });
  }

  /**
   * The stack member a `deploy` command deploys, by its `payload.instanceId`,
   * and only when that instance's deploy row carries this command id: the
   * one check that ties a machine's command to a member copy. Undefined for
   * anything else, which callers refuse like an unknown command.
   */
  async memberInstanceFor(command: HostCommand): Promise<string | undefined> {
    const instanceId = command.payload.instanceId;
    if (command.kind !== "deploy" || !instanceId) {
      return undefined;
    }
    const row = await this.appDeployments.findOne({
      where: { commandId: { eq: command.id }, instanceId: { eq: instanceId } },
    });
    return row ? instanceId : undefined;
  }

  /**
   * The project's registry credentials, opened, for the command that deploys
   * one of its stacks. Undefined for any other command.
   */
  async registriesFor(
    command: HostCommand,
  ): Promise<RegistryCredential[] | undefined> {
    const deployment = await this.deploymentOf(command);
    return deployment
      ? await this.registries.forDeploy(deployment.projectId)
      : undefined;
  }

  /**
   * Records what the machine did: the plan, each service, the warnings, and
   * the digests it pinned, on the revision row for a later reader.
   */
  async recordOutcome(
    command: HostCommand,
    outcome: StackDeployOutcome,
  ): Promise<boolean> {
    const deployment = await this.deploymentOf(command);
    if (!deployment) {
      return false;
    }
    const digests = this.imageDigestsOf(outcome);
    await this.rows.updateById(deployment.id, {
      plan: JSON.stringify(outcome.plan),
      services: JSON.stringify(
        (outcome.members ?? []).map((member) => {
          const digest = digests.get(member.service);
          return { ...member, ...(digest ? { digest } : {}) };
        }),
      ),
      warnings: JSON.stringify(outcome.warnings ?? []),
    });
    if (outcome.digests && Object.keys(outcome.digests).length > 0) {
      await this.revisions.updateById(deployment.revisionId, {
        digests: outcome.digests,
      });
    }
    await this.recordCommits(deployment, digests);
    return true;
  }

  /**
   * The registry digest the machine pinned for each service, bare hex. A
   * service it runs from an image no registry named (`pull_policy: never`)
   * has none.
   */
  protected imageDigestsOf(outcome: StackDeployOutcome): Map<string, string> {
    const digests = new Map<string, string>();
    for (const [service, ref] of Object.entries(outcome.digests ?? {})) {
      const digest = /@sha256:([0-9a-f]{64})$/.exec(ref)?.[1];
      if (digest) {
        digests.set(service, digest);
      }
    }
    return digests;
  }

  /**
   * Writes on each paired copy's deploy row the commit its image was built
   * from (#Q6510): each copy its own, since two services of a stack may run
   * two commits.
   *
   * The digest the machine pinned is the only evidence, and it is looked up
   * twice: among the project's pushed images, then among this environment's
   * earlier deploys, because `latest` is replaced in place and a rollback
   * runs an image whose artifact row may name another one by now.
   *
   * ⚠️ With neither, the commit stays empty. Unknown must read as unknown:
   * the newest artifact of the app would be a guess, and a wrong commit
   * resolves errors nobody fixed.
   */
  protected async recordCommits(
    deployment: StackDeployment,
    digests: Map<string, string>,
  ): Promise<void> {
    if (digests.size === 0) {
      return;
    }
    const copies = (
      await this.appDeployments.findMany({
        where: { commandId: { eq: deployment.commandId } },
        columns: ["id", "instanceId", "app"],
      })
    ).flatMap((copy) => {
      const digest = digests.get(copy.app);
      return digest ? [{ ...copy, digest }] : [];
    });
    if (copies.length === 0) {
      return;
    }
    const pushed = await this.artifacts.findMany({
      where: {
        projectId: { eq: deployment.projectId },
        format: { eq: ArtifactService.IMAGE },
        sha256: { inArray: [...new Set(copies.map((copy) => copy.digest))] },
        commitSha: { isNotNull: true },
      },
      columns: ["sha256", "reference", "commitSha", "dirty"],
    });
    const images = await this.serviceImagesOf(deployment, pushed.length > 0);
    const unknown: typeof copies = [];
    for (const copy of copies) {
      const same = pushed.filter((it) => it.sha256 === copy.digest);
      if (same.length === 0) {
        unknown.push(copy);
        continue;
      }
      // One image pushed under two commits: the one the compose file names,
      // or neither.
      const candidates = [
        same,
        same.filter((it) => it.reference === images.get(copy.app)),
      ].find(
        (some) =>
          new Set(some.map((it) => it.commitSha?.toLowerCase())).size === 1,
      );
      if (candidates) {
        await this.appDeployments.updateById(
          copy.id,
          ArtifactService.commitOf(candidates[0]),
        );
      }
    }
    if (unknown.length > 0) {
      await this.recordEarlierCommits(deployment, unknown);
    }
  }

  /**
   * The image each service of the deployed revision names, as written.
   */
  protected async serviceImagesOf(
    deployment: StackDeployment,
    needed: boolean,
  ): Promise<Map<string, string | undefined>> {
    const revision = needed
      ? await this.revisions.findById(deployment.revisionId)
      : undefined;
    const model = revision
      ? (JSON.parse(revision.model) as StackModel)
      : undefined;
    return new Map(
      (model?.services ?? []).map((service) => [service.name, service.image]),
    );
  }

  /**
   * How many of an environment's deploys {@link recordEarlierCommits} reads.
   * Each one carries its commit forward, so an image still running is in the
   * newest.
   */
  protected static readonly EARLIER_DEPLOYS = 50;

  /**
   * The commit of an image no pushed artifact names any more: the one an
   * earlier deploy of this environment recorded for the same copy, when its
   * machine pinned the same digest.
   */
  protected async recordEarlierCommits(
    deployment: StackDeployment,
    copies: Array<{
      id: string;
      instanceId: string;
      app: string;
      digest: string;
    }>,
  ): Promise<void> {
    const earlier = await this.rows.findMany({
      where: {
        environmentId: { eq: deployment.environmentId },
        id: { ne: deployment.id },
        services: { isNotNull: true },
      },
      columns: ["commandId", "services"],
      orderBy: { column: "createdAt", direction: "desc" },
      limit: StackDeployService.EARLIER_DEPLOYS,
    });
    const commandsOf = new Map(
      copies.map((copy) => [
        copy.id,
        earlier
          .filter((row) =>
            this.pinnedServicesOf(row.services).some(
              (it) => it.service === copy.app && it.digest === copy.digest,
            ),
          )
          .map((row) => row.commandId),
      ]),
    );
    const commandIds = [...new Set([...commandsOf.values()].flat())];
    if (commandIds.length === 0) {
      return;
    }
    const known = await this.appDeployments.findMany({
      where: {
        commandId: { inArray: commandIds },
        instanceId: { inArray: copies.map((copy) => copy.instanceId) },
        commitSha: { isNotNull: true },
      },
      columns: ["instanceId", "commandId", "commitSha", "dirty"],
      orderBy: { column: "createdAt", direction: "desc" },
    });
    for (const copy of copies) {
      const commands = commandsOf.get(copy.id) ?? [];
      const run = known.find(
        (it) =>
          it.instanceId === copy.instanceId &&
          it.commandId !== undefined &&
          commands.includes(it.commandId),
      );
      if (run) {
        await this.appDeployments.updateById(
          copy.id,
          ArtifactService.commitOf(run),
        );
      }
    }
  }

  /**
   * The services a deploy's row stored, with the digest each was pinned to.
   */
  protected pinnedServicesOf(
    services: string | undefined,
  ): Array<{ service?: string; digest?: string }> {
    try {
      const parsed: unknown = JSON.parse(services ?? "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /**
   * The bucket a bundle lives in, for the pull route.
   */
  public static readonly BUCKET = ArtifactService.BUCKET;
}
