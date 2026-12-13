import {
  APP_NAME_PATTERN,
  projects,
  hostProjects,
  hosts,
} from "@lore/core/schemas";
import { $inject, type FileLike } from "alepha";
import { FileService } from "alepha/api/files";
import { $repository, DbConflictError } from "alepha/orm";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import {
  type StackEnvironmentRoute,
  stackEnvironmentRoutes,
} from "../entities/stackEnvironmentRoutes.ts";
import {
  type StackEnvironment,
  stackEnvironments,
} from "../entities/stackEnvironments.ts";
import {
  type StackRevision,
  stackRevisions,
} from "../entities/stackRevisions.ts";
import { type Stack, stacks } from "../entities/stacks.ts";
import { ArtifactService } from "./ArtifactService.ts";
import { StackBundleReader } from "./StackBundleReader.ts";
import { StackComposeParser } from "./StackComposeParser.ts";
import { StackMachines } from "./StackMachines.ts";
import { StackTargets } from "./StackTargets.ts";

/**
 * What a revision upload hands the service: the bundle as uploaded, its
 * digest, and what was read from it.
 */
export interface StackRevisionInput {
  stack: Stack;
  file: FileLike;
  sha256: string;
  size: number;
  model: string;
  compose: string;
  createdBy?: string;
}

/**
 * The one write path for stacks, their environments, routes and revisions,
 * and for the link between an app instance and a stack environment.
 *
 * Authorization is the controller's (`deploy:manage` behind the `ship.stacks`
 * capability). What is checked here is the integrity of the references, which
 * no caller may skip: a host must be LENT to the project, an app instance
 * must be of the stack's project and of the environment's own env name, and
 * belongs to at most one environment, which the column itself guarantees.
 */
export class StackService {
  protected readonly onMachines = $inject(StackMachines);
  protected readonly stacks = $repository(stacks);
  protected readonly environments = $repository(stackEnvironments);
  protected readonly routes = $repository(stackEnvironmentRoutes);
  protected readonly revisions = $repository(stackRevisions);
  protected readonly instances = $repository(appInstances);
  protected readonly grants = $repository(hostProjects);
  protected readonly projects = $repository(projects);
  protected readonly hosts = $repository(hosts);
  protected readonly files = $inject(FileService);
  protected readonly bundles = $inject(StackBundleReader);
  protected readonly parser = $inject(StackComposeParser);
  protected readonly targets = $inject(StackTargets);

  /**
   * Normalises a stack or environment name, the way `AppService.normalize`
   * does an app name: it is a URL segment and a Bay name, so the same rule.
   */
  normalize(raw: string, label: "stack" | "environment"): string {
    const value = raw.trim().toLowerCase();
    if (!APP_NAME_PATTERN.test(value) || value.length > 64) {
      throw new BadRequestError(
        `A ${label} name may only contain lowercase letters, digits and hyphens, start and end with a letter or digit, and be at most 64 characters`,
      );
    }
    return value;
  }

