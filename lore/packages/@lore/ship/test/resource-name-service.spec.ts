import { projects } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreShipApi } from "../src/api/index.ts";
import type { DeployTarget } from "../src/api/services/DeployGate.ts";
import { ResourceNameService } from "../src/api/services/ResourceNameService.ts";
import { appInstances } from "../src/schemas/index.ts";
import { DeployTargetRows } from "./support/deployTargets.ts";

class TestRows {
  public readonly instances = $repository(appInstances);
  public readonly projects = $repository(projects);
}

describe("ResourceNameService (#Q5695)", () => {
  let alepha: Alepha;
  let names: ResourceNameService;
  let rows: TestRows;
  let targets: DeployTargetRows;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { DATABASE_URL: ":memory:", APP_SECRET: "test-secret" },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with(LoreShipApi)
      .with(TestRows)
      .with(DeployTargetRows);
    await alepha.start();
    names = alepha.inject(ResourceNameService);
    rows = alepha.inject(TestRows);
    targets = alepha.inject(DeployTargetRows);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const makeProject = async (slug?: string) =>
    rows.projects.create({
      title: slug ?? "Untitled",
      ...(slug !== undefined ? { slug } : {}),
      createdBy: crypto.randomUUID(),
    });

  const makeCloudflareTarget = async (
    projectId: number,
    cloudflareAccountId: string,
  ) => {
    const account = await targets.cloudflareAccount(projectId, {
      accountId: cloudflareAccountId,
    });
    const target: DeployTarget = {
      kind: "account",
      id: account.id,
      slug: account.name,
      type: "cloudflare",
      cloudflareAccountId,
      account,
    };
    return { account, target };
  };

  it("deduplicates project/app and omits production env for Cloudflare targets", async ({
    expect,
  }) => {
    const cases: Array<{
      projectSlug: string;
      app: string;
      env: string;
      expected: string;
    }> = [
      // Same project & app + production -> single slug
      {
        projectSlug: "myapp1",
        app: "myapp1",
        env: "production",
        expected: "myapp1",
      },
      // Hyphen-normalized match (myapp1 vs my-app-1) + production -> project slug
      {
        projectSlug: "myapp1",
        app: "my-app-1",
        env: "production",
        expected: "myapp1",
      },
      // Hyphen-normalized match reversed + non-production env -> project slug + env
      {
        projectSlug: "my-app-1",
        app: "myapp1",
        env: "staging",
        expected: "my-app-1-staging",
      },
      // Same project & app + staging -> single slug + staging
      {
        projectSlug: "myapp1",
        app: "myapp1",
        env: "staging",
        expected: "myapp1-staging",
      },
      // Distinct project & app + production -> project-app (no -production)
      {
        projectSlug: "myapp1",
        app: "api",
        env: "production",
        expected: "myapp1-api",
      },
      // Case-insensitive production env is also omitted
      {
        projectSlug: "acme",
        app: "api",
        env: "Production",
        expected: "acme-api",
      },
      // Distinct project & app + staging -> project-app-staging
      {
        projectSlug: "myapp1",
        app: "api",
        env: "staging",
        expected: "myapp1-api-staging",
      },
    ];

    const projectsBySlug = new Map<string, number>();
    for (const [index, tc] of cases.entries()) {
      let projectId = projectsBySlug.get(tc.projectSlug);
      if (projectId === undefined) {
        projectId = (await makeProject(tc.projectSlug)).id;
        projectsBySlug.set(tc.projectSlug, projectId);
      }
      const { account, target } = await makeCloudflareTarget(
        projectId,
        `cf-acct-${index}`,
      );
      const instance = await rows.instances.create({
        projectId,
        app: tc.app,
        env: tc.env,
        accountId: account.id,
      });

      const resolved = await names.resolve(instance, target);

      expect(resolved).toBe(tc.expected);
      const stored = await rows.instances.findById(instance.id);
      expect(stored?.resourceName).toBe(tc.expected);
    }
  });

  it("leaves Bay machine targets untouched (<project>-<app>-<env> and <app>-<env>)", async ({
    expect,
  }) => {
    const projectWithSlug = await makeProject("acme");
    const machineWithSlug = await targets.machine(projectWithSlug.id);
    const bayTargetWithSlug: DeployTarget = {
      kind: "machine",
      id: machineWithSlug.id,
      slug: machineWithSlug.slug,
      type: "bay",
      machine: machineWithSlug,
    };
    const copyWithSlug = await rows.instances.create({
      projectId: projectWithSlug.id,
      app: "acme",
      env: "production",
      machineId: machineWithSlug.id,
    });
    expect(await names.resolve(copyWithSlug, bayTargetWithSlug)).toBe(
      "acme-acme-production",
    );

    const projectWithoutSlug = await makeProject();
    const machineWithoutSlug = await targets.machine(projectWithoutSlug.id);
    const bayTargetWithoutSlug: DeployTarget = {
      kind: "machine",
      id: machineWithoutSlug.id,
      slug: machineWithoutSlug.slug,
      type: "bay",
      machine: machineWithoutSlug,
    };
    const copyWithoutSlug = await rows.instances.create({
      projectId: projectWithoutSlug.id,
      app: "acme",
      env: "production",
      machineId: machineWithoutSlug.id,
    });
    expect(await names.resolve(copyWithoutSlug, bayTargetWithoutSlug)).toBe(
      "acme-production",
    );
  });

  it("preserves already-stored resourceName on existing copies", async ({
    expect,
  }) => {
    const project = await makeProject("acme");
    const { account, target } = await makeCloudflareTarget(
      project.id,
      "cf-existing",
    );
    const instance = await rows.instances.create({
      projectId: project.id,
      app: "acme",
      env: "production",
      accountId: account.id,
      resourceName: "acme-acme-production",
    });

    const resolved = await names.resolve(instance, target);

    expect(resolved).toBe("acme-acme-production");
    const stored = await rows.instances.findById(instance.id);
    expect(stored?.resourceName).toBe("acme-acme-production");
  });

  it("guards against simplified name collisions within the same Cloudflare account", async ({
    expect,
  }) => {
    const project = await makeProject("acme");
    const { account, target } = await makeCloudflareTarget(
      project.id,
      "cf-shared",
    );
    const first = await rows.instances.create({
      projectId: project.id,
      app: "acme",
      env: "staging",
      accountId: account.id,
    });
    expect(await names.resolve(first, target)).toBe("acme-staging");

    // In the same project & Cloudflare account, app=staging + env=production
    // also derives `acme-staging` and must be refused by assertFree().
    const colliding = await rows.instances.create({
      projectId: project.id,
      app: "staging",
      env: "production",
      accountId: account.id,
    });

    await expect(names.resolve(colliding, target)).rejects.toThrow(
      /Another copy in this Cloudflare account is already named `acme-staging`/,
    );
    const stored = await rows.instances.findById(colliding.id);
    expect(stored?.resourceName).toBeUndefined();

    // Pointing the colliding copy at a different Cloudflare account succeeds.
    const other = await makeCloudflareTarget(project.id, "cf-other");
    const repointed = await rows.instances.updateById(colliding.id, {
      accountId: other.account.id,
    });
    expect(await names.resolve(repointed, other.target)).toBe("acme-staging");
  });
});
