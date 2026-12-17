import {
  AdminMachineController,
  ProjectController,
  ProjectMachineController,
} from "@lore/core/api";
import { Alepha, RuntimeViolationRecorder, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

/**
 * Guards `AdminMachineController.findMachines` (`GET /api/admin/machines`)
 * against full-table `db.unbounded-read` and verifies pagination + search
 * (#Q5519).
 */
describe("AdminMachineController.findMachines (#Q5519)", () => {
  let alepha: Alepha;
  let violations: RuntimeViolationRecorder;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(LoreCoreApi);
    violations = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("paginates and searches GET /api/admin/machines without tripping db.unbounded-read", async ({
    expect,
  }) => {
    const users = alepha.inject(AdminUserController);
    const projects = alepha.inject(ProjectController);
    const projectMachines = alepha.inject(ProjectMachineController);
    const adminMachines = alepha.inject(AdminMachineController);
    const fake = alepha.inject(FakeProvider);

    const created = await users.createUser.fetch(
      { body: { ...fake.generate(userDataSchema), roles: ["user"] } },
      { user: adminUser },
    );
    const owner = { id: created.data.id, roles: created.data.roles };
    const project = await projects.createProject.fetch(
      { body: { title: "Fleet" } },
      { user: owner },
    );

    await projectMachines.createMachine.fetch(
      {
        params: { projectId: project.data.id },
        body: { slug: "alpha-vps", label: "Paris primary" },
      },
      { user: owner },
    );
    await projectMachines.createMachine.fetch(
      {
        params: { projectId: project.data.id },
        body: { slug: "beta-vps", label: "Frankfurt worker" },
      },
      { user: owner },
    );
    await projectMachines.createMachine.fetch(
      {
        params: { projectId: project.data.id },
        body: { slug: "gamma-vps", label: "Tokyo runner" },
      },
      { user: owner },
    );

    violations.clear();

    const firstPage = await adminMachines.findMachines.fetch(
      { query: { page: 0, size: 2, sort: "slug" } },
      { user: adminUser },
    );
    expect(firstPage.data.content.map((m) => m.slug)).toEqual([
      "alpha-vps",
      "beta-vps",
    ]);
    expect(firstPage.data.page.totalElements).toBe(3);

    const bySlug = await adminMachines.findMachines.fetch(
      { query: { search: "gamma" } },
      { user: adminUser },
    );
    expect(bySlug.data.content.map((m) => m.slug)).toEqual(["gamma-vps"]);

    const byLabel = await adminMachines.findMachines.fetch(
      { query: { search: "Frankfurt" } },
      { user: adminUser },
    );
    expect(byLabel.data.content.map((m) => m.slug)).toEqual(["beta-vps"]);

    violations.expectNone("db.unbounded-read");
  });
});
