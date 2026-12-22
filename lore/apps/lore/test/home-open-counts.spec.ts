import { HomeController, ProjectController } from "@lore/core/api";
import { epics, feedback } from "@lore/plan/schemas";
import { projectErrors } from "@lore/ship/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * Home's Open column beyond quests: draft epics, open errors and pending
 * feedback per project, read by `HomeController.openCounts` in one raw
 * statement.
 *
 * Raw SQL skips what the repositories do on their own, the soft delete
 * above all, so every filter the sidebar badges apply is exercised here
 * against a real database: the status, `deletedAt`, and the project.
 */
class Probe {
  epics = $repository(epics);
  projectErrors = $repository(projectErrors);
  feedback = $repository(feedback);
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
  bootLore(alepha);
  // Before `start`: the container locks on start.
  const probe = alepha.inject(Probe);
  await alepha.start();

  const admins = alepha.inject(AdminUserController);
  const projectApi = alepha.inject(ProjectController);
  const homeApi = alepha.inject(HomeController);
  const fake = alepha.inject(FakeProvider);

  const created = await admins.createUser.fetch(
    {
      body: {
        ...fake.generate(z.object({ username: z.string(), email: z.email() })),
        roles: ["user"],
      },
    },
    { user: adminUser },
  );
  const user = { id: created.data.id, roles: created.data.roles };

  const create = async (title: string) =>
    (
      await projectApi.createProject.fetch(
        { body: { title } },
        {
          user,
        },
      )
    ).data;

  let sequence = 0;
  const epic = (projectId: number, status: string) =>
    probe.epics.create({
      projectId,
      number: ++sequence,
      title: `Epic ${sequence}`,
      status: status as never,
    });
  const projectError = (projectId: number, status: string) =>
    probe.projectErrors.create({
      projectId,
      fingerprint: `fp-${++sequence}`,
      name: "TypeError",
      message: "x is undefined",
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      status,
    });
  const request = (projectId: number, status: string) =>
    probe.feedback.create({
      projectId,
      shortId: ++sequence,
      title: "Please add dark mode",
      description: "",
      status: status as never,
    });

  const openCounts = async () => {
    const board = (await homeApi.getHomeBoard.fetch({}, { user })).data;
    return new Map(board.openCounts.map((entry) => [entry.projectId, entry]));
  };

  return { alepha, probe, create, epic, projectError, request, openCounts };
};

describe("Home's open counts", () => {
  it("counts what each sidebar badge counts, per project", async ({
    expect,
  }) => {
    const ctx = await setup();
    const busy = await ctx.create("Busy");
    const other = await ctx.create("Other");

    // Epics: drafts only. A ready epic's quests are in the quest count.
    await ctx.epic(busy.id, "draft");
    await ctx.epic(busy.id, "draft");
    await ctx.epic(busy.id, "ready");
    // Errors: open only.
    await ctx.projectError(busy.id, "open");
    await ctx.projectError(busy.id, "resolved");
    // Feedback: pending only.
    await ctx.request(busy.id, "pending");
    await ctx.request(busy.id, "accepted");
    // Another project's rows stay with it.
    await ctx.epic(other.id, "draft");

    const counts = await ctx.openCounts();
    expect(counts.get(busy.id)).toEqual({
      projectId: busy.id,
      runningJobs: 0,
      epics: 2,
      projectErrors: 1,
      feedback: 1,
    });
    expect(counts.get(other.id)).toEqual({
      projectId: other.id,
      runningJobs: 0,
      epics: 1,
      projectErrors: 0,
      feedback: 0,
    });

    await ctx.alepha.stop();
  });

  it("leaves soft-deleted epics and feedback out", async ({ expect }) => {
    // The repositories filter `deletedAt` on their own; raw SQL does not, so
    // the statement has to, and this is where forgetting it would show.
    const ctx = await setup();
    const project = await ctx.create("Tidy");
    const gone = await ctx.epic(project.id, "draft");
    const withdrawn = await ctx.request(project.id, "pending");
    await ctx.probe.epics.deleteById(gone.id);
    await ctx.probe.feedback.deleteById(withdrawn.id);

    const counts = await ctx.openCounts();
    expect(counts.get(project.id)).toEqual({
      projectId: project.id,
      runningJobs: 0,
      epics: 0,
      projectErrors: 0,
      feedback: 0,
    });

    await ctx.alepha.stop();
  });
});
