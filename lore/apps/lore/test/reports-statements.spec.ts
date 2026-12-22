import { ProjectCapabilityController, ProjectController } from "@lore/core/api";
import { hostJobs } from "@lore/core/schemas";
import { createPresetRanks } from "@lore/core/testing";
import { feedback, quests } from "@lore/plan/schemas";
import { appInstances, deployments, projectErrors } from "@lore/ship/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm, OrmRuntimeRules } from "alepha/orm";
import {
  AlephaSecurity,
  JwtProvider,
  SecurityProvider,
  type UserAccountToken,
} from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";
import { StatementCounter } from "./fixtures/StatementCounter.ts";

class Repos {
  quests = $repository(quests);
  feedback = $repository(feedback);
  errors = $repository(projectErrors);
  instances = $repository(appInstances);
  deployments = $repository(deployments);
  jobs = $repository(hostJobs);
}

/**
 * How many statements the server runs for a Reports page, the project
 * layout's loaders included (#Q5954): `db.too-many-queries` stops at 60, and
 * the pages passed it in production.
 *
 * The project is as large as a busy one's two months, since the reports read
 * their rows a page of 1,000 at a time: an empty project hides that growth.
 * Each bound is two over what the page takes today.
 */
describe("the statements of a Reports page", () => {
  const QUESTS = 3_100;
  const DEPLOYS = 2_100;
  let alepha: Alepha;
  let counter: StatementCounter;
  let owner: UserAccountToken;
  let slug: string;

  const inChunks = async <T>(
    items: T[],
    write: (batch: T[]) => Promise<unknown>,
  ) => {
    for (let i = 0; i < items.length; i += 500) {
      await write(items.slice(i, i + 500));
    }
  };

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with({ provide: OrmRuntimeRules, use: StatementCounter });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha, ["api", "web", "routes"]);
    const repos = alepha.inject(Repos);
    const users = alepha.inject(TestEntityRepositories).users;
    await alepha.start();
    counter = alepha.inject(StatementCounter);

    const user = await users.create({});
    owner = { id: user.id, roles: ["user"] };
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch({ body: { title: "Acme" } }, { user: owner })
    ).data;
    slug = project.slug!;
    await createPresetRanks(alepha, project.id);
    const capabilities = alepha.inject(ProjectCapabilityController);
    for (const [key, options] of [
      ["plan", { epics: true, releases: true, feedback: true }],
      ["remember", undefined],
      ["build", undefined],
      ["ship", undefined],
      ["chat", undefined],
      ["prompts", undefined],
    ] as const) {
      await capabilities.setCapability.fetch(
        {
          params: { projectId: project.id, key },
          body: { enabled: true, ...(options ? { options } : {}) },
        },
        { user: owner },
      );
    }

    const now = alepha.inject(DateTimeProvider).now();
    const at = (i: number) =>
      now
        .subtract(i % 55, "day")
        .subtract(1, "hour")
        .toISOString();
    await inChunks(
      Array.from({ length: QUESTS }, (_, i) => ({
        projectId: project.id,
        shortId: i + 1,
        title: `Quest ${i + 1}`,
        description: "",
        area: "core",
        priority: "medium" as const,
        size: 1 as const,
        createdBy: owner.id,
        acceptedAt: at(i),
        ...(i % 50 ? { completedAt: at(i) } : {}),
        history: [],
        objectives: [],
      })),
      (batch) => repos.quests.createMany(batch),
    );
    const instance = await repos.instances.create({
      projectId: project.id,
      app: "web",
      env: "production",
    });
    await inChunks(
      Array.from({ length: DEPLOYS }, (_, i) => ({
        projectId: project.id,
        instanceId: instance.id,
        app: "web",
        tag: `v-${i}`,
        sha256: String(i).padStart(64, "0"),
        status: "succeeded" as const,
        createdAt: at(i),
        startedAt: at(i),
        finishedAt: at(i),
      })),
      (batch) => repos.deployments.createMany(batch),
    );
  }, 60_000);

  afterEach(async () => {
    await alepha.stop();
  });

  const render = async (path: string, route: string) => {
    const jwt = alepha.inject(JwtProvider);
    const token = await jwt.create(
      { sub: owner.id, roles: owner.roles },
      alepha.inject(SecurityProvider).getRealms()[0]?.name,
      { header: { typ: jwt.accessTokenTyp } },
    );
    const { hostname } = alepha.inject(NodeHttpServerProvider);
    const read = async () => {
      const response = await fetch(`${hostname}/${slug}${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      return await response.text();
    };
    // Warm: the first render fills the caches.
    await read();
    counter.reset();
    const html = await read();
    return { html, count: counter.count(route), shapes: counter.shapes(route) };
  };

  it("stay well under the limit on the Overview", async ({ expect }) => {
    const page = await render("/reports", "/:projectSlug/reports");
    expect(page.html).not.toContain('"error":{');
    expect(page.count, JSON.stringify(page.shapes)).toBeLessThanOrEqual(48);
  });

  it("stay well under the limit on Flow", async ({ expect }) => {
    const page = await render("/reports/flow", "/:projectSlug/reports/flow");
    expect(page.html).not.toContain('"error":{');
    expect(page.count, JSON.stringify(page.shapes)).toBeLessThanOrEqual(38);
  });
});
