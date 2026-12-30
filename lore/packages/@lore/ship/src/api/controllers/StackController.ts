import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import {
  $action,
  BadRequestError,
  NotFoundError,
  okSchema,
} from "alepha/server";

import type { StackDeployment } from "../entities/stackDeployments.ts";
import type { Stack } from "../entities/stacks.ts";
import {
  type StackEnvironmentResource,
  stackEnvironmentResourceSchema,
} from "../schemas/stackEnvironmentResourceSchema.ts";
import { stackResourceSchema } from "../schemas/stackResourceSchema.ts";
import { stackRevisionResourceSchema } from "../schemas/stackRevisionResourceSchema.ts";
import { uploadStackRevisionBodySchema } from "../schemas/uploadStackRevisionBodySchema.ts";
import { StackConsoleService } from "../services/StackConsoleService.ts";
import { StackDeployService } from "../services/StackDeployService.ts";
import { StackMachines } from "../services/StackMachines.ts";
import { StackService } from "../services/StackService.ts";
import { TestHostnameResolver } from "../services/TestHostnameResolver.ts";

/**
 * Stacks: apps and services deployed together from one `compose.yml`.
 *
 * They live under the Ship capability with its `stacks` option, off by
 * default: reads take `app:read` and no capability (a
 * project that turns `stacks` off gets its stacks back untouched when it
 * returns), writes take `deploy:manage` behind `ship.stacks`.
 */
export class StackController {
  protected readonly stacks = $inject(StackService);
  protected readonly deploys = $inject(StackDeployService);
  protected readonly console = $inject(StackConsoleService);
  protected readonly testHostnames = $inject(TestHostnameResolver);
  protected readonly onMachines = $inject(StackMachines);

  protected writeGate = () =>
    $ownsProject({
      param: "projectId",
      requires: "deploy:manage",
      capability: { key: "ship", option: "stacks" },
    });

  protected readGate = () =>
    $ownsProject({ param: "projectId", requires: "app:read" });

