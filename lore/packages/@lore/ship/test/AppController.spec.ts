import { accounts, machineProjects, machines } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreShipApi, AppController } from "../src/api/index.ts";
import {
  appInstances,
  artifacts,
  deployments,
  sigils,
  stackEnvironments,
  stacks,
  defaultAppInstance,
} from "../src/schemas/index.ts";
import { createTestProject, DeployTestEntities } from "../src/testing/index.ts";

class AppRepositories {
  instances = $repository(appInstances);
  sigils = $repository(sigils);
  machines = $repository(machines);
  loans = $repository(machineProjects);
  accounts = $repository(accounts);
  artifacts = $repository(artifacts);
  deployments = $repository(deployments);
  stacks = $repository(stacks);
  stackEnvironments = $repository(stackEnvironments);
}

interface TestContext {
  alepha: Alepha;
  controller: AppController;
  repos: AppRepositories;
}

/**
 * Pinned to `:memory:`, like every other lore spec: the ROOT vitest config —
 * the one CI runs — sets `DATABASE_URL` to a Postgres URL, which this app's
 * SQLite provider rejects outright.
 */
const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);

  alepha.inject(DeployTestEntities);
  const repos = alepha.inject(AppRepositories);

  await alepha.start();

  return {
    alepha,
    controller: alepha.inject(AppController),
    repos,
  };
};

const ownerToken = (project: { createdBy: string }): UserAccountToken => ({
  id: project.createdBy,
  roles: ["user"],
});

