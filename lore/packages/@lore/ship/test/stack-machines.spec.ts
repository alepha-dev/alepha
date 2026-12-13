import { MachineCommandService } from "@lore/core/api";
import { machineCommands, machineProjects, machines } from "@lore/core/schemas";
import type { Alepha } from "alepha";
import { $repository } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import { StackController, StackDeployController } from "../src/api/index.ts";
import {
  bootStackSpec,
  createEnvironment,
  createStack,
  lentBayHost,
  stackWorld,
  type StackWorld,
} from "./support/stackWorld.ts";

/**
 * Stacks on machines, the TypeScript Bay (#Q4953): a stack environment
 * whose machine is set deploys, deploys a member, asks for logs, runs a
 * service verb and is removed through the machine's queue, with the same
 * payloads a host gets, and only on a machine lent to the project that runs
 * apps.
 */
class MachineRows {
  machines = $repository(machines);
  loans = $repository(machineProjects);
  commands = $repository(machineCommands);
}

const COMPOSE = [
  "services:",
  "  web:",
  "    image: nginx:1.27",
  "    x-lore:",
  "      routes: ['@']",
  "      port: 80",
  "  db:",
  "    image: postgres:17",
  "    environment:",
  "      POSTGRES_PASSWORD: secret",
  "",
].join("\n");

