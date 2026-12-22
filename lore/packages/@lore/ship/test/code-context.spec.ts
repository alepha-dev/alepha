import { CodeContextRegistry } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { UserService } from "alepha/api/users";
import { $repository, AlephaOrm } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import { appInstances } from "../src/api/entities/appInstances.ts";
import { deployments } from "../src/api/entities/deployments.ts";
import { LoreShipApi } from "../src/api/index.ts";

class Repositories {
  projects = $repository(projects);
  instances = $repository(appInstances);
  deployments = $repository(deployments);
}

/**
 * What Ship tells the Code pages (#E257), through the core registry Build
 * reads.
 */
describe("ShipCodeContext", () => {
  let alepha: Alepha;
  let repos: Repositories;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { DATABASE_URL: ":memory:", LOG_LEVEL: "error" },
    })
      .with(AlephaOrm)
      .with(LoreShipApi);
    repos = alepha.inject(Repositories);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("answers the commit each copy runs, its last successful deploy only", async ({
    expect,
  }) => {
    const owner = await alepha
      .inject(UserService)
      .createUser({ username: "owner" });
    const project = await repos.projects.create({
      title: "Code",
      createdBy: owner.id,
    });
    const copy = (app: string, url?: string) =>
      repos.instances.create({
        projectId: project.id,
        app,
        env: "production",
        url,
      } as never);
    const deploy = async (
      instance: { id: string; app: string },
      day: number,
      patch: object,
    ) => {
      const at = `2026-12-0${day}T10:00:00.000Z`;
      const row = await repos.deployments.create({
        projectId: project.id,
        instanceId: instance.id,
        app: instance.app,
        tag: "latest",
        sha256: "0".repeat(64),
        status: "succeeded",
        startedAt: at,
        finishedAt: at,
        ...patch,
      });
      await repos.deployments.updateById(row.id, { createdAt: at });
    };
    const web = await copy("web", "https://example.app");
    const docs = await copy("docs");
    await copy("never-deployed");
    const sha = (it: string) => it.repeat(40);
    await deploy(web, 1, { commitSha: sha("a") });
    await deploy(web, 2, { commitSha: sha("b"), dirty: false });
    await deploy(web, 3, { commitSha: sha("c"), status: "failed" });
    // Bytes with no commit behind them: nothing to place on a history.
    await deploy(docs, 1, {});

    const read = await alepha
      .inject(CodeContextRegistry)
      .deployments(project.id);
    expect(read).toEqual([
      {
        app: "web",
        env: "production",
        url: "https://example.app",
        commitSha: sha("b"),
        dirty: false,
        at: "2026-12-02T10:00:00.000Z",
      },
    ]);
  });
});