describe("AppController", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("creates an instance from two names, and mints nothing", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);

    const created = await ctx.controller.createApp(
      {
        params: { projectId: project.id },
        body: { app: "  Acme ", env: "East-Production" },
      },
      { user: ownerToken(project) },
    );

    expect(created.app).toBe("acme");
    expect(created.env).toBe("east-production");
    expect(created.sigil).toBeUndefined();
  });

  it("refuses a name outside the URL charset", async ({ expect }) => {
    // Both segments sit in the URL, so both take the same charset. The first
    // hand-made row that got through would be a page nothing could route to.
    const project = await createTestProject(ctx.alepha);

    await expect(
      ctx.controller.createApp(
        {
          params: { projectId: project.id },
          body: { app: "acme", env: "east production" },
        },
        { user: ownerToken(project) },
      ),
    ).rejects.toThrow(/environment name/);
  });

  it("refuses a second instance with the same pair", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    await ctx.controller.createApp(
      {
        params: { projectId: project.id },
        body: { app: "acme", env: "production" },
      },
      { user },
    );

    await expect(
      ctx.controller.createApp(
        {
          params: { projectId: project.id },
          body: { app: "acme", env: "production" },
        },
        { user },
      ),
    ).rejects.toThrow(/already exists/);
  });

  it("lists the rows and the distinct app names beside them", async ({
    expect,
  }) => {
    // The names ride along rather than getting an endpoint of their own: a
    // second request for a projection of the first one is a request that can
    // disagree with it.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    for (const [app, env] of [
      ["acme", "production"],
      ["acme", "staging"],
      ["docs", "production"],
    ]) {
      await ctx.controller.createApp(
        { params: { projectId: project.id }, body: { app, env } },
        { user },
      );
    }

    const listed = await ctx.controller.listApps(
      { params: { projectId: project.id } },
      { user },
    );

    expect(listed.items).toHaveLength(3);
    expect(listed.apps).toEqual(["acme", "docs"]);
    // Ordered by the pair, which is what the flat list reads in.
    expect(listed.items.map((it) => `${it.app}/${it.env}`)).toEqual([
      "acme/production",
      "acme/staging",
      "docs/production",
    ]);
  });

  it("resolves the bare-app redirect from the list it already fetched", async ({
    expect,
  }) => {
    // What `/apps/:app` does, driven through the two pieces that make it: the
    // list the loader fetches, and `defaultAppInstance`, the same function
    // `AppService.defaultInstance` calls. The loader cannot inject the service
    // (it runs in the browser), so this is the guard that the rule the redirect
    // applies is the rule the server would have.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    for (const [app, env] of [
      ["acme", "a-staging"],
      ["acme", "production"],
      ["docs", "east-preview"],
      ["docs", "staging"],
    ]) {
      await ctx.controller.createApp(
        { params: { projectId: project.id }, body: { app, env } },
        { user },
      );
    }

    const { items } = await ctx.controller.listApps(
      { params: { projectId: project.id } },
      { user },
    );

    // `production` wins even though `a-staging` sorts before it.
    expect(defaultAppInstance(items, "acme")?.env).toBe("production");
    // No production: the first env by name.
    expect(defaultAppInstance(items, "docs")?.env).toBe("east-preview");
    // A bare name that names nothing is a 404 in the loader.
    expect(defaultAppInstance(items, "nothing")).toBeUndefined();

    // ⚠️ Two rules and no third. `projects.defaultEnv` (#1811) used to be
    // consulted above both, and #Q2135 removed it: a project-wide value cannot
    // answer a per-app question, and it outranked the single place an app with
    // one copy could go. The rule takes two arguments now, which is what makes
    // reintroducing the preference a compile error rather than a quiet
    // behaviour change.
    expect(defaultAppInstance.length).toBe(2);
  });

  it("carries the sigil summary, and never the credential", async ({
    expect,
  }) => {
    // `tokenHash` must not reach a browser, and the resource is built field by
    // field rather than spread precisely so widening the query cannot leak it.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const created = await ctx.controller.createApp(
      {
        params: { projectId: project.id },
        body: { app: "acme", env: "production" },
      },
      { user },
    );
    const sigil = await ctx.repos.sigils.create({
      projectId: project.id,
      name: "acme/production",
      tokenHash: "hash-1",
      tokenPrefix: "sg_test_",
      kinds: ["beacon"],
    });
    await ctx.repos.instances.updateById(created.id, { sigilId: sigil.id });

    const read = await ctx.controller.getApp(
      {
        params: { projectId: project.id, app: "acme", env: "production" },
      },
      { user },
    );

    expect(read.sigil?.tokenPrefix).toBe("sg_test_");
    expect(read.sigil?.kinds).toEqual(["beacon"]);
    expect(JSON.stringify(read)).not.toContain("hash-1");
  });

  it("answers 404 for a pair in another project", async ({ expect }) => {
    // The cross-project guard: without the `projectId` filter the pair would
    // resolve and the membership check would have passed on the wrong project.
    const mine = await createTestProject(ctx.alepha);
    const theirs = await createTestProject(ctx.alepha);
    await ctx.controller.createApp(
      {
        params: { projectId: theirs.id },
        body: { app: "acme", env: "production" },
      },
      { user: ownerToken(theirs) },
    );

    await expect(
      ctx.controller.getApp(
        { params: { projectId: mine.id, app: "acme", env: "production" } },
        { user: ownerToken(mine) },
      ),
    ).rejects.toThrow(/not found/i);
  });

  it("renames either half and carries the sigil mirror with it", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const created = await ctx.controller.createApp(
      {
        params: { projectId: project.id },
        body: { app: "acme", env: "staging" },
      },
      { user },
    );
    const sigil = await ctx.repos.sigils.create({
      projectId: project.id,
      name: "acme/staging",
      tokenHash: "hash-2",
      tokenPrefix: "sg_test_",
      kinds: [],
    });
    await ctx.repos.instances.updateById(created.id, { sigilId: sigil.id });

    const renamed = await ctx.controller.updateApp(
      {
        params: { projectId: project.id, app: "acme", env: "staging" },
        body: { env: "east-production" },
      },
      { user },
    );

    expect(renamed.env).toBe("east-production");
    expect((await ctx.repos.sigils.getById(sigil.id)).name).toBe(
      "acme/east-production",
    );
  });

  it("leaves every key the PATCH did not mention", async ({ expect }) => {
    // The name fields, the URL field and the host select are separate
    // surfaces, and each PATCHes only what it owns.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    await ctx.controller.createApp(
      {
        params: { projectId: project.id },
        body: { app: "acme", env: "production", url: "https://acme.example" },
      },
      { user },
    );

    const updated = await ctx.controller.updateApp(
      {
        params: { projectId: project.id, app: "acme", env: "production" },
        body: { app: "lore" },
      },
      { user },
    );

    expect(updated.url).toBe("https://acme.example");
  });

  it("takes an optional address at creation, validated as updateApp's is (#Q3683)", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const params = { projectId: project.id };

    const pinned = await ctx.controller.createApp(
      {
        params,
        body: { app: "acme", env: "production", url: "https://acme.example" },
      },
      { user },
    );
    expect(pinned.url).toBe("https://acme.example");

    // The same check Settings' Address gets.
    await expect(
      ctx.controller.createApp(
        {
          params,
          body: { app: "acme", env: "staging", url: "ftp://acme.example" },
        },
        { user },
      ),
    ).rejects.toThrow("An app URL must be http or https");

    // Without one the copy has none, and Settings can still set it.
    const bare = await ctx.controller.createApp(
      { params, body: { app: "acme", env: "staging" } },
      { user },
    );
    expect(bare.url).toBeUndefined();
    const later = await ctx.controller.updateApp(
      {
        params: { projectId: project.id, app: "acme", env: "staging" },
        body: { url: "https://staging.acme.example" },
      },
      { user },
    );
    expect(later.url).toBe("https://staging.acme.example");
  });

  it("refuses a machine the project was never lent", async ({ expect }) => {
    // Validated against `machine_projects` and never against `machines`: the
    // whole point of the lending join.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    await ctx.controller.createApp(
      {
        params: { projectId: project.id },
        body: { app: "acme", env: "production" },
      },
      { user },
    );
    const machine = await ctx.repos.machines.create({
      projectId: (await createTestProject(ctx.alepha)).id,
      slug: "ovh-1",
    });

    await expect(
      ctx.controller.updateApp(
        {
          params: { projectId: project.id, app: "acme", env: "production" },
          body: { machineId: machine.id },
        },
        { user },
      ),
    ).rejects.toThrow(/no such machine/i);

    // And accepts it once the loan exists.
    await ctx.repos.loans.create({
      machineId: machine.id,
      projectId: project.id,
    });
    const pointed = await ctx.controller.updateApp(
      {
        params: { projectId: project.id, app: "acme", env: "production" },
        body: { machineId: machine.id },
      },
      { user },
    );
    expect(pointed.machine?.slug).toBe("ovh-1");
  });

  it("clears the machine through the endpoint", async ({ expect }) => {
    // ⚠️ Driven through the CONTROLLER rather than the service: `null` has to
    // survive the body schema to reach `setMachine`, and a `machineId` that
    // arrived as `undefined` would skip the branch entirely and leave the
    // column set - which reads as a cleared select and a refusal that never
    // lifts.
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    await ctx.controller.createApp(
      {
        params: { projectId: project.id },
        body: { app: "acme", env: "production" },
      },
      { user },
    );
    const machine = await ctx.repos.machines.create({
      projectId: project.id,
      slug: "ovh-clear",
    });
    await ctx.repos.loans.create({
      machineId: machine.id,
      projectId: project.id,
    });
    await ctx.controller.updateApp(
      {
        params: { projectId: project.id, app: "acme", env: "production" },
        body: { machineId: machine.id },
      },
      { user },
    );

    // ⚠️ Through `.fetch()`, which runs the body SCHEMA, rather than calling the
    // handler directly. `null` has to survive `z.uuid().nullable().optional()`
    // to reach `setMachine`; a `machineId` that arrived as `undefined` would
    // skip the branch and leave the column set, which is invisible to a spec that
    // hands the handler a already-parsed object.
    const cleared = await ctx.controller.updateApp.fetch(
      {
        params: { projectId: project.id, app: "acme", env: "production" },
        body: { machineId: null },
      },
      { user },
    );

    expect(cleared.data.machine).toBeUndefined();
    const stored = await ctx.repos.instances.findOne({
      where: { projectId: { eq: project.id }, app: { eq: "acme" } },
    });
    expect(stored?.machineId ?? null).toBeNull();
  });

  it("takes the sigil with the instance on delete", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const created = await ctx.controller.createApp(
      {
        params: { projectId: project.id },
        body: { app: "acme", env: "production" },
      },
      { user },
    );
    const sigil = await ctx.repos.sigils.create({
      projectId: project.id,
      name: "acme/production",
      tokenHash: "hash-3",
      tokenPrefix: "sg_test_",
      kinds: [],
    });
    await ctx.repos.instances.updateById(created.id, { sigilId: sigil.id });

    await ctx.controller.deleteApp(
      {
        params: { projectId: project.id, app: "acme", env: "production" },
        body: {},
      },
      { user },
    );

    expect(
      await ctx.repos.instances.findOne({ where: { id: { eq: created.id } } }),
    ).toBeUndefined();
    expect(
      await ctx.repos.sigils.findOne({ where: { id: { eq: sigil.id } } }),
    ).toBeUndefined();
  });

  describe("listApps latest-upgrade eligibility (#Q5568)", () => {
    const sha = (ch: string) => ch.repeat(64);

    it("computes canUpgradeLatest per copy across targets, runtimes, formats, stacks, and omits it on brief=true", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const user = ownerToken(project);

      const machine = await ctx.repos.machines.create({
        projectId: project.id,
        slug: "ovh-upgrade",
      });
      await ctx.repos.loans.create({
        machineId: machine.id,
        projectId: project.id,
      });

      const account = await ctx.repos.accounts.create({
        projectId: project.id,
        name: "cf-prod",
        provider: "cloudflare",
        capabilities: ["deploy"],
      });

      const stack = await ctx.repos.stacks.create({
        projectId: project.id,
        name: "core",
        machineId: machine.id,
      });
      const stackEnv = await ctx.repos.stackEnvironments.create({
        stackId: stack.id,
        env: "production",
        machineId: machine.id,
      });

      const makeCopy = async (
        app: string,
        env: string,
        patch: Record<string, unknown> = {},
      ) => {
        const created = await ctx.controller.createApp(
          { params: { projectId: project.id }, body: { app, env } },
          { user },
        );
        if (Object.keys(patch).length > 0) {
          await ctx.repos.instances.updateById(created.id, patch as never);
        }
        return created;
      };

      // 1. Bay machine copy running older `latest` sha (moved/behind) -> true
      const bayMoved = await makeCopy("web", "staging", {
        machineId: machine.id,
      });
      // 2. Bay machine copy already running exact `latest` sha -> false
      const bayCurrent = await makeCopy("web", "production", {
        machineId: machine.id,
      });
      // 3. Bay machine copy running pinned tag `1.0.0` while runnable `latest` exists -> true
      const bayPinned = await makeCopy("web", "canary", {
        machineId: machine.id,
      });
      // 4. Bay machine copy never deployed while runnable `latest` exists -> true
      const bayNever = await makeCopy("web", "preview", {
        machineId: machine.id,
      });
      // 5. Copy with no target -> false
      const noTarget = await makeCopy("web", "unlinked");
      // 6. Cloudflare account copy with multi-runtime `node,workerd` archive -> true
      const cfMulti = await makeCopy("web", "edge", {
        accountId: account.id,
      });
      // 7. Image-only `latest` -> false
      const imageOnly = await makeCopy("imgapp", "production", {
        machineId: machine.id,
      });
      // 8. Wrong runtime (`workerd`-only archive on Bay machine) -> false
      const wrongRuntime = await makeCopy("workeronly", "production", {
        machineId: machine.id,
      });
      // 9. Stack member with Bay-runnable `latest` archive -> true (and false once current)
      const stackBehind = await makeCopy("svc", "production", {
        stackEnvironmentId: stackEnv.id,
      });
      const stackCurrent = await makeCopy("svc", "staging", {
        stackEnvironmentId: stackEnv.id,
      });
      // 10. Bay preference order: `node` + `bun` both exist; running `bun` sha -> true (startDeploy selects `node`)
      const bayPref = await makeCopy("dual", "production", {
        machineId: machine.id,
      });

      // Artifacts for `latest`
      await ctx.repos.artifacts.create({
        projectId: project.id,
        app: "web",
        tag: "latest",
        runtime: "node",
        runtimes: ["node", "workerd"],
        format: "archive",
        sha256: sha("2"),
      } as never);
      await ctx.repos.artifacts.create({
        projectId: project.id,
        app: "imgapp",
        tag: "latest",
        runtime: "node",
        format: "image",
        reference: "ghcr.io/acme/imgapp:latest",
        sha256: sha("3"),
      } as never);
      await ctx.repos.artifacts.create({
        projectId: project.id,
        app: "workeronly",
        tag: "latest",
        runtime: "workerd",
        format: "archive",
        sha256: sha("4"),
      } as never);
      await ctx.repos.artifacts.create({
        projectId: project.id,
        app: "svc",
        tag: "latest",
        runtime: "bun",
        format: "archive",
        sha256: sha("5"),
      } as never);
      await ctx.repos.artifacts.create({
        projectId: project.id,
        app: "dual",
        tag: "latest",
        runtime: "bun",
        format: "archive",
        sha256: sha("6"),
      } as never);
      await ctx.repos.artifacts.create({
        projectId: project.id,
        app: "dual",
        tag: "latest",
        runtime: "node",
        format: "archive",
        sha256: sha("7"),
      } as never);

      // Succeeded deployments
      for (const [instance, tag, digest] of [
        [bayMoved, "latest", sha("1")],
        [bayCurrent, "latest", sha("2")],
        [bayPinned, "1.0.0", sha("2")],
        [stackBehind, "latest", sha("0")],
        [stackCurrent, "latest", sha("5")],
        [bayPref, "latest", sha("6")],
      ] as const) {
        await ctx.repos.deployments.create({
          projectId: project.id,
          instanceId: instance.id,
          app: instance.app,
          tag,
          sha256: digest,
          status: "succeeded",
        } as never);
      }

      // Non-brief listApps returns canUpgradeLatest for every copy
      const full = await ctx.controller.listApps.fetch(
        { params: { projectId: project.id } },
        { user },
      );
      const byId = new Map(
        full.data.items.map((it) => [it.id, it.canUpgradeLatest]),
      );

      expect(byId.get(bayMoved.id)).toBe(true);
      expect(byId.get(bayCurrent.id)).toBe(false);
      expect(byId.get(bayPinned.id)).toBe(true);
      expect(byId.get(bayNever.id)).toBe(true);
      expect(byId.get(noTarget.id)).toBe(false);
      expect(byId.get(cfMulti.id)).toBe(true);
      expect(byId.get(imageOnly.id)).toBe(false);
      expect(byId.get(wrongRuntime.id)).toBe(false);
      expect(byId.get(stackBehind.id)).toBe(true);
      expect(byId.get(stackCurrent.id)).toBe(false);
      expect(byId.get(bayPref.id)).toBe(true);

      // Brief listApps omits canUpgradeLatest altogether
      const brief = await ctx.controller.listApps.fetch(
        { params: { projectId: project.id }, query: { brief: true } },
        { user },
      );
      expect(brief.data.items).toHaveLength(11);
      for (const item of brief.data.items) {
        expect(item).not.toHaveProperty("canUpgradeLatest");
      }
    });
  });
});