  listStacks = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/stacks",
    description:
      "Every stack of the project, with its environments, routes and member apps.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ items: z.array(stackResourceSchema) }),
    },
    handler: async ({ params }) => {
      const rows = await this.stacks.list(params.projectId);
      return { items: await this.resources(rows) };
    },
  });

  getStack = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/stacks/:stackId",
    description: "One stack, with its environments, routes and member apps.",
    schema: {
      params: z.object({ projectId: z.integer(), stackId: z.uuid() }),
      response: stackResourceSchema,
    },
    handler: async ({ params }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      return (await this.resources([stack]))[0];
    },
  });

  createStack = $action({
    use: [this.writeGate()],
    method: "POST",
    path: "/projects/:projectId/stacks",
    description: "Create a stack. Its name defaults to the project slug.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        name: z.string().min(1).max(64).optional(),
        /**
         * The default machine, lent to this project.
         */
        machineId: z.uuid().optional(),
      }),
      response: stackResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const stack = await this.stacks.create({
        projectId: params.projectId,
        name: body.name,
        machineId: body.machineId,
        createdBy: user?.id,
      });
      return (await this.resources([stack]))[0];
    },
  });

  updateStack = $action({
    use: [this.writeGate()],
    method: "PATCH",
    path: "/projects/:projectId/stacks/:stackId",
    description: "Set or clear the stack's default machine.",
    schema: {
      params: z.object({ projectId: z.integer(), stackId: z.uuid() }),
      body: z.object({
        machineId: z.uuid().nullable().optional(),
      }),
      response: stackResourceSchema,
    },
    handler: async ({ params, body }) => {
      let updated = await this.stacks.get(params.projectId, params.stackId);
      if (body.machineId !== undefined) {
        updated = await this.stacks.setMachine(updated, body.machineId);
      }
      return (await this.resources([updated]))[0];
    },
  });

  deleteStack = $action({
    use: [this.writeGate()],
    method: "DELETE",
    path: "/projects/:projectId/stacks/:stackId",
    description:
      "Delete a stack with no environment left, its routes and revisions. Refused (409) while an environment remains, naming them. Nothing on a host is touched.",
    schema: {
      params: z.object({ projectId: z.integer(), stackId: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      await this.stacks.delete(stack);
      return { ok: true };
    },
  });

  createStackEnvironment = $action({
    use: [this.writeGate()],
    method: "POST",
    path: "/projects/:projectId/stacks/:stackId/environments",
    description:
      "Add an environment to a stack, optionally on its own machine.",
    schema: {
      params: z.object({ projectId: z.integer(), stackId: z.uuid() }),
      body: z.object({
        env: z.string().min(1).max(64),
        machineId: z.uuid().optional(),
        baseDomain: z.string().max(253).optional(),
      }),
      response: stackEnvironmentResourceSchema,
    },
    handler: async ({ params, body }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const environment = await this.stacks.createEnvironment(stack, body);
      return { ...environment, routes: [], members: [] };
    },
  });

  updateStackEnvironment = $action({
    use: [this.writeGate()],
    method: "PATCH",
    path: "/projects/:projectId/stacks/:stackId/environments/:environmentId",
    description:
      "Set or clear an environment's machine override and base domain. Only the keys sent change.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        stackId: z.uuid(),
        environmentId: z.uuid(),
      }),
      body: z.object({
        machineId: z.uuid().nullable().optional(),
        baseDomain: z.string().max(253).nullable().optional(),
      }),
      response: stackEnvironmentResourceSchema,
    },
    handler: async ({ params, body }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const environment = await this.stacks.getEnvironment(
        stack,
        params.environmentId,
      );
      await this.stacks.updateEnvironment(stack, environment, body);
      return await this.environmentResource(stack, params.environmentId);
    },
  });

  deleteStackEnvironment = $action({
    use: [this.writeGate()],
    method: "DELETE",
    path: "/projects/:projectId/stacks/:stackId/environments/:environmentId",
    description:
      "Forget a stack environment and its routes. Member apps stay, as ordinary copies. Nothing on a host is touched.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        stackId: z.uuid(),
        environmentId: z.uuid(),
      }),
      response: okSchema,
    },
    handler: async ({ params }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const environment = await this.stacks.getEnvironment(
        stack,
        params.environmentId,
      );
      await this.stacks.deleteEnvironment(environment);
      return { ok: true };
    },
  });

  addStackRoute = $action({
    use: [this.writeGate()],
    method: "PUT",
    path: "/projects/:projectId/stacks/:stackId/environments/:environmentId/routes",
    description: "Serve a full domain from one service of a stack environment.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        stackId: z.uuid(),
        environmentId: z.uuid(),
      }),
      body: z.object({
        service: z.string().min(1).max(100),
        domain: z.string().min(1).max(253),
      }),
      response: stackEnvironmentResourceSchema,
    },
    handler: async ({ params, body }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const environment = await this.stacks.getEnvironment(
        stack,
        params.environmentId,
      );
      await this.stacks.addRoute(environment, body);
      return await this.environmentResource(stack, environment.id);
    },
  });

  /**
   * Route a test hostname to one service (#Q3137): `<env>-<stack>.<ip>.sslip.io`,
   * derived from the address the environment's host connected from, by
   * {@link TestHostnameResolver}. Idempotent: a hostname already routed here
   * answers the environment as it is. Refused while the host's address is
   * unknown (it never connected) or is not IPv4.
   */
  addStackTestRoute = $action({
    use: [this.writeGate()],
    method: "PUT",
    path: "/projects/:projectId/stacks/:stackId/environments/:environmentId/routes/test",
    description:
      "Serve one service of a stack environment on a test hostname derived from its host's public IP, with no DNS to set up.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        stackId: z.uuid(),
        environmentId: z.uuid(),
      }),
      body: z.object({ service: z.string().min(1).max(100) }),
      response: stackEnvironmentResourceSchema,
    },
    handler: async ({ params, body }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const environment = await this.stacks.getEnvironment(
        stack,
        params.environmentId,
      );
      const machineId = this.onMachines.machineIdOf(stack, environment);
      const machine = machineId
        ? await this.onMachines.lent(stack.projectId, machineId)
        : undefined;
      const domain = machine
        ? this.testHostnames.hostnameFor(machine, stack.name, environment.env)
        : undefined;
      if (!domain) {
        throw new BadRequestError(
          !machine
            ? `${stack.name}/${environment.env} has no machine to derive a test hostname from.`
            : this.onMachines.ingressOf(machine) === "cloudflare"
              ? `Machine '${machine.slug}' serves through its Cloudflare tunnel only, so it has no test hostname. Route a real domain to the service instead.`
              : `Machine '${machine.slug}' has no known IPv4 address yet: it is learned when the machine connects. Try again once it has.`,
        );
      }
      const routed = await this.stacks.routesOf([environment.id]);
      if (!routed.some((route) => route.domain === domain)) {
        await this.stacks.addRoute(environment, {
          service: body.service,
          domain,
        });
      }
      return await this.environmentResource(stack, environment.id);
    },
  });

  removeStackRoute = $action({
    use: [this.writeGate()],
    method: "DELETE",
    path: "/projects/:projectId/stacks/:stackId/environments/:environmentId/routes",
    description: "Stop serving a full domain from a stack environment.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        stackId: z.uuid(),
        environmentId: z.uuid(),
      }),
      query: z.object({ domain: z.string().min(1).max(253) }),
      response: stackEnvironmentResourceSchema,
    },
    handler: async ({ params, query }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const environment = await this.stacks.getEnvironment(
        stack,
        params.environmentId,
      );
      await this.stacks.removeRoute(environment, query.domain);
      return await this.environmentResource(stack, environment.id);
    },
  });

  attachStackMember = $action({
    use: [this.writeGate()],
    method: "PUT",
    path: "/projects/:projectId/stacks/:stackId/environments/:environmentId/members",
    description:
      "Make an app instance of this project, with the environment's own env name, a member of the environment.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        stackId: z.uuid(),
        environmentId: z.uuid(),
      }),
      body: z.object({ instanceId: z.uuid() }),
      response: stackEnvironmentResourceSchema,
    },
    handler: async ({ params, body }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const environment = await this.stacks.getEnvironment(
        stack,
        params.environmentId,
      );
      await this.stacks.attachInstance(stack, environment, body.instanceId);
      return await this.environmentResource(stack, environment.id);
    },
  });

  detachStackMember = $action({
    use: [this.writeGate()],
    method: "DELETE",
    path: "/projects/:projectId/stacks/:stackId/environments/:environmentId/members/:instanceId",
    description: "Make a member app an ordinary copy again.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        stackId: z.uuid(),
        environmentId: z.uuid(),
        instanceId: z.uuid(),
      }),
      response: stackEnvironmentResourceSchema,
    },
    handler: async ({ params }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const environment = await this.stacks.getEnvironment(
        stack,
        params.environmentId,
      );
      await this.stacks.detachInstance(environment, params.instanceId);
      return await this.environmentResource(stack, environment.id);
    },
  });

  uploadStackRevision = $action({
    use: [this.writeGate()],
    method: "POST",
    path: "/projects/:projectId/stacks/:stackId/revisions",
    description:
      "Upload a revision: a compose file, or a gzip or zstd tar bundle holding one and the files it references. Parsed and checked against every target the stack deploys to before it is stored.",
    schema: {
      params: z.object({ projectId: z.integer(), stackId: z.uuid() }),
      body: uploadStackRevisionBodySchema,
      response: stackRevisionResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const { fileId: _fileId, ...revision } = await this.stacks.uploadRevision(
        stack,
        body.file,
        user?.id,
      );
      return revision;
    },
  });

  listStackRevisions = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/stacks/:stackId/revisions",
    description:
      "A stack's revisions, newest first, with their compose text and model.",
    schema: {
      params: z.object({ projectId: z.integer(), stackId: z.uuid() }),
      response: z.object({ items: z.array(stackRevisionResourceSchema) }),
    },
    handler: async ({ params }) => {
      const stack = await this.stacks.get(params.projectId, params.stackId);
      const rows = await this.stacks.revisionsOf(stack);
      return { items: rows.map(({ fileId: _fileId, ...rest }) => rest) };
    },
  });

  /**
   * Batched: one read per table for any number of stacks, never one per row.
   */
  protected async resources(rows: Stack[]) {
    const environments = await this.stacks.environmentsOf(
      rows.map((s) => s.id),
    );
    const ids = environments.map((e) => e.id);
    const [routes, members, latest, deploys] = await Promise.all([
      this.stacks.routesOf(ids),
      this.stacks.membersOf(ids),
      this.stacks.latestRevisionsOf(rows.map((s) => s.id)),
      this.deploys.newestOf(ids),
    ]);
    // Reading the newest deploy may have just recorded its success, after the
    // environment was read.
    const current = environments.map((e) => {
      const deploy = deploys.get(e.id);
      return deploy?.status === "succeeded"
        ? { ...e, revision: deploy.revision }
        : e;
    });
    const summaries = await this.console.summariesOf(
      current.map((environment) => ({
        stack: rows.find((s) => s.id === environment.stackId)!,
        environment,
        routes: routes.filter((r) => r.environmentId === environment.id),
      })),
    );
    return rows.map((stack) => {
      const { createdBy: _createdBy, ...row } = stack;
      return {
        ...row,
        latestRevision: latest.get(stack.id),
        environments: current
          .filter((e) => e.stackId === stack.id)
          .map((e) => ({
            ...e,
            routes: routes
              .filter((r) => r.environmentId === e.id)
              .map((r) => ({ service: r.service, domain: r.domain })),
            members: members
              .filter((m) => m.stackEnvironmentId === e.id)
              .map((m) => ({ id: m.id, app: m.app, env: m.env })),
            lastDeploy: this.lastDeployOf(deploys.get(e.id)),
            ...summaries.get(e.id),
          })),
      };
    });
  }

  protected lastDeployOf(
    row: StackDeployment | undefined,
  ): StackEnvironmentResource["lastDeploy"] {
    return row
      ? {
          id: row.id,
          revision: row.revision,
          status: row.status,
          step: row.step,
          createdAt: row.createdAt,
          finishedAt: row.finishedAt,
        }
      : undefined;
  }

  protected async environmentResource(stack: Stack, environmentId: string) {
    const resource = (await this.resources([stack]))[0];
    const environment = resource.environments.find(
      (e) => e.id === environmentId,
    );
    if (!environment) {
      throw new NotFoundError(`Stack ${stack.name} has no such environment`);
    }
    return environment;
  }
}
