import {
  MachineService,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import {
  machineCommands,
  machineInventories,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";

import {
  AppController,
  LoreShipApi,
  StackController,
} from "../../src/api/index.ts";
import {
  appInstances,
  artifacts,
  deployments,
  monitors,
  stackDeployments,
  stackEnvironments,
  stackRevisions,
  stacks,
} from "../../src/schemas/index.ts";

/**
 * The world every stack spec starts from: an owner, a project with Apps and
 * `deploy` and `stacks` on, and repositories to arrange rows the API has no verb for.
 */
export class StackRows {
  public readonly machines = $repository(machines);
  public readonly loans = $repository(machineProjects);
  public readonly inventories = $repository(machineInventories);
  public readonly instances = $repository(appInstances);
  public readonly stacks = $repository(stacks);
  public readonly environments = $repository(stackEnvironments);
  public readonly revisions = $repository(stackRevisions);
  public readonly stackDeployments = $repository(stackDeployments);
  public readonly commands = $repository(machineCommands);
  public readonly deployments = $repository(deployments);
  public readonly artifacts = $repository(artifacts);
  public readonly monitors = $repository(monitors);
}

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

export const bootStackSpec = async (
  arrange: (alepha: Alepha) => void = () => undefined,
): Promise<Alepha> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  arrange(alepha);
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreShipApi);
  alepha.with(StackRows);
  await alepha.start();
  return alepha;
};

export interface StackWorld {
  user: { id: string; roles: string[] };
  project: { id: number; slug?: string };
  rows: StackRows;
}

export const newUser = async (alepha: Alepha) => {
  const fake = alepha.inject(FakeProvider).generate(userDataSchema);
  const created = await alepha
    .inject(AdminUserController)
    .createUser.fetch(
      { body: { ...fake, roles: ["user"] } },
      { user: adminUser },
    );
  return { id: created.data.id, roles: created.data.roles };
};

export const stackWorld = async (
  alepha: Alepha,
  options: { stacks?: boolean } = {},
): Promise<StackWorld> => {
  const user = await newUser(alepha);
  const project = (
    await alepha
      .inject(ProjectController)
      .createProject.fetch(
        { body: { title: `Stacks ${crypto.randomUUID().slice(0, 8)}` } },
        { user },
      )
  ).data;
  await alepha.inject(ProjectCapabilityController).setCapability.fetch(
    {
      params: { projectId: project.id, key: "ship" },
      body: {
        enabled: true,
        options: { deploy: true, stacks: options.stacks ?? true },
      },
    },
    { user },
  );
  return { user, project, rows: alepha.inject(StackRows) };
};

/**
 * A machine homed in the world's project and lent to it, running apps unless
 * `apps: false`.
 */
export const lentMachine = async (
  w: StackWorld,
  options: { apps?: boolean; lend?: boolean } = {},
) => {
  const machine = await w.rows.machines.create({
    projectId: w.project.id,
    createdBy: w.user.id,
    slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
    config: { apps: { enabled: options.apps ?? true } },
  });
  if (options.lend ?? true) {
    await w.rows.loans.create({
      machineId: machine.id,
      projectId: w.project.id,
    });
  }
  return machine;
};

/**
 * A machine created as the console creates one and enrolled, so a spec can
 * call the machine API with its bearer.
 */
export const enrolledMachine = async (
  alepha: Alepha,
  w: StackWorld,
  options: { apps?: boolean } = {},
) => {
  const service = alepha.inject(MachineService);
  const { machine } = await service.create({
    projectId: w.project.id,
    createdBy: w.user.id,
    slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
  });
  const secret = await service.enrol(machine, {
    version: "1.2.0",
    platform: "linux",
    arch: "arm64",
  });
  await w.rows.machines.updateById(machine.id, {
    config: { apps: { enabled: options.apps ?? true } },
  });
  return { machine: await w.rows.machines.getById(machine.id), secret };
};

export const createInstance = async (
  alepha: Alepha,
  w: StackWorld,
  app: string,
  env: string,
) =>
  (
    await alepha
      .inject(AppController)
      .createApp.fetch(
        { params: { projectId: w.project.id }, body: { app, env } },
        { user: w.user },
      )
  ).data;

export const createStack = async (
  alepha: Alepha,
  w: StackWorld,
  body: { name?: string; machineId?: string } = {},
) =>
  (
    await alepha
      .inject(StackController)
      .createStack.fetch(
        { params: { projectId: w.project.id }, body },
        { user: w.user },
      )
  ).data;

export const createEnvironment = async (
  alepha: Alepha,
  w: StackWorld,
  stackId: string,
  body: { env: string; machineId?: string; baseDomain?: string },
) =>
  (
    await alepha
      .inject(StackController)
      .createStackEnvironment.fetch(
        { params: { projectId: w.project.id, stackId }, body },
        { user: w.user },
      )
  ).data;
