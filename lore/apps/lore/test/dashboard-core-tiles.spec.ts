import {
  DashboardMetricRegistry,
  ProjectMomentumService,
} from "@lore/core/api";
import {
  type DashboardCardValue,
  DashboardMetricCatalog,
  type Project,
} from "@lore/core/schemas";
import { ReadCounter } from "@lore/core/testing";
import { dashboardFilterFields } from "@lore/core/web";
import { Alepha, AlephaError } from "alepha";
import { audits } from "alepha/api/audits";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestMember,
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class CoreTileRepositories {
  audits = $repository(audits);
}

/**
 * A momentum read that cannot reach the dataset, as on 2026-08-11.
 */
class UnreachableMomentum extends ProjectMomentumService {
  override async read(): Promise<
    Array<{ projectId: number; counts: number[] }>
  > {
    throw new AlephaError("Analytics Engine unavailable (spec)");
  }
}

/**
 * The core tiles of #E77 (#Q2659): activity feed, momentum and a note.
 */
describe("dashboard core tiles", () => {
  let alepha: Alepha;

  afterEach(async () => {
    await alepha.stop();
  });

  const boot = async (failMomentum = false) => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    // Substituted first, before anything injects it.
    if (failMomentum) {
      alepha.with({
        provide: ProjectMomentumService,
        use: UnreachableMomentum,
      });
    }
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    alepha.with(ReadCounter);
    alepha.inject(TestEntityRepositories);
    const repos = alepha.inject(CoreTileRepositories);
    await alepha.start();
    return repos;
  };

  const projectOf = async (
    shape?: Parameters<typeof createTestProject>[1],
  ): Promise<{ project: Project; user: UserAccountToken }> => {
    const project = await createTestProject(alepha, shape);
    await createTestMember(alepha, project, project.createdBy!);
    return { project, user: { id: project.createdBy!, roles: ["user"] } };
  };

  const resolve = async (
    project: Project,
    user: UserAccountToken,
    metric: string,
    filters: Record<string, unknown> = {},
  ): Promise<DashboardCardValue> =>
    (
      await alepha.inject(DashboardMetricRegistry).resolveForProject(
        [
          {
            id: 1,
            metric,
            scope: { kind: "projects", projectIds: [project.id] },
            filters,
            size: 1,
            position: 0,
          },
        ],
        user,
        project,
      )
    )[0]!;

  describe("activityFeed", () => {
    it("lists the window's writes, narrowed to the enabled capabilities", async ({
      expect,
    }) => {
      const repos = await boot();
      const { project, user } = await projectOf({
        capabilities: [{ key: "plan" }],
      });
      const at = alepha.inject(DateTimeProvider).nowISOString();
      for (const [type, description] of [
        ["quest", "accepted a quest"],
        ["folio", "edited a folio"],
      ]) {
        await repos.audits.create({
          scopeType: "project",
          scopeId: String(project.id),
          type: type!,
          action: "update",
          resourceType: type,
          resourceId: "12",
          description,
          userId: user.id,
          createdAt: at,
        });
      }

      const value = await resolve(project, user, "activityFeed");

      // Knowledge is off: its folio row is not this project's activity.
      expect(value.rows?.map((row) => [row.id, row.title])).toEqual([
        ["Q12", "accepted a quest"],
      ]);
      expect(value.rows?.[0]?.activity).toEqual({
        action: "update",
        type: "quest",
        resourceId: "12",
      });
      expect(value.rows?.[0]?.link).toEqual({
        route: "projectQuest",
        params: { projectSlug: project.slug, shortId: "12" },
      });
    });

    it("carries structured activity metadata, repeat count, and resource links without baking server copy (#Q5632)", async ({
      expect,
    }) => {
      const repos = await boot();
      const { project, user } = await projectOf({
        capabilities: [{ key: "plan" }, { key: "remember" }, { key: "ship" }],
      });
      const dt = alepha.inject(DateTimeProvider);
      const base = dt.now();

      await repos.audits.create({
        scopeType: "project",
        scopeId: String(project.id),
        type: "project",
        action: "capability",
        resourceType: "project",
        resourceId: String(project.id),
        description: project.title,
        metadata: { capability: "plan", enabled: true },
        userId: user.id,
        createdAt: base.subtract(4, "minute").toISOString(),
      });
      await repos.audits.create({
        scopeType: "project",
        scopeId: String(project.id),
        type: "quest",
        action: "update",
        resourceType: "quest",
        resourceId: "169",
        description: "Fix auth redirect",
        metadata: { fields: ["objectives"] },
        eventCount: 2,
        userId: user.id,
        createdAt: base.subtract(3, "minute").toISOString(),
      });
      await repos.audits.create({
        scopeType: "project",
        scopeId: String(project.id),
        type: "quest",
        action: "delete",
        resourceType: "quest",
        resourceId: "170",
        description: "Removed quest",
        userId: user.id,
        createdAt: base.subtract(2, "minute").toISOString(),
      });
      await repos.audits.create({
        scopeType: "project",
        scopeId: String(project.id),
        type: "folio",
        action: "update",
        resourceType: "folio",
        resourceId: "7",
        userId: user.id,
        createdAt: base.subtract(1, "minute").toISOString(),
      });

      const value = await resolve(project, user, "activityFeed");
      expect(value.rows).toHaveLength(4);

      const [folioRow, deletedQuestRow, updatedQuestRow, capabilityRow] =
        value.rows!;

      // Missing description stays empty rather than baking `"update folio"` on the server.
      expect(folioRow).toMatchObject({
        id: "F7",
        title: "",
        link: {
          route: "projectFoliosFolio",
          params: { projectSlug: project.slug, shortId: "7" },
        },
        activity: {
          action: "update",
          type: "folio",
          resourceId: "7",
        },
      });

      // Deleted resources carry no dead link.
      expect(deletedQuestRow?.link).toBeUndefined();
      expect(deletedQuestRow?.activity).toEqual({
        action: "delete",
        type: "quest",
        resourceId: "170",
      });

      // Coalesced quest update carries eventCount, metadata, and link.
      expect(updatedQuestRow).toMatchObject({
        id: "Q169",
        title: "Fix auth redirect",
        link: {
          route: "projectQuest",
          params: { projectSlug: project.slug, shortId: "169" },
        },
        activity: {
          action: "update",
          type: "quest",
          resourceId: "169",
          eventCount: 2,
          metadata: { fields: ["objectives"] },
        },
      });

      // Project capability toggle carries structured metadata and no resource link.
      expect(capabilityRow?.link).toBeUndefined();
      expect(capabilityRow?.activity).toEqual({
        action: "capability",
        type: "project",
        resourceId: String(project.id),
        metadata: { capability: "plan", enabled: true },
      });
    });

    it("is empty with nothing in the window", async ({ expect }) => {
      await boot();
      const { project, user } = await projectOf();

      expect((await resolve(project, user, "activityFeed")).empty).toBe(
        "noActivity",
      );
    });
  });

  describe("momentum", () => {
    it("fails rather than drawing quiet days when the read fails", async ({
      expect,
    }) => {
      await boot(true);
      const { project, user } = await projectOf();

      const value = await resolve(project, user, "momentum");

      expect(value.ok).toBe(false);
      expect(value.series).toBeUndefined();
    });

    it("answers noActivity, not a chart of zeros, for a quiet window", async ({
      expect,
    }) => {
      await boot();
      const { project, user } = await projectOf();

      const value = await resolve(project, user, "momentum");

      expect(value.ok).toBe(true);
      expect(value.empty).toBe("noActivity");
    });
  });

  describe("the Activity link (#Q4413)", () => {
    for (const metric of ["activityFeed", "momentum"]) {
      it(`links ${metric} to the Activity page only while the project's Activity switch is on`, async ({
        expect,
      }) => {
        await boot();
        const on = await projectOf({
          capabilities: [{ key: "plan" }, { key: "activity" }],
        });
        const off = await projectOf({ capabilities: [{ key: "plan" }] });

        expect((await resolve(on.project, on.user, metric)).link).toEqual({
          route: "projectActivity",
          params: { projectSlug: on.project.slug },
        });
        expect(
          (await resolve(off.project, off.user, metric)).link,
        ).toBeUndefined();
      });
    }
  });

  describe("note", () => {
    it("is empty while blank, and offers a markdown text field", async ({
      expect,
    }) => {
      await boot();
      const { project, user } = await projectOf();
      const catalog = alepha.inject(DashboardMetricCatalog);

      expect((await resolve(project, user, "note")).empty).toBe("noData");
      expect(
        (await resolve(project, user, "note", { markdown: "Read **me**" }))
          .empty,
      ).toBeUndefined();
      expect(
        dashboardFilterFields(catalog.get("note").filters).map((field) => [
          field.name,
          field.text,
        ]),
      ).toEqual([["markdown", true]]);
    });
  });
});
