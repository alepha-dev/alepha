import { MachineConsoleService, ProjectController } from "@lore/core/api";
import type { Alepha } from "alepha";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  bootStackSpec,
  createEnvironment,
  createInstance,
  createStack,
  lentMachine,
  type StackWorld,
  stackWorld,
} from "./support/stackWorld.ts";

/**
 * What Ship tells core's `MachineUsageRegistry` (#E205, #Q4968): the copies
 * and stacks that name a machine, which hold its delete and the end of a
 * loan, and the grace windows that name it by slug, which follow a rename.
 */
describe("what Ship keeps on a machine", () => {
  let alepha: Alepha;
  let machines: MachineConsoleService;

  beforeEach(async () => {
    alepha = await bootStackSpec();
    machines = alepha.inject(MachineConsoleService);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /** A machine homed in one project and lent to another. */
  const borrowed = async () => {
    const home = await stackWorld(alepha);
    const borrower = await stackWorld(alepha);
    const machine = await lentMachine(home);
    await borrower.rows.loans.create({
      machineId: machine.id,
      projectId: borrower.project.id,
    });
    return { home, borrower, machine };
  };

  /** An app copy of the world's project pointed at the machine. */
  const copyOn = async (w: StackWorld, machineId: string) => {
    const instance = await createInstance(alepha, w, "acme", "production");
    await w.rows.instances.updateById(instance.id, { machineId });
    return instance;
  };

  const loanedTo = async (w: StackWorld, machineId: string) =>
    (
      await w.rows.loans.findMany({
        where: { machineId: { eq: machineId } },
      })
    ).map((loan) => loan.projectId);

  it("keeps the loan while a copy, a stack or an environment of the borrower names it", async ({
    expect,
  }) => {
    const { home, borrower, machine } = await borrowed();
    const instance = await copyOn(borrower, machine.id);
    const stack = await createStack(alepha, borrower, {
      name: "crm",
      machineId: machine.id,
    });
    const environment = await createEnvironment(alepha, borrower, stack.id, {
      env: "staging",
      machineId: machine.id,
    });

    await expect(machines.unlend(machine, borrower.project.id)).rejects.toThrow(
      /still in use by that project: app acme\/production, stack crm, stack crm\/staging\./,
    );
    await expect(machines.delete(machine)).rejects.toThrow(
      /still in use: .*app acme\/production/,
    );

    await borrower.rows.instances.updateById(instance.id, {
      machineId: null,
    } as never);
    await borrower.rows.stacks.updateById(stack.id, {
      machineId: null,
    } as never);
    await borrower.rows.environments.updateById(environment.id, {
      machineId: null,
    } as never);

    await machines.unlend(machine, borrower.project.id);
    expect(await loanedTo(borrower, machine.id)).toEqual([home.project.id]);
  });

  it("counts only the borrower's rows for its loan, and every project's for a delete", async ({
    expect,
  }) => {
    const { home, borrower, machine } = await borrowed();
    await copyOn(home, machine.id);

    await machines.unlend(machine, borrower.project.id);
    await expect(machines.delete(machine)).rejects.toThrow(
      /still in use: app acme\/production\./,
    );
  });

  it("does not count the copies of a deleted project", async ({ expect }) => {
    const { borrower, machine } = await borrowed();
    await copyOn(borrower, machine.id);
    await expect(machines.delete(machine)).rejects.toThrow(/still in use/);

    await alepha
      .inject(ProjectController)
      .deleteProjectById.fetch(
        { params: { id: borrower.project.id } },
        { user: borrower.user },
      );

    await expect(machines.delete(machine)).resolves.toBeUndefined();
  });

  it("moves a grace window with a rename, in the projects the machine serves only", async ({
    expect,
  }) => {
    const { home, borrower, machine } = await borrowed();
    const other = await stackWorld(alepha);
    const now = new Date().toISOString();
    const watch = (w: StackWorld) =>
      w.rows.monitors.create({
        projectId: w.project.id,
        name: "api",
        kind: "http",
        target: "https://api.example.app",
        statusSince: now,
        nextCheckAt: now,
        graceHost: machine.slug,
        graceUnit: "api.service",
      });
    const atHome = await watch(home);
    const borrowing = await watch(borrower);
    const elsewhere = await watch(other);

    await machines.update(machine, { slug: "vps-renamed" });

    const graceOf = async (id: string) =>
      (await home.rows.monitors.getById(id)).graceHost;
    expect(await graceOf(atHome.id)).toBe("vps-renamed");
    expect(await graceOf(borrowing.id)).toBe("vps-renamed");
    expect(await graceOf(elsewhere.id)).toBe(machine.slug);
  });
});
