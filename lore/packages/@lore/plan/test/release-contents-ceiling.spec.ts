import { ProjectController, ProjectSecurityService } from "@lore/core/api";
import { projectCapabilities, projects } from "@lore/core/schemas";
import { Alepha, AlephaError } from "alepha";
import { organizationMembers, organizations } from "alepha/api/organizations";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import {
  $repository,
  AlephaOrm,
  DatabaseProvider,
  NodeSqliteProvider,
} from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, it } from "vitest";

import {
  AreaService,
  LorePlanApi,
  OpenQuestScope,
  ReleaseContentService,
  ReleaseController,
} from "../src/api/index.ts";
import { areas, epics, quests, releases } from "../src/schemas/index.ts";

/**
 * SQLite refusing any statement that binds more than 100 values, as Cloudflare
 * D1 does: in-memory SQLite's own ceiling is far above it, so without this a
 * 101-parameter statement runs here and fails only in production (#Q4941).
 */
class D1CeilingProvider extends NodeSqliteProvider {
  public override readonly maxBoundParameters = 100;

  protected override initDrizzle(): void {
    const database = this.sqlite as unknown as {
      prepare: (text: string) => unknown;
    };
    const prepare = database.prepare.bind(database);
    database.prepare = (text: string) => {
      const bound = text.split("?").length - 1;
      if (bound > this.maxBoundParameters) {
        throw new AlephaError(`too many SQL variables (${bound})`);
      }
      return prepare(text);
    };
    super.initDrizzle();
  }
}

class SeedProbe {
  organizations = $repository(organizations);
  projects = $repository(projects);
  members = $repository(organizationMembers);
  capabilities = $repository(projectCapabilities);
  releases = $repository(releases);
  epics = $repository(epics);
  quests = $repository(quests);
  areas = $repository(areas);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with({ provide: DatabaseProvider, use: D1CeilingProvider });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LorePlanApi);

  const probe = alepha.inject(SeedProbe);
  const contents = alepha.inject(ReleaseContentService);
  const releaseApi = alepha.inject(ReleaseController);
  const projectApi = alepha.inject(ProjectController);
  const projectSecurity = alepha.inject(ProjectSecurityService);
  const areaService = alepha.inject(AreaService);
  const openQuests = alepha.inject(OpenQuestScope);
  const users = alepha.inject(UserService);

  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const user = { id: owner.id, roles: ["user"] };
  const project = (
    await projectApi.createProject.fetch(
      { body: { title: "Ceiling" } },
      { user },
    )
  ).data;

  return {
    alepha,
    probe,
    contents,
    releaseApi,
    projectApi,
    projectSecurity,
    areaService,
    openQuests,
    user,
    project,
  };
};

/**
 * The Postgres lane runs this file against Postgres, where the SQLite
 * stand-in for D1 refuses the lane's DATABASE_URL (#Q4829).
 */
const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

