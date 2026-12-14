import { AdminProjectController, ProjectController } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminAuditController, audits } from "alepha/api/audits";
import { AdminUserController, AlephaApiUsers, users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { $role, AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";

class Probe {
  projects = $repository(projects);
  audits = $repository(audits);
  users = $repository(users);
}

class PartialRoles {
  projectReader = $role({
    name: "project-overview-reader",
    permissions: [{ name: "admin:project:read" }],
  });
}

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreCoreApi);
  alepha.inject(PartialRoles);
  const probe = alepha.inject(Probe);
  await alepha.start();

  const dateTime = alepha.inject(DateTimeProvider);
  const now = dateTime.pause();
  const dayMs = 86_400_000;
  const todayUtc = Math.floor(now.valueOf() / dayMs) * dayMs;
  const atUtc = (daysAgo: number, time = "12:00:00.000Z") =>
    `${new Date(todayUtc - daysAgo * dayMs).toISOString().slice(0, 10)}T${time}`;

  const admins = alepha.inject(AdminUserController);
  const projectApi = alepha.inject(ProjectController);
  const adminProjects = alepha.inject(AdminProjectController);
  const fake = alepha.inject(FakeProvider);

  const createUser = async (createdAt: string) => {
    const created = (
      await admins.createUser.fetch(
        {
          body: {
            ...fake.generate(
              z.object({ username: z.string(), email: z.email() }),
            ),
            roles: ["user"],
          },
        },
        { user: adminUser },
      )
    ).data;
    await probe.users.updateById(created.id, { createdAt });
    return { id: created.id, roles: created.roles };
  };

  const createProject = async (
    owner: { id: string; roles: string[] },
    title: string,
    createdAt: string,
    archivedAt?: string,
  ) => {
    const project = (
      await projectApi.createProject.fetch({ body: { title } }, { user: owner })
    ).data;
    await probe.projects.updateById(project.id, {
      createdAt,
      ...(archivedAt ? { archivedAt } : {}),
    });
    return project;
  };

  const insertAudit = async (success: boolean, createdAt: string) => {
    await probe.audits.create({
      type: "auth",
      action: "login",
      severity: success ? "info" : "warning",
      success,
      createdAt,
    });
  };

  return {
    alepha,
    adminProjects,
    atUtc,
    createUser,
    createProject,
    insertAudit,
  };
};

describe("getAdminOverviewStats", () => {
  it("returns projects, users, and failed audits in one action for an admin (#Q4966)", async ({
    expect,
  }) => {
    const ctx = await setup();
    try {
      const owner = await ctx.createUser(ctx.atUtc(2, "10:00:00.000Z"));
      await ctx.createUser(ctx.atUtc(10, "10:00:00.000Z"));

      // Current window (0..6 days ago): 2 created (1 archived), previous window (7..13 days ago): 1 created.
      await ctx.createProject(
        owner,
        "Current Live",
        ctx.atUtc(1, "08:00:00.000Z"),
      );
      await ctx.createProject(
        owner,
        "Current Archived",
        ctx.atUtc(5, "08:00:00.000Z"),
        ctx.atUtc(4, "00:00:00.000Z"),
      );
      await ctx.createProject(
        owner,
        "Previous Live",
        ctx.atUtc(10, "08:00:00.000Z"),
      );

      // Failed audits: 2 in current window, 1 in previous window, 1 success ignored, 1 older ignored.
      await ctx.insertAudit(false, ctx.atUtc(0, "09:00:00.000Z"));
      await ctx.insertAudit(false, ctx.atUtc(6, "00:00:00.000Z"));
      await ctx.insertAudit(true, ctx.atUtc(1, "09:00:00.000Z"));
      await ctx.insertAudit(false, ctx.atUtc(7, "23:59:59.000Z"));
      await ctx.insertAudit(false, ctx.atUtc(20, "12:00:00.000Z"));

      const res = await ctx.adminProjects.getAdminOverviewStats.fetch(
        {},
        { user: adminUser },
      );

      expect(res.data.projects).toEqual({
        total: 2,
        current: 2,
        previous: 1,
      });
      expect(res.data.users).toEqual({
        total: 2,
        connected: 0,
        signups: {
          current: 1,
          previous: 1,
        },
      });
      expect(res.data.failedAudits).toEqual({
        current: 2,
        previous: 1,
      });

      // The tile's link lists the rows it counted (#Q5143): status=failed
      // and its seven UTC days, as the Audit log asks for them.
      const from = ctx.atUtc(6, "00:00:00.000Z");
      const to = ctx.atUtc(0, "23:59:59.999Z");
      const listed = await ctx.alepha
        .inject(AdminAuditController)
        .findAudits.fetch(
          { query: { success: false, from, to, page: 0, size: 25 } },
          { user: adminUser },
        );
      expect(listed.data.page.totalElements).toBe(
        res.data.failedAudits!.current,
      );
      // So do the Projects and Users tiles' links (`?archived=exclude`, and
      // `?filters=none`, every user).
      const projectsListed = await ctx.adminProjects.findProjects.fetch(
        { query: { archived: "exclude", page: 0, size: 25 } },
        { user: adminUser },
      );
      expect(projectsListed.data.page.totalElements).toBe(
        res.data.projects!.total,
      );
      const usersListed = await ctx.alepha
        .inject(AdminUserController)
        .findUsers.fetch({ query: { page: 0, size: 25 } }, { user: adminUser });
      expect(usersListed.data.page.totalElements).toBe(res.data.users!.total);
    } finally {
      await ctx.alepha.stop();
    }
  });

  it("returns only sections the caller has permission to read, and forbids callers with none", async ({
    expect,
  }) => {
    const ctx = await setup();
    try {
      const owner = await ctx.createUser(ctx.atUtc(2, "10:00:00.000Z"));
      await ctx.createProject(owner, "Acme", ctx.atUtc(1, "08:00:00.000Z"));

      const partial = await ctx.adminProjects.getAdminOverviewStats.fetch(
        {},
        {
          user: { id: crypto.randomUUID(), roles: ["project-overview-reader"] },
        },
      );
      expect(partial.data.projects).toEqual({
        total: 1,
        current: 1,
        previous: 0,
      });
      expect(partial.data.users).toBeUndefined();
      expect(partial.data.failedAudits).toBeUndefined();

      await expect(
        ctx.adminProjects.getAdminOverviewStats.fetch({}, { user: owner }),
      ).rejects.toMatchObject({ status: 403 });
    } finally {
      await ctx.alepha.stop();
    }
  });
});