describe("stacks on machines", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec((a) => a.with(MachineRows));
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const rows = () => alepha.inject(MachineRows);

  const machine = async (
    w: StackWorld,
    options: { apps?: boolean; lend?: boolean } = {},
  ) => {
    const row = await rows().machines.create({
      projectId: w.project.id,
      createdBy: w.user.id,
      slug: `box-${crypto.randomUUID().slice(0, 6)}`,
      config: { apps: { enabled: options.apps ?? true } },
    });
    if (options.lend ?? true) {
      await rows().loans.create({ machineId: row.id, projectId: w.project.id });
    }
    return row;
  };

  const arrange = async (options: { apps?: boolean } = {}) => {
    const w = await stackWorld(alepha);
    const box = await machine(w, options);
    const stacks = alepha.inject(StackController);
    const stack = (
      await stacks.createStack.fetch(
        {
          params: { projectId: w.project.id },
          body: { name: "shop", machineId: box.id },
        },
        { user: w.user },
      )
    ).data;
    const env = await createEnvironment(alepha, w, stack.id, {
      env: "production",
      baseDomain: "shop.example.test",
    });
    const params = {
      projectId: w.project.id,
      stackId: stack.id,
      environmentId: env.id,
    };
    await stacks.uploadStackRevision.fetch(
      {
        params: { projectId: w.project.id, stackId: stack.id },
        body: { file: new File([COMPOSE], "compose.yml") },
      },
      { user: w.user },
    );
    return { w, box, stack, env, params };
  };

  const queued = async (machineId: string) =>
    await rows().commands.findMany({
      where: { machineId: { eq: machineId } },
      orderBy: { column: "createdAt", direction: "asc" },
    });

  it("queues the stack deploy on the machine, and follows its acknowledgement", async ({
    expect,
  }) => {
    const { w, box, params } = await arrange();
    const deployed = (
      await alepha
        .inject(StackDeployController)
        .deployStackEnvironment.fetch({ params, body: {} } as never, {
          user: w.user,
        })
    ).data;
    const [command] = await queued(box.id);
    expect(command.id).toBe(deployed.commandId);
    expect(command.kind).toBe("stack-deploy");
    expect(command.payload).toMatchObject({
      app: "",
      stack: "shop",
      environment: "production",
      baseDomain: "shop.example.test",
    });
    expect((command.payload as any).artifact.sha256).toMatch(/^[0-9a-f]{64}$/);

    await alepha.inject(MachineCommandService).ack(box.id, {
      id: command.id,
      status: "failed",
      reason: "compose up failed",
    } as never);
    const list = (
      await alepha
        .inject(StackDeployController)
        .listStackDeployments.fetch({ params } as never, { user: w.user })
    ).data as any;
    const row = (list.items ?? list)[0];
    expect(row.status).toBe("failed");
  });

  it("sends service verbs, logs and the removal to the machine as <stack>.<service>", async ({
    expect,
  }) => {
    const { w, box, params } = await arrange();
    const api = alepha.inject(StackDeployController);
    await api.deployStackEnvironment.fetch({ params, body: {} } as never, {
      user: w.user,
    });
    // As the machine's success outcome leaves it.
    await w.rows.environments.updateById(params.environmentId, { revision: 1 });
    await api.stackServiceAction.fetch(
      { params: { ...params, service: "db", verb: "restart" } } as never,
      { user: w.user },
    );
    await api.requestStackLogs.fetch(
      { params, body: { service: "web", lines: 50 } } as never,
      { user: w.user },
    );
    const removal = (
      await api.removeStackEnvironment.fetch({ params } as never, {
        user: w.user,
      })
    ).data as { command: { id: string }; host: string };
    expect(removal.host).toBe(box.slug);

    const commands = await queued(box.id);
    expect(commands.map((c) => c.kind)).toEqual([
      "stack-deploy",
      "restart",
      "logs",
      "stack-remove",
    ]);
    expect(commands[1].payload).toMatchObject({
      app: "shop.db",
      environment: "production",
    });
    expect(commands[2].payload).toMatchObject({
      app: "shop.web",
      environment: "production",
      logs: { lines: 50 },
    });
    expect(commands[3].payload).toMatchObject({
      app: "",
      stack: "shop",
      environment: "production",
    });
    const read = (
      await api.getStackRemoval.fetch(
        { params: { ...params, commandId: removal.command.id } } as never,
        { user: w.user },
      )
    ).data as { id: string; kind: string };
    expect(read).toMatchObject({
      id: removal.command.id,
      kind: "stack-remove",
    });
  });

  it("refuses a machine that runs no apps, and one not lent to the project", async ({
    expect,
  }) => {
    const { w, params } = await arrange({ apps: false });
    await expect(
      alepha
        .inject(StackDeployController)
        .deployStackEnvironment.fetch({ params, body: {} } as never, {
          user: w.user,
        }),
    ).rejects.toThrow(/does not run apps/);

    const stranger = await stackWorld(alepha);
    const foreign = await machine(stranger);
    await expect(
      createStack(alepha, w, { name: "other", machineId: foreign.id } as never),
    ).rejects.toThrow();
  });

  it("refuses a second project's stack of the same name on one lent machine", async ({
    expect,
  }) => {
    const { box } = await arrange();
    const borrower = await stackWorld(alepha);
    await rows().loans.create({
      machineId: box.id,
      projectId: borrower.project.id,
    });
    await expect(
      createStack(alepha, borrower, {
        name: "shop",
        machineId: box.id,
      } as never),
    ).rejects.toThrow(/already runs a stack named 'shop'/);
    await expect(
      createStack(alepha, borrower, {
        name: "cart",
        machineId: box.id,
      } as never),
    ).resolves.toBeDefined();
  });

  it("refuses x-lore.tcp on a machine behind a Cloudflare tunnel", async ({
    expect,
  }) => {
    const { w, box, stack, params } = await arrange();
    await rows().machines.updateById(box.id, {
      config: { apps: { enabled: true, ingress: { mode: "cloudflare" } } },
    });
    await alepha.inject(StackController).uploadStackRevision.fetch(
      {
        params: { projectId: w.project.id, stackId: stack.id },
        body: {
          file: new File(
            [
              COMPOSE.replace(
                "    image: postgres:17\n",
                "    image: postgres:17\n    x-lore: { tcp: 5432 }\n",
              ),
            ],
            "compose.yml",
          ),
        },
      },
      { user: w.user },
    );
    await expect(
      alepha
        .inject(StackDeployController)
        .deployStackEnvironment.fetch({ params, body: {} } as never, {
          user: w.user,
        }),
    ).rejects.toThrow(/Cloudflare tunnel only/);
  });

  it("keeps one target: a machine replaces the host, and both at once is refused", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const host = await lentBayHost(w);
    const box = await machine(w);
    const stacks = alepha.inject(StackController);
    const stack = await createStack(alepha, w, {
      name: "shop",
      hostId: host.id,
    });
    const updated = (
      await stacks.updateStack.fetch(
        {
          params: { projectId: w.project.id, stackId: stack.id },
          body: { machineId: box.id },
        },
        { user: w.user },
      )
    ).data;
    expect(updated.machineId).toBe(box.id);
    expect(updated.hostId).toBeUndefined();
    await expect(
      createEnvironment(alepha, w, stack.id, {
        env: "staging",
        hostId: host.id,
        machineId: box.id,
      } as never),
    ).rejects.toThrow(/host or a machine/);
  });
});