describe.skipIf(onPostgres)(
  "ReleaseContentService and /:projectSlug loader under D1's 100-variable ceiling (#Q4941)",
  () => {
    it("reads contentsOf, contentsOfMany, and getReleases with >100 attached epics", async ({
      expect,
    }) => {
      const ctx = await setup();
      try {
        const mainRelease = await ctx.probe.releases.create({
          projectId: ctx.project.id,
          number: 1,
          tag: "1.0.0",
          title: "1.0.0",
        });
        const nextRelease = await ctx.probe.releases.create({
          projectId: ctx.project.id,
          number: 2,
          tag: "2.0.0",
          title: "2.0.0",
        });

        const epicCount = 105;
        const createdEpics = [];
        for (let i = 1; i <= epicCount; i++) {
          createdEpics.push(
            await ctx.probe.epics.create({
              projectId: ctx.project.id,
              number: i,
              title: `Epic ${i}`,
              releaseId: mainRelease.id,
            }),
          );
        }

        // Put quests on the first epic (chunk 1) and the last epic (chunk 2),
        // plus a direct loose quest, a shelved epic quest, and a cross-release
        // quest overriding its epic's release.
        const firstEpicQuest = await ctx.probe.quests.create({
          projectId: ctx.project.id,
          shortId: 1,
          title: "First chunk epic quest",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "core",
          priority: "medium",
          epicId: createdEpics[0].id,
          completedAt: "2026-01-01T00:00:00.000Z",
        });
        const lastEpicQuest = await ctx.probe.quests.create({
          projectId: ctx.project.id,
          shortId: 2,
          title: "Second chunk epic quest",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "core",
          priority: "medium",
          epicId: createdEpics[epicCount - 1].id,
          acceptedAt: "2026-01-01T00:00:00.000Z",
        });
        const shelvedEpicQuest = await ctx.probe.quests.create({
          projectId: ctx.project.id,
          shortId: 3,
          title: "Shelved in second chunk",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "core",
          priority: "low",
          epicId: createdEpics[epicCount - 1].id,
          shelvedAt: "2026-01-01T00:00:00.000Z",
        });
        const looseQuest = await ctx.probe.quests.create({
          projectId: ctx.project.id,
          shortId: 4,
          title: "Direct loose quest",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "core",
          priority: "high",
          releaseId: mainRelease.id,
        });
        const crossReleaseQuest = await ctx.probe.quests.create({
          projectId: ctx.project.id,
          shortId: 5,
          title: "Explicitly moved to 2.0.0",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "core",
          priority: "medium",
          epicId: createdEpics[epicCount - 1].id,
          releaseId: nextRelease.id,
        });

        const single = await ctx.contents.contentsOf(mainRelease);
        expect(single.epics).toHaveLength(epicCount);
        expect(single.epics[0].number).toBe(1);
        expect(single.epics[epicCount - 1].number).toBe(epicCount);
        expect(single.quests.map((q) => q.id).sort((a, b) => a - b)).toEqual(
          [firstEpicQuest.id, lastEpicQuest.id, looseQuest.id].sort(
            (a, b) => a - b,
          ),
        );
        expect(single.looseQuests.map((q) => q.id)).toEqual([looseQuest.id]);
        expect(single.shelvedQuests.map((q) => q.id)).toEqual([
          shelvedEpicQuest.id,
        ]);

        const many = await ctx.contents.contentsOfMany(ctx.project.id, [
          mainRelease,
          nextRelease,
        ]);
        const mainMany = many.get(mainRelease.id)!;
        const nextMany = many.get(nextRelease.id)!;
        expect(mainMany.epics).toHaveLength(epicCount);
        expect(mainMany.quests.map((q) => q.id).sort((a, b) => a - b)).toEqual(
          single.quests.map((q) => q.id).sort((a, b) => a - b),
        );
        expect(mainMany.looseQuests.map((q) => q.id)).toEqual([looseQuest.id]);
        expect(mainMany.shelvedQuests.map((q) => q.id)).toEqual([
          shelvedEpicQuest.id,
        ]);
        expect(nextMany.quests.map((q) => q.id)).toEqual([
          crossReleaseQuest.id,
        ]);
        expect(nextMany.looseQuests.map((q) => q.id)).toEqual([
          crossReleaseQuest.id,
        ]);

        const listed = (
          await ctx.releaseApi.getReleases.fetch(
            { params: { projectId: ctx.project.id } },
            { user: ctx.user },
          )
        ).data;
        const byTag = new Map(listed.map((r) => [r.tag, r]));
        expect(byTag.get("1.0.0")?.progress).toEqual({
          completed: 1,
          inProgress: 1,
          shelved: 1,
          total: 3,
        });
        expect(byTag.get("2.0.0")?.progress).toEqual({
          completed: 0,
          inProgress: 0,
          shelved: 0,
          total: 1,
        });
      } finally {
        await ctx.alepha.stop();
      }
    }, 60_000);

    it("reads contentsOfMany and getReleases with >100 open releases", async ({
      expect,
    }) => {
      const ctx = await setup();
      try {
        const releaseCount = 105;
        const createdReleases = [];
        for (let i = 1; i <= releaseCount; i++) {
          createdReleases.push(
            await ctx.probe.releases.create({
              projectId: ctx.project.id,
              number: i,
              tag: `0.${i}.0`,
              title: `0.${i}.0`,
            }),
          );
        }

        // Attach an epic and quest to the first release (chunk 1) and the last
        // release (chunk 2) so both batches carry data.
        const firstEpic = await ctx.probe.epics.create({
          projectId: ctx.project.id,
          number: 1,
          title: "First release epic",
          releaseId: createdReleases[0].id,
        });
        const lastEpic = await ctx.probe.epics.create({
          projectId: ctx.project.id,
          number: 2,
          title: "Last release epic",
          releaseId: createdReleases[releaseCount - 1].id,
        });
        await ctx.probe.quests.create({
          projectId: ctx.project.id,
          shortId: 1,
          title: "In first release epic",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "core",
          priority: "medium",
          epicId: firstEpic.id,
          completedAt: "2026-01-01T00:00:00.000Z",
        });
        await ctx.probe.quests.create({
          projectId: ctx.project.id,
          shortId: 2,
          title: "Direct in last release",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "core",
          priority: "medium",
          releaseId: createdReleases[releaseCount - 1].id,
        });
        await ctx.probe.quests.create({
          projectId: ctx.project.id,
          shortId: 3,
          title: "In last release epic",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "core",
          priority: "medium",
          epicId: lastEpic.id,
          acceptedAt: "2026-01-01T00:00:00.000Z",
        });

        const many = await ctx.contents.contentsOfMany(
          ctx.project.id,
          createdReleases,
        );
        expect(many.size).toBe(releaseCount);
        expect(many.get(createdReleases[0].id)?.quests).toHaveLength(1);
        expect(
          many.get(createdReleases[releaseCount - 1].id)?.quests,
        ).toHaveLength(2);

        const listed = (
          await ctx.releaseApi.getReleases.fetch(
            { params: { projectId: ctx.project.id } },
            { user: ctx.user },
          )
        ).data;
        expect(listed).toHaveLength(releaseCount);
        const byTag = new Map(listed.map((r) => [r.tag, r]));
        expect(byTag.get("0.1.0")?.progress).toEqual({
          completed: 1,
          inProgress: 0,
          shelved: 0,
          total: 1,
        });
        expect(byTag.get(`0.${releaseCount}.0`)?.progress).toEqual({
          completed: 0,
          inProgress: 1,
          shelved: 0,
          total: 2,
        });
      } finally {
        await ctx.alepha.stop();
      }
    }, 60_000);

    it("chunks getHomeOverview helpers past 100 projects under D1's ceiling", async ({
      expect,
    }) => {
      const ctx = await setup();
      try {
        const extraProjects = [];
        for (let i = 1; i <= 104; i++) {
          const org = await ctx.probe.organizations.create({
            name: `Org Ceiling ${i}`,
          });
          const created = await ctx.probe.projects.create({
            title: `Project ${i}`,
            slug: `project-ceiling-${i}`,
            organizationId: org.id,
            createdBy: ctx.user.id,
          });
          await ctx.probe.members.create({
            organizationId: org.id,
            userId: ctx.user.id,
            rank: "owner",
          });
          extraProjects.push(created);
        }

        const allProjects = [ctx.project, ...extraProjects];
        const allIds = allProjects.map((p) => p.id);
        expect(allIds.length).toBeGreaterThan(100);

        const lastProject = extraProjects[extraProjects.length - 1];
        await ctx.probe.capabilities.create({
          projectId: lastProject.id,
          key: "plan",
          options: {},
          enabledAt: "2026-01-01T00:00:00.000Z",
        });
        await ctx.probe.areas.create({
          projectId: lastProject.id,
          name: "tail-area",
        });
        await ctx.probe.quests.create({
          projectId: lastProject.id,
          shortId: 1,
          title: "Tail open quest",
          description: "",
          history: [],
          createdBy: ctx.user.id,
          area: "tail-area",
          priority: "medium",
        });

        const [ownedIds, capabilityRows, areaCounts, openCounts, overview] =
          await Promise.all([
            ctx.projectSecurity.ownedProjectIds(ctx.user.id),
            ctx.projectSecurity.capabilityRowsForProjects(allIds),
            ctx.areaService.countByProjectIds(allIds),
            ctx.openQuests.countByProject(allIds),
            ctx.projectApi.getHomeOverview.fetch({}, { user: ctx.user }),
          ]);

        expect(ownedIds.size).toBe(allIds.length);
        expect(ownedIds.has(lastProject.id)).toBe(true);
        expect(capabilityRows.get(lastProject.id)?.map((r) => r.key)).toEqual([
          "plan",
        ]);
        expect(areaCounts.get(lastProject.id)).toBe(1);
        expect(openCounts.get(lastProject.id)).toBe(1);
        expect(overview.data.projects).toHaveLength(allIds.length);
        const lastOverview = overview.data.projects.find(
          (p) => p.id === lastProject.id,
        );
        expect(lastOverview?.owner).toBe(true);
        expect(lastOverview?.areaCount).toBe(1);
        expect(lastOverview?.openQuestCount).toBe(1);
        expect(lastOverview?.capabilities.map((c) => c.key)).toEqual(["plan"]);
      } finally {
        await ctx.alepha.stop();
      }
    }, 60_000);
  },
);
