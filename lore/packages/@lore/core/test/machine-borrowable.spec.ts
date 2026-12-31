import { ProjectController, ProjectMachineController } from "@lore/core/api";
import { ReadCounter } from "@lore/core/testing";
import { Alepha, z } from "alepha";
import { MemberService } from "alepha/api/organizations";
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
 * Verifies `ProjectMachineController.listBorrowableMachines`
 * (`GET /projects/:projectId/machines/borrowable`, #Q5656):
 * - lists machines owned by other projects where the caller has `machine:lend`
 *   on both sides and excludes machines already attached to the target project;
 * - hides machines from projects where the caller lacks `machine:lend`;
 * - refuses callers lacking `machine:lend` on the target borrower project.
 */
describe("ProjectMachineController.listBorrowableMachines (#Q5656)", () => {
  let alepha: Alepha;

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
    alepha.with(ReadCounter);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("lists only machines from other projects where caller holds machine:lend and excludes already attached machines", async ({
    expect,
  }) => {
    const users = alepha.inject(AdminUserController);
    const projects = alepha.inject(ProjectController);
    const projectMachines = alepha.inject(ProjectMachineController);
    const orgMembers = alepha.inject(MemberService);
    const fake = alepha.inject(FakeProvider);

    const ownerRow = await users.createUser.fetch(
      { body: { ...fake.generate(userDataSchema), roles: ["user"] } },
      { user: adminUser },
    );
    const otherOwnerRow = await users.createUser.fetch(
      { body: { ...fake.generate(userDataSchema), roles: ["user"] } },
      { user: adminUser },
    );
    const memberRow = await users.createUser.fetch(
      { body: { ...fake.generate(userDataSchema), roles: ["user"] } },
      { user: adminUser },
    );

    const owner = { id: ownerRow.data.id, roles: ownerRow.data.roles };
    const otherOwner = {
      id: otherOwnerRow.data.id,
      roles: otherOwnerRow.data.roles,
    };
    const plainMember = { id: memberRow.data.id, roles: memberRow.data.roles };

    const target = await projects.createProject.fetch(
      { body: { title: "Target" } },
      { user: owner },
    );
    const homeAllowed = await projects.createProject.fetch(
      { body: { title: "Infra" } },
      { user: owner },
    );
    const homeMemberOnly = await projects.createProject.fetch(
      { body: { title: "Restricted" } },
      { user: otherOwner },
    );

    // Add `owner` to `Restricted` as a plain Member (no `machine:lend`).
    await orgMembers.add(
      homeMemberOnly.data.organizationId!,
      owner.id,
      "member",
      otherOwner,
    );

    // Add `plainMember` to `Target` as a plain Member (no `machine:lend`).
    await orgMembers.add(
      target.data.organizationId!,
      plainMember.id,
      "member",
      owner,
    );

    // Create machines:
    // 1. Owned by Target itself -> never borrowable into Target.
    await projectMachines.createMachine.fetch(
      {
        params: { projectId: target.data.id },
        body: { slug: "target-own" },
      },
      { user: owner },
    );
    // 2. Owned by Infra (owner has machine:lend) -> borrowable.
    const borrowableMinted = await projectMachines.createMachine.fetch(
      {
        params: { projectId: homeAllowed.data.id },
        body: { slug: "infra-paris", label: "Paris primary" },
      },
      { user: owner },
    );
    // 3. Owned by Infra but already lent to Target -> excluded.
    const alreadyLent = await projectMachines.createMachine.fetch(
      {
        params: { projectId: homeAllowed.data.id },
        body: { slug: "infra-already-lent" },
      },
      { user: owner },
    );
    await projectMachines.lendMachine.fetch(
      {
        params: {
          projectId: homeAllowed.data.id,
          machine: alreadyLent.data.machine.id,
        },
        body: { projectId: target.data.id },
      },
      { user: owner },
    );
    // 4. Owned by Restricted (owner is only Member there) -> excluded.
    await projectMachines.createMachine.fetch(
      {
        params: { projectId: homeMemberOnly.data.id },
        body: { slug: "restricted-box" },
      },
      { user: otherOwner },
    );

    // Caller without `machine:lend` on target receives 403.
    await expect(
      projectMachines.listBorrowableMachines.fetch(
        { params: { projectId: target.data.id } },
        { user: plainMember },
      ),
    ).rejects.toThrow();

    // Owner sees only `infra-paris` with rich home project metadata.
    const res = await projectMachines.listBorrowableMachines.fetch(
      { params: { projectId: target.data.id } },
      { user: owner },
    );
    expect(res.data.items).toHaveLength(1);
    expect(res.data.items[0]).toMatchObject({
      id: borrowableMinted.data.machine.id,
      slug: "infra-paris",
      label: "Paris primary",
      homeProjectId: homeAllowed.data.id,
      homeProjectSlug: homeAllowed.data.slug,
      homeProjectTitle: "Infra",
      online: false,
      enrolled: false,
    });

    // Lending `infra-paris` attaches it and removes it from borrowable list.
    await projectMachines.lendMachine.fetch(
      {
        params: {
          projectId: homeAllowed.data.id,
          machine: borrowableMinted.data.machine.id,
        },
        body: { projectId: target.data.id },
      },
      { user: owner },
    );
    const after = await projectMachines.listBorrowableMachines.fetch(
      { params: { projectId: target.data.id } },
      { user: owner },
    );
    expect(after.data.items).toHaveLength(0);
  });

  it("reads the memberships and ranks of many projects in a fixed number of queries (#Q6747)", async ({
    expect,
  }) => {
    const users = alepha.inject(AdminUserController);
    const projects = alepha.inject(ProjectController);
    const projectMachines = alepha.inject(ProjectMachineController);
    const orgMembers = alepha.inject(MemberService);
    const reads = alepha.inject(ReadCounter);
    const fake = alepha.inject(FakeProvider);
    const person = async () => {
      const row = await users.createUser.fetch(
        { body: { ...fake.generate(userDataSchema), roles: ["user"] } },
        { user: adminUser },
      );
      return { id: row.data.id, roles: row.data.roles };
    };
    const owner = await person();
    const otherOwner = await person();
    const target = await projects.createProject.fetch(
      { body: { title: "Target" } },
      { user: owner },
    );
    const addHome = async (index: number) => {
      // Every third home is somebody else's, where `owner` is a plain Member.
      const mine = index % 3 !== 0;
      const holder = mine ? owner : otherOwner;
      const home = await projects.createProject.fetch(
        { body: { title: `Home ${index}` } },
        { user: holder },
      );
      if (!mine) {
        await orgMembers.add(
          home.data.organizationId!,
          owner.id,
          "member",
          otherOwner,
        );
      }
      const minted = await projectMachines.createMachine.fetch(
        {
          params: { projectId: home.data.id },
          body: { slug: `box-${index}` },
        },
        { user: holder },
      );
      return { mine, projectId: home.data.id, id: minted.data.machine.id };
    };
    const borrowable = () =>
      projectMachines.listBorrowableMachines.fetch(
        { params: { projectId: target.data.id } },
        { user: owner },
      );
    const list = () =>
      projectMachines.listMachines.fetch(
        { params: { projectId: target.data.id } },
        { user: owner },
      );
    const measured = async <T>(call: () => Promise<T>) => {
      reads.reset();
      const result = await call();
      return { result, tables: new Map(reads.byTable) };
    };

    const homes = [await addHome(1), await addHome(2), await addHome(3)];
    const few = await measured(borrowable);
    for (let index = 4; index <= 15; index++) homes.push(await addHome(index));
    const many = await measured(borrowable);

    // Only the homes where the caller holds `machine:lend`.
    const mine = homes.filter((home) => home.mine);
    expect(few.result.data.items).toHaveLength(2);
    expect(many.result.data.items.map((item) => item.id).sort()).toEqual(
      mine.map((home) => home.id).sort(),
    );
    expect(few.tables.get("organization_members")).toBeGreaterThan(0);
    expect(many.tables).toEqual(few.tables);

    // The machines page reads who may see each home the same way.
    const lend = (home: { projectId: number; id: string }) =>
      projectMachines.lendMachine.fetch(
        {
          params: { projectId: home.projectId, machine: home.id },
          body: { projectId: target.data.id },
        },
        { user: owner },
      );
    await lend(mine[0]);
    await lend(mine[1]);
    const short = await measured(list);
    for (const home of mine.slice(2)) await lend(home);
    const long = await measured(list);
    expect(long.result.data.items).toHaveLength(mine.length);
    expect(long.result.data.items[0].projectIds).toHaveLength(2);
    for (const table of [
      "projects",
      "organization_members",
      "organization_ranks",
    ]) {
      expect([table, long.tables.get(table) ?? 0]).toEqual([
        table,
        short.tables.get(table) ?? 0,
      ]);
    }
  });
});