  async list(projectId: number): Promise<Stack[]> {
    return await this.stacks.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: { column: "name", direction: "asc" },
    });
  }

  /**
   * One stack of this project, or 404. The project is part of the lookup, so
   * a stack id from another project reads as missing rather than as somebody
   * else's.
   */
  async get(projectId: number, stackId: string): Promise<Stack> {
    const stack = await this.stacks.findOne({
      where: { id: { eq: stackId }, projectId: { eq: projectId } },
    });
    if (!stack) {
      throw new NotFoundError("This project has no such stack");
    }
    return stack;
  }

  async create(input: {
    projectId: number;
    name?: string;
    hostId?: string;
    machineId?: string;
    createdBy?: string;
  }): Promise<Stack> {
    let raw = input.name;
    if (!raw) {
      const project = await this.projects.findById(input.projectId);
      raw = project?.slug ?? String(input.projectId);
    }
    const name = this.normalize(raw, "stack");
    this.oneTarget(input);
    if (input.hostId) {
      await this.assertLent(input.projectId, input.hostId);
    }
    if (input.machineId) {
      await this.onMachines.assertLent(input.projectId, input.machineId);
      await this.assertNameFree(input.projectId, name, input.machineId);
    }
    try {
      return await this.stacks.create({
        projectId: input.projectId,
        name,
        hostId: input.hostId,
        machineId: input.machineId,
        createdBy: input.createdBy,
      });
    } catch (error) {
      if (error instanceof DbConflictError) {
        throw new ConflictError(
          `This project already has a stack named ${name}`,
        );
      }
      throw error;
    }
  }

  /**
   * Sets or clears the stack's default host.
   */
  async setHost(stack: Stack, hostId: string | null): Promise<Stack> {
    if (hostId !== null) {
      await this.assertLent(stack.projectId, hostId);
    }
    // One target: a host replaces the machine.
    await this.stacks.updateById(stack.id, {
      hostId,
      ...(hostId !== null ? { machineId: null } : {}),
    });
    return {
      ...stack,
      hostId: hostId ?? undefined,
      ...(hostId !== null ? { machineId: undefined } : {}),
    };
  }

  /**
   * Sets or clears the stack's default machine (the TypeScript Bay). A
   * machine replaces the host.
   */
  /**
   * A machine keys a stack by its name alone, whichever project sent it: a
   * second project's `db` on a machine already running another's `db` would
   * take over its containers, volumes and variables. Refused here, where
   * the stack is placed, since the machine cannot tell the two apart.
   */
  protected async assertNameFree(
    projectId: number,
    name: string,
    machineId: string,
  ): Promise<void> {
    const namesakes = await this.stacks.findMany({
      where: { name: { eq: name }, projectId: { ne: projectId } },
    });
    if (namesakes.length === 0) return;
    const taken =
      namesakes.some((it) => it.machineId === machineId) ||
      (
        await this.environments.findMany({
          where: {
            stackId: { inArray: namesakes.map((it) => it.id) },
            machineId: { eq: machineId },
          },
          limit: 1,
        })
      ).length > 0;
    if (taken) {
      throw new BadRequestError(
        `Another project already runs a stack named '${name}' on this machine. Rename this stack to place it there.`,
      );
    }
  }

  async setMachine(stack: Stack, machineId: string | null): Promise<Stack> {
    if (machineId !== null) {
      await this.onMachines.assertLent(stack.projectId, machineId);
      await this.assertNameFree(stack.projectId, stack.name, machineId);
    }
    await this.stacks.updateById(stack.id, {
      machineId,
      ...(machineId !== null ? { hostId: null } : {}),
    });
    return {
      ...stack,
      machineId: machineId ?? undefined,
      ...(machineId !== null ? { hostId: undefined } : {}),
    };
  }

  /** A stack or an environment names a host or a machine, never both. */
  protected oneTarget(input: {
    hostId?: string | null;
    machineId?: string | null;
  }): void {
    if (input.hostId && input.machineId) {
      throw new BadRequestError(
        "Give a host or a machine, not both: a stack environment runs on one",
      );
    }
  }

  /**
   * Deletes a stack, its routes and revisions, and the bundle bytes, which no
   * cascade reaches.
   *
   * ⚠️ Refused (409) while any environment remains, naming them (#Q3136,
   * owner 2026-11-06, folio #F1452): an environment is a running copy on a
   * machine, and taking it with the stack would leave that machine running
   * something Lore no longer knows. Each is forgotten first with
   * `lore stack destroy --env <env>`, which prints the command that removes it
   * from the machine. The guard is here, not in a client, so the API, MCP and
   * every client get it. Member apps survive as ordinary copies.
   */
  async delete(stack: Stack): Promise<void> {
    const remaining = await this.environmentsOf([stack.id]);
    if (remaining.length > 0) {
      throw new ConflictError(
        `Stack ${stack.name} still has ${remaining.length === 1 ? "an environment" : "environments"}: ${remaining.map((env) => env.env).join(", ")}. Forget ${remaining.length === 1 ? "it" : "each"} first with ${remaining.map((env) => `lore stack destroy --name ${stack.name} --env ${env.env}`).join(", then ")}.`,
      );
    }
    const revisions = await this.revisions.findMany({
      where: { stackId: { eq: stack.id } },
    });
    await this.stacks.deleteById(stack.id);
    for (const revision of revisions) {
      await this.files.deleteFile(revision.fileId).catch(() => undefined);
    }
  }

  // -------------------------------------------------------------------------
  // environments
  // -------------------------------------------------------------------------

  async environmentsOf(stackIds: string[]): Promise<StackEnvironment[]> {
    if (stackIds.length === 0) {
      return [];
    }
    return await this.environments.findMany({
      where: { stackId: { inArray: stackIds } },
      orderBy: { column: "env", direction: "asc" },
    });
  }

  async getEnvironment(
    stack: Stack,
    environmentId: string,
  ): Promise<StackEnvironment> {
    const environment = await this.environments.findOne({
      where: { id: { eq: environmentId }, stackId: { eq: stack.id } },
    });
    if (!environment) {
      throw new NotFoundError(`Stack ${stack.name} has no such environment`);
    }
    return environment;
  }

  async createEnvironment(
    stack: Stack,
    input: {
      env: string;
      hostId?: string;
      machineId?: string;
      baseDomain?: string;
    },
  ): Promise<StackEnvironment> {
    const env = this.normalize(input.env, "environment");
    this.oneTarget(input);
    if (input.hostId) {
      await this.assertLent(stack.projectId, input.hostId);
    }
    if (input.machineId) {
      await this.onMachines.assertLent(stack.projectId, input.machineId);
      await this.assertNameFree(stack.projectId, stack.name, input.machineId);
    }
    try {
      return await this.environments.create({
        stackId: stack.id,
        env,
        hostId: input.hostId,
        machineId: input.machineId,
        baseDomain: this.domain(input.baseDomain),
      });
    } catch (error) {
      if (error instanceof DbConflictError) {
        throw new ConflictError(
          `Stack ${stack.name} already has an environment named ${env}`,
        );
      }
      throw error;
    }
  }

  /**
   * Updates an environment's host override (null clears it, back to the
   * stack's default) and base domain (null clears it).
   */
  async updateEnvironment(
    stack: Stack,
    environment: StackEnvironment,
    input: {
      hostId?: string | null;
      machineId?: string | null;
      baseDomain?: string | null;
    },
  ): Promise<StackEnvironment> {
    this.oneTarget(input);
    const patch: {
      hostId?: string | null;
      machineId?: string | null;
      baseDomain?: string | null;
    } = {};
    if (input.hostId !== undefined) {
      if (input.hostId !== null) {
        await this.assertLent(stack.projectId, input.hostId);
        patch.machineId = null;
      }
      patch.hostId = input.hostId;
    }
    if (input.machineId !== undefined) {
      if (input.machineId !== null) {
        await this.onMachines.assertLent(stack.projectId, input.machineId);
        await this.assertNameFree(stack.projectId, stack.name, input.machineId);
        patch.hostId = null;
      }
      patch.machineId = input.machineId;
    }
    if (input.baseDomain !== undefined) {
      patch.baseDomain =
        input.baseDomain === null ? null : this.domain(input.baseDomain);
    }
    await this.environments.updateById(environment.id, patch);
    return await this.getEnvironment(stack, environment.id);
  }

  async deleteEnvironment(environment: StackEnvironment): Promise<void> {
    await this.environments.deleteById(environment.id);
  }

  /**
   * The host an environment deploys to: its own, else the stack's default.
   * Undefined when neither is set.
   */
  hostOf(stack: Stack, environment: StackEnvironment): string | undefined {
    return environment.hostId ?? stack.hostId;
  }

  // -------------------------------------------------------------------------
  // routes
  // -------------------------------------------------------------------------

  async routesOf(environmentIds: string[]): Promise<StackEnvironmentRoute[]> {
    if (environmentIds.length === 0) {
      return [];
    }
    return await this.routes.findMany({
      where: { environmentId: { inArray: environmentIds } },
      orderBy: { column: "domain", direction: "asc" },
    });
  }

  async addRoute(
    environment: StackEnvironment,
    input: { service: string; domain: string },
  ): Promise<StackEnvironmentRoute> {
    const service = input.service.trim();
    if (!service || service.length > 100) {
      throw new BadRequestError("A route names the service it serves");
    }
    const domain = this.domain(input.domain);
    if (!domain) {
      throw new BadRequestError("A route needs a full domain");
    }
    try {
      return await this.routes.create({
        environmentId: environment.id,
        service,
        domain,
      });
    } catch (error) {
      if (error instanceof DbConflictError) {
        throw new ConflictError(
          `${domain} is already routed in this environment`,
        );
      }
      throw error;
    }
  }

  async removeRoute(
    environment: StackEnvironment,
    domain: string,
  ): Promise<void> {
    const route = await this.routes.findOne({
      where: {
        environmentId: { eq: environment.id },
        domain: { eq: domain.trim().toLowerCase() },
      },
    });
    if (!route) {
      throw new NotFoundError(`${domain} is not routed in this environment`);
    }
    await this.routes.deleteById(route.id);
  }

  // -------------------------------------------------------------------------
  // revisions
  // -------------------------------------------------------------------------

  async revisionsOf(stack: Stack): Promise<StackRevision[]> {
    return await this.revisions.findMany({
      where: { stackId: { eq: stack.id } },
      orderBy: { column: "number", direction: "desc" },
    });
  }

  async getRevision(stack: Stack, number: number): Promise<StackRevision> {
    const revision = await this.revisions.findOne({
      where: { stackId: { eq: stack.id }, number: { eq: number } },
    });
    if (!revision) {
      throw new NotFoundError(`Stack ${stack.name} has no revision ${number}`);
    }
    return revision;
  }

  /**
   * Reads, parses and checks an uploaded bundle, then stores it as the next
   * revision. Refused, with every reason at once, when the file is unreadable
   * or when a target the stack deploys to cannot run it.
   */
  async uploadRevision(
    stack: Stack,
    file: FileLike,
    createdBy?: string,
  ): Promise<StackRevision> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const bundle = await this.bundles.read(bytes);
    const model = this.parser.parse(bundle.compose, bundle.files);
    this.targets.assert(model, await this.targetsOf(stack));
    return await this.addRevision({
      stack,
      file: new File([bundle.bytes as BlobPart], "bundle.tar.gz", {
        type: "application/gzip",
      }),
      sha256: bundle.sha256,
      size: bundle.bytes.length,
      model: JSON.stringify(model),
      compose: bundle.compose,
      createdBy,
    });
  }

  /**
   * The targets a stack's revisions must run on: the type of every host it
   * or one of its environments deploys to, and Bay when none is chosen yet,
   * since Bay is the one target that runs stacks today.
   */
  async targetsOf(stack: Stack): Promise<string[]> {
    const envs = await this.environmentsOf([stack.id]);
    const ids = [stack.hostId, ...envs.map((e) => e.hostId)].filter(
      (id): id is string => !!id,
    );
    // A machine is a TypeScript Bay: its target is Bay's.
    const onMachine = [stack.machineId, ...envs.map((e) => e.machineId)].some(
      Boolean,
    );
    if (ids.length === 0) {
      return ["bay"];
    }
    const rows = await this.hosts.findMany({
      where: { id: { inArray: [...new Set(ids)] } },
    });
    const types = new Set(rows.map((r) => r.type));
    if (rows.length === 0 || onMachine) {
      types.add("bay");
    }
    return [...types];
  }

  /**
   * Stores a revision: the bundle's bytes in the artifacts bucket, then the
   * row, numbered one past the newest. Bytes first, so a failure in between
   * leaves an orphaned blob rather than a row pointing at nothing.
   *
   * ⚠️ Two uploads at once race on the number; the unique index makes the
   * loser fail rather than share it, and its bytes are removed.
   */
  async addRevision(input: StackRevisionInput): Promise<StackRevision> {
    const stored = await this.files.uploadFile(input.file, {
      bucket: ArtifactService.BUCKET,
      tags: [`project:${input.stack.projectId}`, `stack:${input.stack.name}`],
    });
    const newest = await this.revisions.findMany({
      where: { stackId: { eq: input.stack.id } },
      orderBy: { column: "number", direction: "desc" },
      limit: 1,
    });
    try {
      return await this.revisions.create({
        stackId: input.stack.id,
        number: (newest[0]?.number ?? 0) + 1,
        fileId: stored.id,
        sha256: input.sha256,
        size: input.size,
        model: input.model,
        compose: input.compose,
        createdBy: input.createdBy,
      });
    } catch (error) {
      await this.files.deleteFile(stored.id).catch(() => undefined);
      if (error instanceof DbConflictError) {
        throw new ConflictError(
          "Another revision was uploaded at the same time: retry",
        );
      }
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // members
  // -------------------------------------------------------------------------

  async membersOf(environmentIds: string[]): Promise<AppInstance[]> {
    if (environmentIds.length === 0) {
      return [];
    }
    return await this.instances.findMany({
      where: { stackEnvironmentId: { inArray: environmentIds } },
    });
  }

  /**
   * Makes an app instance a member of a stack environment.
   *
   * Refused unless the instance is of the stack's own project and carries the
   * environment's own env name (`crm-api/staging` joins `crm/staging`, never
   * `crm/production`), and unless it is a member of no other environment:
   * moving a copy between stacks is a detach then an attach, said out loud.
   */
  async attachInstance(
    stack: Stack,
    environment: StackEnvironment,
    instanceId: string,
  ): Promise<AppInstance> {
    const instance = await this.instances.findOne({
      where: { id: { eq: instanceId }, projectId: { eq: stack.projectId } },
    });
    if (!instance) {
      throw new NotFoundError("This project has no such app instance");
    }
    if (instance.env !== environment.env) {
      throw new BadRequestError(
        `${instance.app}/${instance.env} cannot join ${stack.name}/${environment.env}: an app joins the stack environment of its own env name`,
      );
    }
    if (
      instance.stackEnvironmentId &&
      instance.stackEnvironmentId !== environment.id
    ) {
      throw new ConflictError(
        `${instance.app}/${instance.env} is already a member of another stack environment: detach it first`,
      );
    }
    await this.instances.updateById(instance.id, {
      stackEnvironmentId: environment.id,
    });
    return { ...instance, stackEnvironmentId: environment.id };
  }

  async detachInstance(
    environment: StackEnvironment,
    instanceId: string,
  ): Promise<void> {
    const instance = await this.instances.findOne({
      where: {
        id: { eq: instanceId },
        stackEnvironmentId: { eq: environment.id },
      },
    });
    if (!instance) {
      throw new NotFoundError(
        "That app instance is not a member of this environment",
      );
    }
    await this.instances.updateById(instance.id, { stackEnvironmentId: null });
  }

  // -------------------------------------------------------------------------
  // checks
  // -------------------------------------------------------------------------

  /**
   * Refuses a host the project was never lent, with the message
   * `AppService.setHost` gives, so the two cannot be told apart.
   */
  protected async assertLent(projectId: number, hostId: string): Promise<void> {
    const grant = await this.grants.findOne({
      where: { hostId: { eq: hostId }, projectId: { eq: projectId } },
    });
    if (!grant) {
      throw new NotFoundError("This project has no such host");
    }
  }

  /**
   * Normalises a full domain: trimmed, lowercased, no scheme, no path.
   * Undefined for an empty value.
   */
  protected domain(raw: string | undefined): string | undefined {
    const value = raw?.trim().toLowerCase();
    if (!value) {
      return undefined;
    }
    if (
      value.length > 253 ||
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(
        value,
      )
    ) {
      throw new BadRequestError(`${raw} is not a domain`);
    }
    return value;
  }
}
