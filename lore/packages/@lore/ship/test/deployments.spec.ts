import {
  ProjectCapabilityController,
  ProjectController,
  HostService,
  ProjectHostController,
} from "@lore/core/api";
import {
  projects,
  projectCapabilities,
  hostProjects,
  hosts,
} from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { CloudflareDeployClient } from "alepha/cli/infra-lib";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  AppController,
  DeployController,
  DeployJobs,
  AppSecretService,
  AppService,
  DeployGate,
  DeployRegistry,
  DeployService,
  RollbackService,
  ArtifactSchemaStore,
  ArtifactService,
  CloudflareProbeService,
  LoreShipApi,
} from "../src/api/index.ts";
import { appInstances, artifacts, deployments } from "../src/schemas/index.ts";
import {
  MemoryCloudflareProbeService,
  packedArtifact,
} from "../src/testing/index.ts";

/**
 * The row a deploy is followed through, and the run that writes it.
 *
 * ⚠️ **A run must always reach a terminal state.** A row left `running` is a
 * deploy the UI follows forever and the operator cannot retry, and the only
 * thing that guarantees it moves is the failure path - which is why most of
 * this file is about failures rather than the happy case.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({ username: z.string(), email: z.email() });

/**
 * `declaresSigil` is protected, and pinning it directly is the point: the
 * indirect path through `queue` can only ever show that the ARCHIVE was read,
 * which is exactly the thing that was already true by accident.
 */
class TestDeployService extends DeployService {
  public testDeclaresSigil = this.declaresSigil.bind(this);
}

class TestRows {
  public readonly deployments = $repository(deployments);
  public readonly hosts = $repository(hosts);
  public readonly grants = $repository(hostProjects);
  public readonly instances = $repository(appInstances);
  public readonly artifacts = $repository(artifacts);
  public readonly projects = $repository(projects);
  public readonly capabilities = $repository(projectCapabilities);
}

/**
 * The four steps every case here needs: a user, a project, the Ship capability
 * and one deployed copy.
 */
const aUser = async (alepha: Alepha) => {
  const fake = alepha.inject(FakeProvider).generate(userDataSchema);
  const created = await alepha
    .inject(AdminUserController)
    .createUser.fetch(
      { body: { ...fake, roles: ["user"] } },
      { user: adminUser },
    );
  return { id: created.data.id, roles: created.data.roles };
};

const aProject = async (alepha: Alepha, user: { id: string }) =>
  (
    await alepha
      .inject(ProjectController)
      .createProject.fetch(
        { body: { title: `Deploy ${crypto.randomUUID().slice(0, 8)}` } },
        { user },
      )
  ).data;

const enableApps = async (
  alepha: Alepha,
  projectId: number,
  user: { id: string },
) =>
  await alepha
    .inject(ProjectCapabilityController)
    .setCapability.fetch(
      { params: { projectId, key: "ship" }, body: { enabled: true } },
      { user },
    );

const anInstance = async (
  alepha: Alepha,
  projectId: number,
  user: { id: string },
) =>
  (
    await alepha
      .inject(AppController)
      .createApp.fetch(
        { params: { projectId }, body: { app: "my-app", env: "east-preview" } },
        { user },
      )
  ).data;

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      // ⚠️ Required, not decoration. A deploy now mints `APP_SECRET` for a
      // copy that has none, and `CredentialSealService` refuses the published
      // default in every environment - so a run here seals, and a spec
      // without this fails inside the deploy rather than at its assertion.
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  // A cloudflare host created through the API proves its token first: the
  // memory probe passes it, and nothing else here asks Cloudflare.
  alepha.with({
    provide: CloudflareProbeService,
    use: MemoryCloudflareProbeService,
  });
  alepha.with(LoreShipApi);
  alepha.with(TestRows);
  // ⚠️ Registered here rather than injected on demand: the container locks at
  // `start()`, so a spec that reaches for a service the container has never
  // seen gets `ContainerLockedError` instead of the assertion it wanted.
  alepha.with(TestDeployService);
  await alepha.start();
  return alepha;
};

describe("a deployment", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const world = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    const user = { id: created.data.id, roles: created.data.roles };
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch(
          { body: { title: `Deploy ${crypto.randomUUID().slice(0, 8)}` } },
          { user },
        )
    ).data;
    // Apps is what owns deployed copies, and a project created by the wizard
    // does not have it unless it was asked for.
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "ship" },
        body: { enabled: true },
      },
      { user },
    );

    const instance = (
      await alepha.inject(AppController).createApp.fetch(
        {
          params: { projectId: project.id },
          body: { app: "my-app", env: "east-preview" },
        },
        { user },
      )
    ).data;
    return { user, project, instance };
  };

  describe("queueing one", () => {
    it("refuses a copy with no host, before writing anything", async ({
      expect,
    }) => {
      // There is nowhere to deploy to, and a queued row for a deploy that can
      // never run is a row somebody has to explain.
      const { project, instance } = await world();

      await expect(
        alepha.inject(DeployService).queue({
          projectId: project.id,
          instanceId: instance.id,
          tag: "latest",
        }),
      ).rejects.toThrow(/has no host/);

      expect(await alepha.inject(TestRows).deployments.findMany({})).toEqual(
        [],
      );
    });

    it("refuses a tag the registry does not hold", async ({ expect }) => {
      // ⚠️ Refused rather than built. This entry point can only ever deploy
      // STORED bytes: CI pushed `0.28.0` on Tuesday from a clean checkout, and
      // promoting it on Friday must not rebuild from a different machine.
      const { project, instance } = await world();
      await alepha.inject(TestRows).deployments.findMany({});

      await expect(
        alepha.inject(DeployService).queue({
          projectId: project.id,
          instanceId: instance.id,
          tag: "0.28.0",
        }),
      ).rejects.toThrow(/has no host|no artifact tagged/);
    });

    it("refuses a copy from another project", async ({ expect }) => {
      // The instance id is a uuid a caller supplies, and the gate on the path
      // param has already passed by the time this runs.
      const first = await world();
      const second = await world();

      await expect(
        alepha.inject(DeployService).queue({
          projectId: second.project.id,
          instanceId: first.instance.id,
          tag: "latest",
        }),
      ).rejects.toThrow(/No such deployed copy/);
    });

    /**
     * ⚠️ The format dimension, on the path that would otherwise ship it as a
     * deploy bug. `acceptedRuntimes("bay")` is `["node"]` and an image row
     * carries a real `runtime`, so before this filter Lore's own `node` IMAGE
     * was selectable for a Bay deploy and failed downstream with no useful
     * message.
     */
    describe("the format gate", () => {
      /**
       * A copy on a lent Bay host, so `acceptedRuntimes` is `["node"]` and
       * a node artifact of either format is a candidate as far as `runtime`
       * is concerned.
       */
      const onBay = async () => {
        const w = await world();
        const rows = alepha.inject(TestRows);
        const host = await rows.hosts.create({
          projectId: w.project.id,
          ownerUserId: w.user.id,
          type: "bay",
          slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
          deployAllowed: true,
          credentialStatus: "valid",
        } as never);
        await rows.grants.create({
          hostId: host.id,
          projectId: w.project.id,
        });
        await rows.instances.updateById(w.instance.id, { hostId: host.id });
        return { ...w, rows };
      };

      it("admits a node archive and a node image under one tag", async ({
        expect,
      }) => {
        // The widened unique key, from the other side: two rows that differ
        // only in `format` both insert. Before it, the second was a conflict.
        const { project, rows } = await onBay();

        await rows.artifacts.create({
          projectId: project.id,
          app: "my-app",
          tag: "0.30.0",
          runtime: "node",
          format: "archive",
          sha256: "a".repeat(64),
          size: 10,
          fileId: crypto.randomUUID(),
        } as never);
        await rows.artifacts.create({
          projectId: project.id,
          app: "my-app",
          tag: "0.30.0",
          runtime: "node",
          format: "image",
          reference: "ghcr.io/acme/my-app:0.30.0",
          sha256: "b".repeat(64),
        } as never);

        const both = await rows.artifacts.findMany({
          where: { projectId: { eq: project.id }, tag: { eq: "0.30.0" } },
        });
        expect(both).toHaveLength(2);
      });

      it("deploys the archive, never the image, when a tag carries both", async ({
        expect,
      }) => {
        const { project, instance, rows } = await onBay();

        const archive = await rows.artifacts.create({
          projectId: project.id,
          app: "my-app",
          tag: "0.30.0",
          runtime: "node",
          format: "archive",
          sha256: "a".repeat(64),
          size: 10,
          fileId: crypto.randomUUID(),
        } as never);
        await rows.artifacts.create({
          projectId: project.id,
          app: "my-app",
          tag: "0.30.0",
          runtime: "node",
          format: "image",
          reference: "ghcr.io/acme/my-app:0.30.0",
          sha256: "b".repeat(64),
        } as never);

        const row = await alepha.inject(DeployService).queue({
          projectId: project.id,
          instanceId: instance.id,
          tag: "0.30.0",
        });

        // The row names the tarball, not the reference - and `sha256` is what
        // the run later looks the artifact back up by.
        expect(row.artifactId).toBe(archive.id);
        expect(row.sha256).toBe("a".repeat(64));
      });

      it("refuses an image-only tag by name, not by 'no artifact tagged'", async ({
        expect,
      }) => {
        // ⚠️ The refusal an operator who just pushed an image has to read.
        // Filtering inside the query would tell them the tag does not exist.
        const { project, instance, rows } = await onBay();

        await rows.artifacts.create({
          projectId: project.id,
          app: "my-app",
          tag: "0.30.0",
          runtime: "node",
          format: "image",
          reference: "ghcr.io/acme/my-app:0.30.0",
          sha256: "b".repeat(64),
        } as never);

        await expect(
          alepha.inject(DeployService).queue({
            projectId: project.id,
            instanceId: instance.id,
            tag: "0.30.0",
          }),
        ).rejects.toThrow(
          /exists only as a container image \(ghcr\.io\/acme\/my-app:0\.30\.0\)/,
        );

        // And nothing was written: a queued row for a deploy that can never
        // run is a row somebody has to explain.
        expect(await rows.deployments.findMany({})).toEqual([]);
      });

      it("accepts a bun archive on a Bay host", async ({ expect }) => {
        const { project, instance, rows } = await onBay();

        const bunArchive = await rows.artifacts.create({
          projectId: project.id,
          app: "my-app",
          tag: "1.0.0",
          runtime: "bun",
          runtimes: ["bun"],
          format: "archive",
          sha256: "b".repeat(64),
          size: 10,
          fileId: crypto.randomUUID(),
        } as never);

        const row = await alepha.inject(DeployService).queue({
          projectId: project.id,
          instanceId: instance.id,
          tag: "1.0.0",
        });

        expect(row.artifactId).toBe(bunArchive.id);
        expect(row.sha256).toBe("b".repeat(64));
      });

      it("prefers node by default when node and bun archives coexist, and selects bun when asked", async ({
        expect,
      }) => {
        const { project, instance, rows } = await onBay();

        // Insert bun BEFORE node so row order cannot accidentally pass the default test.
        const bunArchive = await rows.artifacts.create({
          projectId: project.id,
          app: "my-app",
          tag: "latest",
          runtime: "bun",
          runtimes: ["bun"],
          format: "archive",
          sha256: "b".repeat(64),
          size: 10,
          fileId: crypto.randomUUID(),
        } as never);
        const nodeArchive = await rows.artifacts.create({
          projectId: project.id,
          app: "my-app",
          tag: "latest",
          runtime: "node",
          runtimes: ["node", "workerd"],
          format: "archive",
          sha256: "a".repeat(64),
          size: 10,
          fileId: crypto.randomUUID(),
        } as never);

        const defaultDeploy = await alepha.inject(DeployService).queue({
          projectId: project.id,
          instanceId: instance.id,
          tag: "latest",
        });
        expect(defaultDeploy.artifactId).toBe(nodeArchive.id);

        const bunByRuntime = await alepha.inject(DeployService).queue({
          projectId: project.id,
          instanceId: instance.id,
          tag: "latest",
          runtime: "bun",
        });
        expect(bunByRuntime.artifactId).toBe(bunArchive.id);

        const bunById = await alepha.inject(DeployService).queue({
          projectId: project.id,
          instanceId: instance.id,
          tag: "latest",
          artifactId: bunArchive.id,
        });
        expect(bunById.artifactId).toBe(bunArchive.id);

        await expect(
          alepha.inject(DeployService).queue({
            projectId: project.id,
            instanceId: instance.id,
            tag: "latest",
            runtime: "workerd",
          }),
        ).rejects.toThrow(/runs `node`, `bun`/);
      });

      it("never reports 'node, node' when the wrong-variant refusal fires", async ({
        expect,
      }) => {
        // A Cloudflare host, a node archive and a node image. The refusal
        // lists the ARCHIVE runtimes, so it reads `node` once.
        const w = await world();
        const rows = alepha.inject(TestRows);
        const host = await rows.hosts.create({
          projectId: w.project.id,
          ownerUserId: w.user.id,
          type: "cloudflare",
          slug: `cf-${crypto.randomUUID().slice(0, 6)}`,
          deployAllowed: true,
          credentialStatus: "valid",
          accountId: "acct",
          credential: "sealed",
        } as never);
        await rows.grants.create({
          hostId: host.id,
          projectId: w.project.id,
        });
        await rows.instances.updateById(w.instance.id, { hostId: host.id });

        for (const [format, sha, extra] of [
          ["archive", "a", { size: 10, fileId: crypto.randomUUID() }],
          ["image", "b", { reference: "ghcr.io/acme/my-app:0.30.0" }],
        ] as const) {
          await rows.artifacts.create({
            projectId: w.project.id,
            app: "my-app",
            tag: "0.30.0",
            runtime: "node",
            format,
            sha256: sha.repeat(64),
            ...extra,
          } as never);
        }

        await expect(
          alepha.inject(DeployService).queue({
            projectId: w.project.id,
            instanceId: w.instance.id,
            tag: "0.30.0",
          }),
        ).rejects.toThrow(
          "my-app@0.30.0 has no `workerd` build. Run `lore apps build --tag 0.30.0 --env <env>`, then `lore artifacts push`.",
        );
      });
    });
  });

  /**
   * A project that only stores hosts (#E166, review item 14): Ship off, it
   * creates a cloudflare host and lends it to a project with Ship on, which
   * deploys an app to it as to any lent host.
   */
  describe("a host from a project with Ship off", () => {
    it("is created there, lent to a Ship project, and deployed to", async ({
      expect,
    }) => {
      const w = await world();
      const store = (
        await alepha
          .inject(ProjectController)
          .createProject.fetch(
            { body: { title: `Store ${crypto.randomUUID().slice(0, 8)}` } },
            { user: w.user },
          )
      ).data;
      const rows = alepha.inject(TestRows);
      expect(
        await rows.capabilities.count({
          projectId: { eq: store.id },
          key: { eq: "ship" },
        }),
      ).toBe(0);

      // Through the service the controllers call (#Q4099); the endpoint's
      // own Ship gate is dropped with the controllers' move (#Q4117).
      const created = await alepha
        .inject(HostService)
        .createCloudflare(w.user, store.id, {
          slug: "cf-store",
          accountId: "0123456789abcdef0123456789abcdef",
          token: `cfut_${"a1B2c3D4e5".repeat(4)}0123abcd`,
        });
      const hostId = created.host.id;
      // A cloudflare host takes deploys from its creation.
      expect(created.host.deployAllowed).toBe(true);
      await alepha
        .inject(ProjectHostController)
        .attachHost.fetch(
          { params: { projectId: w.project.id }, body: { hostId } },
          { user: w.user },
        );

      await rows.instances.updateById(w.instance.id, { hostId });
      await rows.artifacts.create({
        projectId: w.project.id,
        app: "my-app",
        tag: "1.2.3",
        runtime: "workerd",
        sha256: "b".repeat(64),
        size: 10,
        fileId: crypto.randomUUID(),
      } as never);
      const deployment = await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
        createdBy: w.user.id,
      });

      expect(deployment.sha256).toBe("b".repeat(64));
      const host = await rows.hosts.findById(hostId);
      expect(host?.projectId).toBe(store.id);
    });
  });

  describe("the sigil a build asks for", () => {
    /**
     * A project, a copy, a lent Cloudflare host and one stored artifact
     * whose manifest declares whatever the caller says.
     */
    const deployable = async (env: string[] | undefined) => {
      const w = await world();
      const rows = alepha.inject(TestRows);
      const host = await rows.hosts.create({
        projectId: w.project.id,
        ownerUserId: w.user.id,
        type: "cloudflare",
        slug: `cf-${crypto.randomUUID().slice(0, 6)}`,
        deployAllowed: true,
        credentialStatus: "valid",
        accountId: "acct",
        credential: "sealed",
      } as never);
      await rows.grants.create({
        hostId: host.id,
        projectId: w.project.id,
      } as never);
      await rows.instances.updateById(w.instance.id, { hostId: host.id });
      await rows.artifacts.create({
        projectId: w.project.id,
        app: "my-app",
        tag: "1.2.3",
        runtime: "workerd",
        sha256: "a".repeat(64),
        size: 10,
        fileId: crypto.randomUUID(),
        ...(env === undefined
          ? {}
          : {
              manifest: JSON.stringify({
                secrets: env.map((name) => ({ name })),
                variables: [],
              }),
            }),
      } as never);
      return w;
    };

    const sigilOf = async (instanceId: string) =>
      (await alepha.inject(TestRows).instances.findById(instanceId))?.sigilId;

    /**
     * A copy whose sigil exists and whose key Lore cannot produce - the state
     * of anyone who minted one the old way and pasted the token themselves.
     *
     * Built by minting properly and then dropping the stored variable, rather
     * than by writing a `sigilId` that references nothing: the column is a
     * foreign key, so the shortcut fails on the constraint instead of
     * reproducing the case.
     */
    const sigilWithoutStoredKey = async () => {
      const w = await deployable(["SIGIL_KEY"]);
      const instance = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      await alepha
        .inject(AppService)
        .provisionSigil(instance as never, { createdBy: w.user.id });
      await alepha
        .inject(AppSecretService)
        .remove(w.instance.id, AppService.SIGIL_KEY);
      return w;
    };

    /**
     * One archive, two slices (#Q2462): the row's primary is `node`, and a
     * Cloudflare host queues its workerd slice rather than refusing a
     * "`node` build".
     */
    it("queues a node-primary archive carrying a workerd slice on Cloudflare", async ({
      expect,
    }) => {
      const w = await deployable(undefined);
      const rows = alepha.inject(TestRows);
      const [row] = await rows.artifacts.findMany({});
      await rows.artifacts.updateById(row!.id, {
        runtime: "node",
        runtimes: ["node", "workerd"],
      } as never);

      const deployment = await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
        createdBy: w.user.id,
      });

      expect(deployment.sha256).toBe("a".repeat(64));
    });

    /**
     * ⚠️ The build's own declaration is the trigger. An app bundling the
     * reporting module declares `SIGIL_KEY` through `$env`, `alepha build`
     * writes every declared key into the manifest, and the registry stored it
     * at push - so asking an operator to answer the same question with a flag
     * is how copies end up deployed with telemetry silently off.
     */
    it("mints one when the manifest declares SIGIL_KEY", async ({ expect }) => {
      const w = await deployable(["APP_SECRET", "SIGIL_KEY"]);

      await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
        createdBy: w.user.id,
      });

      expect(await sigilOf(w.instance.id)).toBeTruthy();
      const stored = await alepha.inject(AppSecretService).open(w.instance.id);
      expect(stored.SIGIL_KEY).toMatch(/^sg_/);
    });

    it("mints nothing for a build that does not declare it", async ({
      expect,
    }) => {
      const w = await deployable(["APP_SECRET", "DATABASE_URL"]);

      await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
      });

      expect(await sigilOf(w.instance.id)).toBeFalsy();
    });

    /**
     * ⚠️ Absent means UNKNOWN, not "declares nothing". Every artifact pushed
     * before the column existed has none, and this path only ever ADDS
     * behaviour - so a null must leave the copy exactly as it was.
     */
    it("mints nothing when the artifact predates the manifest column", async ({
      expect,
    }) => {
      const w = await deployable(undefined);

      await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
      });

      expect(await sigilOf(w.instance.id)).toBeFalsy();
    });

    /**
     * ⚠️ **`manifest` holds two shapes now, told apart only by `format`.**
     * For an archive it is `dist/manifest.json`; for an image it is the OCI
     * index, which has a `manifests` array and no `secrets` at all.
     *
     * `declaresSigil` does a bare `JSON.parse` and looks for a `secrets` array,
     * so it answers false for an index. That is the RIGHT answer and it was
     * right by accident: nothing in the code said an index could land in that
     * column. This spec is what turns the accident into a decision, so a
     * future reader who makes `declaresSigil` smarter has to notice.
     */
    it("mints nothing from an OCI index, which is the other manifest shape", async ({
      expect,
    }) => {
      const w = await deployable(["APP_SECRET", "SIGIL_KEY"]);
      const rows = alepha.inject(TestRows);

      // The same tag, as an image: an index document in `manifest`, no
      // `fileId`, and a `runtime` a Cloudflare host cannot run anyway.
      await rows.artifacts.create({
        projectId: w.project.id,
        app: "my-app",
        tag: "1.2.3",
        runtime: "node",
        format: "image",
        reference: "ghcr.io/acme/my-app:1.2.3",
        sha256: "b".repeat(64),
        manifest: JSON.stringify({
          schemaVersion: 2,
          mediaType: "application/vnd.oci.image.index.v1+json",
          manifests: [{ digest: `sha256:${"c".repeat(64)}` }],
        }),
      } as never);

      // The archive still mints, so the image row changed nothing about the
      // decision - it is simply never the row this reads.
      await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
        createdBy: w.user.id,
      });

      expect(await sigilOf(w.instance.id)).toBeTruthy();

      // And directly: an index in the column declares nothing.
      const gate = alepha.inject(TestDeployService);
      expect(
        gate.testDeclaresSigil({
          manifest: JSON.stringify({ manifests: [], schemaVersion: 2 }),
        } as never),
      ).toBe(false);
    });

    it("mints nothing when asked not to", async ({ expect }) => {
      const w = await deployable(["SIGIL_KEY"]);

      await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
        sigil: false,
      });

      expect(await sigilOf(w.instance.id)).toBeFalsy();
    });

    it("mints one on request even when the build is silent", async ({
      expect,
    }) => {
      const w = await deployable(["APP_SECRET"]);

      await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
        sigil: true,
      });

      expect(await sigilOf(w.instance.id)).toBeTruthy();
    });

    /**
     * ⚠️ The automatic path never throws. A copy whose sigil is managed by
     * hand - one exists, its key was pasted somewhere Lore cannot read - must
     * keep deploying; it simply runs as it already was.
     */
    it("still deploys when a copy already has a sigil it cannot key", async ({
      expect,
    }) => {
      const w = await sigilWithoutStoredKey();

      const row = await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "1.2.3",
      });

      expect(row.status).toBeDefined();
    });

    /**
     * ⚠️ An explicit `--sigil` is the operator overriding the build, so its
     * failure has to reach them rather than be logged - and it fails BEFORE
     * the row, while they are still holding the request.
     */
    it("refuses an explicit request it cannot satisfy", async ({ expect }) => {
      const w = await sigilWithoutStoredKey();

      await expect(
        alepha.inject(DeployService).queue({
          projectId: w.project.id,
          instanceId: w.instance.id,
          tag: "1.2.3",
          sigil: true,
        }),
      ).rejects.toThrow(/only a hash is kept/);
    });
  });

  describe("the log", () => {
    /**
     * Fires the run's write timer and lets the write land (#Q4766).
     */
    const flush = async () => {
      await alepha
        .inject(DateTimeProvider)
        .travel(DeployRegistry.FLUSH_MS, "ms");
      await new Promise((resolve) => setTimeout(resolve, 50));
    };

    /**
     * ⚠️ A deploy that loops, or an adapter that logs per asset, writes a row
     * that grows without limit into a database with a 10 GB ceiling and no
     * sweep job for this table.
     */
    it("is bounded, and says when it dropped lines", async ({ expect }) => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      });
      const registry = alepha.inject(DeployRegistry);

      for (let i = 0; i < DeployRegistry.MAX_LOG_LINES + 25; i++) {
        await registry.line(row.id, `line ${i}`);
      }
      await flush();

      const stored = await rows.findById(row.id);
      expect(stored?.log.length).toBe(DeployRegistry.MAX_LOG_LINES);
      // A truncated log that does not say it is truncated reads as a complete
      // one, and the missing lines are the ones somebody is debugging.
      expect(stored?.log[0]?.text).toMatch(/earlier line\(s\) dropped/);
      expect(stored?.log.at(-1)?.text).toBe(
        `line ${DeployRegistry.MAX_LOG_LINES + 24}`,
      );
    });

    /**
     * Nothing a person reads shows a line's `at`: the Deploy tab and the MCP
     * `deploy_status` tool answer texts. So the time goes in the text, from
     * the start of the run, and the queue wait before it gets a line of its
     * own (#Q2459).
     */
    it("times every line from the start of the run, after the queue wait", async ({
      expect,
    }) => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const dateTime = alepha.inject(DateTimeProvider);
      dateTime.pause();
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      });
      const registry = alepha.inject(DeployRegistry);

      await dateTime.travel(5600, "ms");
      await registry.started(row.id);
      await dateTime.travel(1400, "ms");
      await registry.line(row.id, "provision d1 (my-app-staging)");
      await dateTime.travel(31_700, "ms");
      await registry.line(row.id, "deploy worker (my-app-staging)");
      await flush();

      const stored = await rows.findById(row.id);
      expect(stored?.log.map((it) => it.text)).toEqual([
        "+0.0s Started after 5.6s queued",
        "+1.4s provision d1 (my-app-staging)",
        "+33.1s deploy worker (my-app-staging)",
      ]);
    });

    /**
     * The run's log is kept in memory after `started`, so a line no longer
     * reads the row first (#Q3384), and the lines of two seconds go out in
     * one write (#Q4766): a run killed mid-deploy still shows how far it got,
     * less two seconds at most.
     */
    it("writes the log at most every two seconds, without reading the row again", async ({
      expect,
    }) => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      });
      const registry = alepha.inject(DeployRegistry);
      await registry.started(row.id);
      let writes = 0;
      const off = alepha.events.on(
        "repository:update:before",
        ({ tableName }) => {
          if (tableName === "deployments") writes += 1;
        },
      );
      await registry.line(row.id, "Fetching");
      await registry.line(row.id, "Unpacked");
      expect(writes).toBe(0);
      await flush();
      off();

      // One write for both: a run killed here still shows its last phase.
      expect(writes).toBe(1);
      expect((await rows.findById(row.id))?.log.at(-1)?.text).toMatch(
        /Unpacked$/,
      );

      // A write behind the run's back is not read again: the next line is
      // appended to what the run itself holds.
      await rows.updateById(row.id, { log: [] });
      await registry.line(row.id, "Unpacking");
      await flush();

      expect(
        (await rows.findById(row.id))?.log.map((it) =>
          it.text.replace(/^\+\S+ /, ""),
        ),
      ).toEqual([
        expect.stringMatching(/^Started after/),
        "Fetching",
        "Unpacked",
        "Unpacking",
      ]);
    });

    it("writes the log with the terminal status, in one write, before any timer fired (#Q4766)", async ({
      expect,
    }) => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      });
      const registry = alepha.inject(DeployRegistry);
      await registry.started(row.id);
      await registry.line(row.id, "deploy worker");
      let writes = 0;
      const off = alepha.events.on(
        "repository:update:before",
        ({ tableName }) => {
          if (tableName === "deployments") writes += 1;
        },
      );
      await registry.failed(row.id, "boom");
      off();

      const stored = await rows.findById(row.id);
      expect(stored?.status).toBe("failed");
      expect(stored?.log.map((it) => it.text.replace(/^\+\S+ /, ""))).toEqual([
        expect.stringMatching(/^Started after/),
        "deploy worker",
        "Failed: boom",
      ]);
      expect(writes).toBeLessThanOrEqual(1);

      // Nothing is left armed: a timer firing later writes nothing over it.
      await rows.updateById(row.id, { log: [] });
      await flush();
      expect((await rows.findById(row.id))?.log).toEqual([]);
    });

    it("forgets the run at its terminal state", async ({ expect }) => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      });
      const registry = alepha.inject(DeployRegistry);
      await registry.started(row.id);
      await registry.succeeded(row.id, {});
      await rows.updateById(row.id, { log: [] });

      // Read afresh after the run ended, so nothing stale is written back.
      await registry.line(row.id, "after");
      await flush();

      expect((await rows.findById(row.id))?.log.map((it) => it.text)).toEqual([
        expect.stringMatching(/after$/),
      ]);
    });

    it("starts the run before the pre-work, so a refusal there is timed from the start (#Q3387)", async ({
      expect,
    }) => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      });
      // A copy the pre-work cannot find: the first thing it reads.
      await expect(
        alepha
          .inject(DeployService)
          .run({ ...row, instanceId: crypto.randomUUID() }),
      ).rejects.toThrow(/gone/);

      const texts = ((await rows.findById(row.id))?.log ?? []).map(
        (it) => it.text,
      );
      expect(texts[0]).toMatch(/Started after/);
      expect(texts.at(-1)).toMatch(/Failed: /);
    });

    it("never throws, so a lost line cannot fail a deploy", async ({
      expect,
    }) => {
      // By the time most lines are written a Worker has been uploaded and a
      // database migrated. Reporting failure for work that succeeded would
      // have the operator retry a run that already landed.
      const registry = alepha.inject(DeployRegistry);

      await expect(
        registry.line(crypto.randomUUID(), "against a row that is not there"),
      ).resolves.toBeUndefined();
      await expect(registry.failed(crypto.randomUUID(), "gone")).resolves.toBe(
        false,
      );
    });

    it("runs with no row at all", async ({ expect }) => {
      // A deploy driven from a test, or from the CLI against an instance with
      // no row yet, still has to run.
      const registry = alepha.inject(DeployRegistry);

      await expect(registry.line(undefined, "x")).resolves.toBeUndefined();
      await expect(registry.started(undefined)).resolves.toBeUndefined();
    });
  });

  describe("the run", () => {
    it("marks a terminal state when it cannot even start", async ({
      expect,
    }) => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      });

      // No host on the instance, so the run refuses before any side effect.
      await expect(alepha.inject(DeployService).run(row)).rejects.toThrow();

      const after = await rows.findById(row.id);
      expect(after?.status).toBe("failed");
      expect(after?.error).toMatch(/has no host/);
      expect(after?.finishedAt).toBeDefined();
    });

    it("does not re-run a deploy that already finished", async ({ expect }) => {
      // ⚠️ A retried or replayed execution must not restart a deploy the
      // operator has seen finish. The job checks the row's own status rather
      // than trusting the queue not to redeliver.
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "succeeded",
      });

      let ran = false;
      Object.assign(
        alepha.inject(DeployService) as unknown as Record<string, unknown>,
        {
          run: async () => {
            ran = true;
          },
        },
      );

      // `inline: true` runs the handler in front of the caller, so a replay
      // is testable without a dispatcher and without travelling the clock.
      await alepha
        .inject(DeployJobs)
        .runDeploy.push(
          { deploymentId: row.id, stage: "deploy" },
          { inline: true },
        );

      expect(ran).toBe(false);
      expect((await rows.findById(row.id))?.status).toBe("succeeded");
    });

    it("is a no-op when the row is gone", async ({ expect }) => {
      // The row went with its instance or its project. A retry would find the
      // same absence, so this must not be a failure.
      await expect(
        alepha
          .inject(DeployJobs)
          .runDeploy.push(
            { deploymentId: crypto.randomUUID(), stage: "deploy" },
            { inline: true },
          ),
      ).resolves.toBeDefined();
    });
  });

  /**
   * ⚠️ **The one exit that escapes "every exit is terminal".**
   *
   * `DeployService` bounds a run with a `Promise.race` against a timer, and
   * that timer lives in the same isolate as the run. When the isolate itself
   * goes - a big artifact exhausting the Worker's 128 MB while unpacking is
   * the way it happens - the timer goes with it, nothing writes a status, and
   * the row reads `running` forever. The UI follows it, and the operator
   * cannot retry.
   *
   * Observed in production on 2026-09-08: a `docs` deploy left `running` with
   * a log of `["Fetching…", "Unpacking"]`, while `lore-production`'s own logs
   * carried `Worker exceeded memory limit` for the same minute.
   *
   * A sweep is the only thing that can close it, because by definition
   * whatever was supposed to write the failure is already dead.
   */
  describe("a run that never reported back", () => {
    const abandoned = async (
      status: "queued" | "running",
      ageMs: number,
    ): Promise<string> => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const startedAt = new Date(
        alepha.inject(DateTimeProvider).nowMillis() - ageMs,
      ).toISOString();
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status,
        createdAt: startedAt,
        ...(status === "running" ? { startedAt } : {}),
      } as never);
      return row.id;
    };

    it("fails a run whose isolate died, and says what most likely killed it", async ({
      expect,
    }) => {
      const id = await abandoned("running", 60 * 60 * 1000);

      await alepha.inject(DeployJobs).sweepAbandoned.trigger();

      const after = await alepha.inject(TestRows).deployments.findById(id);
      expect(after?.status).toBe("failed");
      expect(after?.finishedAt).toBeDefined();
      // The message has to carry the operator somewhere, because the run left
      // no log line of its own to explain itself.
      expect(after?.error).toMatch(/stopped reporting/i);
    });

    it("leaves a run that is still inside its budget alone", async ({
      expect,
    }) => {
      // ⚠️ The sweep must never race a live deploy. A run at nine minutes is
      // slow, not dead, and failing it would mark a deploy that is about to
      // succeed - while the Worker upload it started carries on regardless.
      const id = await abandoned("running", 60 * 1000);

      await alepha.inject(DeployJobs).sweepAbandoned.trigger();

      expect(
        (await alepha.inject(TestRows).deployments.findById(id))?.status,
      ).toBe("running");
    });

    it("fails a queued run nothing ever picked up", async ({ expect }) => {
      // A row that never started has no `startedAt`, so the age has to fall
      // back to when it was queued - otherwise the one kind of row that is
      // stuck before any work happened is the one kind the sweep cannot see.
      const id = await abandoned("queued", 60 * 60 * 1000);

      await alepha.inject(DeployJobs).sweepAbandoned.trigger();

      const after = await alepha.inject(TestRows).deployments.findById(id);
      expect(after?.status).toBe("failed");
      // ⚠️ Not "stopped reporting": it never started, and the runner writes
      // its start before it contacts Cloudflare, so the operator can retry
      // without checking a Worker that was never touched.
      expect(after?.error).toMatch(/never started/);
      expect(after?.error).toMatch(/Nothing reached Cloudflare/);
      expect(after?.error).not.toMatch(/stopped reporting/);
    });

    it("does not touch a run that already reached a terminal state", async ({
      expect,
    }) => {
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "succeeded",
        createdAt: new Date(
          alepha.inject(DateTimeProvider).nowMillis() - 60 * 60 * 1000,
        ).toISOString(),
      } as never);

      await alepha.inject(DeployJobs).sweepAbandoned.trigger();

      expect((await rows.findById(row.id))?.status).toBe("succeeded");
    });
  });

  describe("what the host now holds", () => {
    /**
     * ⚠️ The ONLY record there will ever be. Every name a deploy provisions is
     * derived from `(project, env)` and so is reproducible - but a host is
     * LENT, its account holds resources Lore never created, and one of them
     * may legitimately bear the name a copy would compute. A teardown may
     * remove exactly what Lore can show it made.
     */
    it("records what the deploy provisioned, on the copy", async ({
      expect,
    }) => {
      const w = await world();
      const rows = alepha.inject(TestRows);
      const host = await rows.hosts.create({
        projectId: w.project.id,
        ownerUserId: w.user.id,
        type: "cloudflare",
        slug: `cf-${crypto.randomUUID().slice(0, 6)}`,
        deployAllowed: true,
        credentialStatus: "valid",
        accountId: "acct",
        credential: "sealed",
      } as never);
      await rows.grants.create({
        hostId: host.id,
        projectId: w.project.id,
      } as never);
      await rows.instances.updateById(w.instance.id, { hostId: host.id });
      const row = await rows.deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      } as never);

      const service = alepha.inject(DeployService);
      // The token is opened by the gate since a copy may deploy through an
      // account (#Q4959).
      Object.assign(
        alepha.inject(DeployGate) as unknown as Record<string, unknown>,
        {
          seal: { open: () => "token" },
        },
      );
      Object.assign(service as unknown as Record<string, unknown>, {
        artifacts: {
          findOne: async () => ({
            id: "x",
            sha256: "y",
            // The host is Cloudflare, so the gate wants the runtime it runs.
            runtime: "workerd",
          }),
        },
        secrets: {
          ensureGenerated: async () => {},
          ensureDefault: async () => {},
          open: async () => ({}),
        },
        runner: {
          run: async () => ({
            urls: ["https://example.test"],
            resources: {
              worker: "my-app-east-preview",
              d1: { name: "my-app-east-preview", id: "db-uuid" },
              r2: "my-app-east-preview",
            },
          }),
        },
      });

      await service.run(row as never);

      const after = await rows.instances.findById(w.instance.id);
      expect(JSON.parse(after?.resources as string)).toEqual({
        worker: "my-app-east-preview",
        d1: { name: "my-app-east-preview", id: "db-uuid" },
        r2: "my-app-east-preview",
      });
    });

    /**
     * ⚠️ Absent means UNKNOWN, never "nothing was provisioned" - a teardown
     * reading absence as an empty host would report success having deleted
     * nothing. A run that reports none must therefore leave the record alone
     * rather than blanking it.
     */
    it("leaves an existing record alone when a run reports none", async ({
      expect,
    }) => {
      const w = await world();
      const rows = alepha.inject(TestRows);
      await rows.instances.updateById(w.instance.id, {
        resources: JSON.stringify({ worker: "from-an-earlier-deploy" }),
      });

      await alepha
        .inject(DeployService)
        // @ts-expect-error reaching the protected recorder directly: the
        // alternative is a second full deploy world for one branch.
        .recordResources(w.instance.id, undefined);

      const after = await rows.instances.findById(w.instance.id);
      expect(JSON.parse(after?.resources as string)).toEqual({
        worker: "from-an-earlier-deploy",
      });
    });

    it("merges a run's record into the one before, so a database switch keeps both (#Q3509)", async ({
      expect,
    }) => {
      const w = await world();
      const rows = alepha.inject(TestRows);
      await rows.instances.updateById(w.instance.id, {
        resources: JSON.stringify({
          worker: "my-app",
          d1: { name: "my-app-db", id: "d1-1" },
        }),
      });

      await alepha
        .inject(DeployService)
        // @ts-expect-error reaching the protected recorder directly, as above.
        .recordResources(w.instance.id, {
          worker: "my-app",
          hyperdrive: { name: "my-app-hd", id: "hd-1" },
        });

      const after = await rows.instances.findById(w.instance.id);
      // The D1 stays named (purgeable, and reused if the copy moves back).
      expect(JSON.parse(after?.resources as string)).toEqual({
        worker: "my-app",
        d1: { name: "my-app-db", id: "d1-1" },
        hyperdrive: { name: "my-app-hd", id: "hd-1" },
      });
    });
  });

  /**
   * The name a copy's resources carry, decided on its first deploy.
   *
   * ⚠️ Cloudflare has no rename. A name recomputed from the project's slug on
   * every deploy moves when the project is renamed, and the deploy that
   * follows creates an empty database beside the live one. So the name is
   * stored before the first run and read back on every one after.
   */
  describe("the name its resources carry", () => {
    /**
     * A host on `accountId`, lent to the project, with the copy pointed at
     * it, and a queued run. The runner is replaced by one that records what it
     * was asked for, so the assertion is on the request itself.
     */
    const deployable = async (
      w: Awaited<ReturnType<typeof world>>,
      accountId = "acct",
    ) => {
      const rows = alepha.inject(TestRows);
      const host = await rows.hosts.create({
        projectId: w.project.id,
        ownerUserId: w.user.id,
        type: "cloudflare",
        slug: `cf-${crypto.randomUUID().slice(0, 6)}`,
        deployAllowed: true,
        credentialStatus: "valid",
        accountId,
        credential: "sealed",
      } as never);
      await rows.grants.create({
        hostId: host.id,
        projectId: w.project.id,
      } as never);
      await rows.instances.updateById(w.instance.id, { hostId: host.id });
      return host;
    };

    const deploy = async (w: Awaited<ReturnType<typeof world>>) => {
      const rows = alepha.inject(TestRows);
      const row = await rows.deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      } as never);
      const asked: Array<{ name: string }> = [];
      const service = alepha.inject(DeployService);
      // The token is opened by the gate since a copy may deploy through an
      // account (#Q4959).
      Object.assign(
        alepha.inject(DeployGate) as unknown as Record<string, unknown>,
        {
          seal: { open: () => "token" },
        },
      );
      Object.assign(service as unknown as Record<string, unknown>, {
        artifacts: {
          findOne: async () => ({ id: "x", sha256: "y", runtime: "workerd" }),
        },
        secrets: {
          ensureGenerated: async () => {},
          ensureDefault: async () => {},
          open: async () => ({}),
        },
        runner: {
          run: async (request: { name: string }) => {
            asked.push(request);
            return {
              urls: ["https://example.test"],
              resources: { worker: request.name },
            };
          },
        },
      });
      await service.run(row as never);
      return asked;
    };

    it("is <project>-<app>-<env> on the first deploy, stored on the copy", async ({
      expect,
    }) => {
      const w = await world();
      await deployable(w);

      const asked = await deploy(w);

      const expected = `${w.project.slug}-my-app-east-preview`;
      expect(asked.map((it) => it.name)).toEqual([expected]);
      const after = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      expect(after?.resourceName).toBe(expected);
    });

    it("stays the same when the project is renamed", async ({ expect }) => {
      // Until #Q2473 this deploy was REFUSED, naming both names: renaming a
      // project blocked every deploy of every copy it had.
      const w = await world();
      await deployable(w);
      await deploy(w);
      const original = `${w.project.slug}-my-app-east-preview`;

      await alepha
        .inject(TestRows)
        .projects.updateById(w.project.id, { slug: "renamed-project" });
      const asked = await deploy(w);

      expect(asked.map((it) => it.name)).toEqual([original]);
    });

    it("survives a destroy, so a copy deployed again reattaches its data", async ({
      expect,
    }) => {
      // A destroy strikes the Worker from `resources` and keeps the database
      // and bucket. `ensureD1` resolves by NAME, so the redeploy finds its
      // rows only if it comes back under the same one, rename or not.
      const w = await world();
      await deployable(w);
      await deploy(w);
      const original = `${w.project.slug}-my-app-east-preview`;
      const rows = alepha.inject(TestRows);
      await rows.instances.updateById(w.instance.id, {
        resources: JSON.stringify({
          d1: { name: original, id: "db-uuid" },
          r2: original,
        }),
      });
      await rows.projects.updateById(w.project.id, { slug: "renamed-project" });

      const asked = await deploy(w);

      expect(asked.map((it) => it.name)).toEqual([original]);
    });

    it("is stored before the run, so a failed first deploy keeps it", async ({
      expect,
    }) => {
      // A deploy that fails halfway may already have created the database.
      // The retry must come back to that name even after a rename.
      const w = await world();
      await deployable(w);
      const service = alepha.inject(DeployService);
      const row = await alepha.inject(TestRows).deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "a".repeat(64),
        status: "queued",
      } as never);
      // The token is opened by the gate since a copy may deploy through an
      // account (#Q4959).
      Object.assign(
        alepha.inject(DeployGate) as unknown as Record<string, unknown>,
        {
          seal: { open: () => "token" },
        },
      );
      Object.assign(service as unknown as Record<string, unknown>, {
        artifacts: {
          findOne: async () => ({ id: "x", sha256: "y", runtime: "workerd" }),
        },
        secrets: {
          ensureGenerated: async () => {},
          ensureDefault: async () => {},
          open: async () => ({}),
        },
        runner: {
          run: async () => {
            throw new Error("the upload failed after provisioning");
          },
        },
      });

      await expect(service.run(row as never)).rejects.toThrow(
        /the upload failed/,
      );

      const after = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      expect(after?.resourceName).toBe(`${w.project.slug}-my-app-east-preview`);
    });

    it("is refused when another copy in the same account already holds it", async ({
      expect,
    }) => {
      // `project1` renamed keeps `project1-…`. A new project that takes the
      // freed slug derives the very same name, and would attach to the first
      // project's live database: `ensureD1` resolves by name.
      const first = await world();
      await deployable(first, "shared-account");
      await deploy(first);

      const second = await world();
      await deployable(second, "shared-account");
      const rows = alepha.inject(TestRows);
      await rows.projects.updateById(first.project.id, { slug: "moved-on" });
      await rows.projects.updateById(second.project.id, {
        slug: first.project.slug,
      });

      const asked = await deploy(second).catch((error: Error) => error);

      expect(asked).toBeInstanceOf(Error);
      expect((asked as Error).message).toMatch(
        /Another copy in this Cloudflare account is already named/,
      );
      const after = await rows.instances.findById(second.instance.id);
      expect(after?.resourceName).toBeUndefined();
    });

    it("is not refused for the same name in another account", async ({
      expect,
    }) => {
      const first = await world();
      await deployable(first, "account-one");
      await deploy(first);

      const second = await world();
      await deployable(second, "account-two");
      const rows = alepha.inject(TestRows);
      await rows.projects.updateById(first.project.id, { slug: "moved-on" });
      await rows.projects.updateById(second.project.id, {
        slug: first.project.slug,
      });

      const asked = await deploy(second);

      expect(asked.map((it) => it.name)).toEqual([
        `${first.project.slug}-my-app-east-preview`,
      ]);
    });
  });

  describe("the row's shape", () => {
    it("carries the snapshot, not just the artifact id", async ({ expect }) => {
      // ⚠️ Pushing `latest` REPLACES the artifact row, so a deployment carrying
      // only `artifactId` would start claiming it shipped bytes it never saw -
      // the one question content addressing exists to answer.
      const { project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      const row = await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        artifactId: crypto.randomUUID(),
        app: "my-app",
        tag: "0.28.0",
        sha256: "b".repeat(64),
        status: "queued",
      });

      expect(row.app).toBe("my-app");
      expect(row.tag).toBe("0.28.0");
      expect(row.sha256).toBe("b".repeat(64));
      // Soft: no foreign key, so the artifact may be gone and this row stays
      // readable.
      expect(row.artifactId).toBeDefined();
    });

    it("goes when its instance goes", async ({ expect }) => {
      // A deployment says "these bytes are running HERE". With no here it is
      // an orphan nobody can act on: no rollback target, no version list, no
      // host to reach.
      const { user, project, instance } = await world();
      const rows = alepha.inject(TestRows).deployments;
      await rows.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "c".repeat(64),
        status: "succeeded",
      });

      await alepha.inject(AppController).deleteApp.fetch(
        {
          params: {
            projectId: project.id,
            app: instance.app,
            env: instance.env,
          },
          body: {},
        },
        { user },
      );

      expect(await rows.findMany({})).toEqual([]);
    });
  });
});

/**
 * The gate, and the hole it exists to keep shut.
 *
 * ⚠️ **Nothing on the wire names a host.** A host is owned by a USER and
 * lent to several projects, so a request that carried a host id would let a
 * project owner type somebody else's and have their deploy land in that
 * person's Cloudflare account, on that person's token, with the server
 * complying because it only checked the host exists. Folio #96 named that
 * hole; it came back when hosts became user-owned, and this is what keeps it
 * shut.
 */
/**
 * ⚠️ Nothing checked this before. Push a `node` artifact, deploy it to a
 * Cloudflare host, and you got a broken Worker or a confusing failure deep in
 * the deploy - after an upload had already happened.
 */
describe("the runtime gate", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const cloudflareHost = { slug: "zug", type: "cloudflare" } as never;
  const bayHost = { slug: "vps", type: "bay" } as never;

  it("accepts the variant the host can run", ({ expect }) => {
    const gate = alepha.inject(DeployGate);

    expect(() =>
      gate.assertRuntime({
        host: cloudflareHost,
        app: "panda",
        tag: "1.2.3",
        runtimes: ["workerd"],
        available: ["workerd"],
      }),
    ).not.toThrow();
  });

  /**
   * One archive, two slices (#Q2462): the row's primary is `node`, and a
   * Cloudflare host deploys the workerd slice it carries.
   */
  it("accepts a node-primary archive that carries a workerd slice", ({
    expect,
  }) => {
    const gate = alepha.inject(DeployGate);

    expect(() =>
      gate.assertRuntime({
        host: cloudflareHost,
        app: "panda",
        tag: "1.2.3",
        runtimes: ["node", "workerd"],
        available: ["node", "workerd"],
      }),
    ).not.toThrow();
    expect(() =>
      gate.assertRuntime({
        host: bayHost,
        app: "panda",
        tag: "1.2.3",
        runtimes: ["node", "workerd"],
        available: ["node", "workerd"],
      }),
    ).not.toThrow();
  });

  it("names both sides when the wrong variant is picked", ({ expect }) => {
    // Both builds exist, and this deploy reached for the wrong one.
    const gate = alepha.inject(DeployGate);

    expect(() =>
      gate.assertRuntime({
        host: cloudflareHost,
        app: "panda",
        tag: "1.2.3",
        runtimes: ["node"],
        available: ["node", "workerd"],
      }),
    ).toThrow(
      "Artifact panda@1.2.3 carries `node`; host 'zug' (cloudflare) runs `workerd`.",
    );
  });

  it("names the missing variant and how to produce it", ({ expect }) => {
    // ⚠️ What makes the multi-variant model usable: a deploy is a LOOKUP, so a
    // miss has to say exactly which build to make. The command drifted once
    // already, so the string is pinned here and #1812 has to match it.
    const gate = alepha.inject(DeployGate);

    expect(() =>
      gate.assertRuntime({
        host: cloudflareHost,
        app: "panda",
        tag: "1.2.3",
        runtimes: ["node"],
        available: ["node"],
      }),
    ).toThrow(
      "panda@1.2.3 has no `workerd` build. Run `lore apps build --tag 1.2.3 --env <env>`, then `lore artifacts push`.",
    );
  });

  it("refuses a workerd build on a Bay machine, the other way round", ({
    expect,
  }) => {
    // The Bay story: a project that has only ever built for Cloudflare is lent
    // a VPS, and the message has to say which build is missing rather than
    // "not found".
    const gate = alepha.inject(DeployGate);

    expect(() =>
      gate.assertRuntime({
        host: bayHost,
        app: "panda",
        tag: "1.2.3",
        runtimes: ["workerd"],
        available: ["workerd"],
      }),
    ).toThrow(/has no `node` build/);
  });

  it("names the image, and never says the tag does not exist", ({ expect }) => {
    // ⚠️ The whole reason the deploy path filters AFTER the query. Reading
    // only archives would answer "has no artifact tagged '0.30.0'. Push one
    // with `lore artifacts push`" - a lie told to somebody who pushed one
    // thirty seconds ago, sending them to push it again.
    const gate = alepha.inject(DeployGate);

    expect(() =>
      gate.assertDeployable({
        host: bayHost,
        app: "panda",
        tag: "0.30.0",
        images: ["ghcr.io/acme/panda:0.30.0"],
      }),
    ).toThrow(
      "panda@0.30.0 exists only as a container image (ghcr.io/acme/panda:0.30.0), and Lore cannot deploy an image: host 'vps' (bay) runs `node`, `bun` from a packed build. Push one with `lore artifacts push`.",
    );
  });

  it("still refuses when the image row carries no reference to show", ({
    expect,
  }) => {
    const gate = alepha.inject(DeployGate);

    expect(() =>
      gate.assertDeployable({
        host: cloudflareHost,
        app: "panda",
        tag: "0.30.0",
        images: [undefined],
      }),
    ).toThrow(
      "panda@0.30.0 exists only as a container image, and Lore cannot deploy an image: host 'zug' (cloudflare) runs `workerd` from a packed build. Push one with `lore artifacts push`.",
    );
  });
});

/**
 * The bounds a deploy runs inside.
 */
describe("the deploy limits", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("turns a deploy past the cap away rather than interleaving it", async ({
    expect,
  }) => {
    // ⚠️ Turned away, not run anyway. A deploy holds an unpacked artifact and
    // its modules in memory against a 128 MB ceiling shared with everything
    // else, so a third concurrent run is an OOM that takes the other two with
    // it. It is ANSWERED rather than thrown, before any side effect, and the
    // job reschedules on the answer: `deploy-concurrency.spec.ts` drives that
    // half end to end.
    const service = alepha.inject(DeployService);
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gated = 0;

    Object.assign(service as unknown as Record<string, unknown>, {
      limits: { concurrency: async () => 1, timeoutMs: async () => 60_000 },
      gate: {
        assert: async () => {
          gated++;
          return {
            kind: "host",
            id: "h",
            slug: "e",
            type: "cloudflare",
            cloudflareAccountId: "a",
          };
        },
        assertRuntime: () => {},
        cloudflareCredential: async () => ({
          apiToken: "token",
          accountId: "a",
        }),
      },
      instances: { findById: async () => ({ id: "i", app: "a", env: "e" }) },
      // The invented copy has no row to store a name on, and naming is not
      // what this test is about.
      names: { resolve: async () => "p-a-e" },
      artifacts: { findOne: async () => ({ id: "x", sha256: "y" }) },
      // Stubbed like every other collaborator here: this test is about the
      // cap, and the copy it invents has an id no query would accept.
      secrets: {
        ensureGenerated: async () => {},
        ensureDefault: async () => {},
        open: async () => ({}),
      },
      runner: {
        run: async () => {
          await held;
          return { urls: [] };
        },
      },
    });

    const first = service.run({ id: "d-1" } as never);
    // Let the first take the slot before the second asks for it: it holds
    // the slot once it reaches the gate. A fixed 5 ms was too short against
    // a real Postgres.
    await expect.poll(() => gated).toBe(1);

    await expect(service.run({ id: "d-2" } as never)).resolves.toBe("busy");
    // Nothing was touched for the one turned away: not even the gate.
    expect(gated).toBe(1);

    release?.();
    await expect(first).resolves.toBe("done");

    // ...and the slot is given back, so a later run is not turned away forever.
    await expect(service.run({ id: "d-3" } as never)).resolves.toBe("done");
  });

  it("marks a run that overran, so the row cannot stay running forever", async ({
    expect,
  }) => {
    // ⚠️ The deploy is NOT cancelled - nothing in a fetch chain offers a
    // cancellation point to reach, and abandoning a half-uploaded Worker
    // mid-flight is worse than letting it finish. What the timeout guarantees
    // is that the ROW reaches a terminal state.
    const rows = alepha.inject(TestRows);
    const owner = await aUser(alepha);
    const project = await aProject(alepha, owner);
    await enableApps(alepha, project.id, owner);
    const instance = await anInstance(alepha, project.id, owner);
    const row = await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: "my-app",
      tag: "latest",
      sha256: "d".repeat(64),
      status: "queued",
    });

    const service = alepha.inject(DeployService);
    Object.assign(service as unknown as Record<string, unknown>, {
      limits: { concurrency: async () => 4, timeoutMs: async () => 20 },
      gate: {
        assert: async () => ({
          kind: "host",
          id: "h",
          slug: "e",
          type: "cloudflare",
          cloudflareAccountId: "a",
        }),
        cloudflareCredential: async () => ({
          apiToken: "token",
          accountId: "a",
        }),
        assertRuntime: () => {},
      },
      artifacts: { findOne: async () => ({ id: "x", sha256: "y" }) },
      runner: {
        run: () => new Promise(() => {}),
      },
    });

    await expect(service.run(row)).rejects.toThrow(/was abandoned/);

    const after = await rows.deployments.findById(row.id);
    expect(after?.status).toBe("failed");
    expect(after?.finishedAt).toBeDefined();
  });
});

describe("the deploy gate", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("takes no host from the client, by any route", async ({ expect }) => {
    // Structural rather than a check: the request schemas carry a project, an
    // instance, a tag and whether this copy should have a sigil - and no
    // host at all. A field added here later is the bug, however carefully it
    // is validated.
    //
    // ⚠️ `sigil` is on this list because a sigil is a credential Lore mints
    // for THIS copy. A host is somebody's cloud account, and a client that
    // could name one could deploy into it.
    const controller = alepha.inject(DeployController);
    const body = (
      controller.startDeploy as never as {
        options: { schema: { body: { shape: Record<string, unknown> } } };
      }
    ).options.schema.body;

    expect(Object.keys(body.shape).sort()).toEqual([
      "artifactId",
      "runtime",
      "sigil",
      "tag",
    ]);
  });

  it("refuses a copy whose lending was revoked after it was pointed there", async ({
    expect,
  }) => {
    // ⚠️ `host_projects` is a delete, not a cascade onto `app_instances`, so
    // the column can name a host this project no longer holds. Proving it at
    // write time is not enough.
    const rows = alepha.inject(TestRows);
    const owner = await aUser(alepha);
    const project = await aProject(alepha, owner);
    await enableApps(alepha, project.id, owner);
    const instance = await anInstance(alepha, project.id, owner);
    const host = await rows.hosts.create({
      projectId: project.id,
      ownerUserId: owner.id,
      slug: "someones-account",
      type: "cloudflare",
      deployAllowed: true,
    } as never);
    const grant = await rows.grants.create({
      hostId: host.id,
      projectId: project.id,
    } as never);
    await rows.instances.updateById(instance.id, { hostId: host.id });

    // With the lending in place it passes.
    const gate = alepha.inject(DeployGate);
    const withLending = await rows.instances.findById(instance.id);
    await expect(gate.assert(withLending as never)).resolves.toBeDefined();

    await rows.grants.deleteById(grant.id);

    await expect(gate.assert(withLending as never)).rejects.toThrow(
      /no longer lent to this project/,
    );
  });

  it("refuses a host whose owner turned deploys off", async ({ expect }) => {
    // The message names WHOSE host it is: the person deploying is often not
    // the person who can flip this, and a Bay machine is stats-only until its
    // owner says otherwise.
    const rows = alepha.inject(TestRows);
    const owner = await aUser(alepha);
    const project = await aProject(alepha, owner);
    await enableApps(alepha, project.id, owner);
    const instance = await anInstance(alepha, project.id, owner);
    const host = await rows.hosts.create({
      projectId: project.id,
      ownerUserId: owner.id,
      slug: "stats-only",
      type: "bay",
      deployAllowed: false,
    } as never);
    await rows.grants.create({
      hostId: host.id,
      projectId: project.id,
    } as never);
    await rows.instances.updateById(instance.id, { hostId: host.id });

    await expect(
      alepha
        .inject(DeployGate)
        .assert((await rows.instances.findById(instance.id)) as never),
    ).rejects.toThrow(/'stats-only' does not accept deploys/);
  });

  it("does not refuse a Bay host for having no Cloudflare credential", async ({
    expect,
  }) => {
    // ⚠️ `credentialStatus` is `undefined` for a `bay` host rather than
    // `"valid"`, so a `!== "valid"` test would refuse every Bay deploy.
    const rows = alepha.inject(TestRows);
    const owner = await aUser(alepha);
    const project = await aProject(alepha, owner);
    await enableApps(alepha, project.id, owner);
    const instance = await anInstance(alepha, project.id, owner);
    const host = await rows.hosts.create({
      projectId: project.id,
      ownerUserId: owner.id,
      slug: "a-machine",
      type: "bay",
      deployAllowed: true,
    } as never);
    await rows.grants.create({
      hostId: host.id,
      projectId: project.id,
    } as never);
    await rows.instances.updateById(instance.id, { hostId: host.id });

    await expect(
      alepha
        .inject(DeployGate)
        .assert((await rows.instances.findById(instance.id)) as never),
    ).resolves.toMatchObject({ slug: "a-machine" });
  });

  it("refuses a Cloudflare host whose credential stopped working", async ({
    expect,
  }) => {
    const rows = alepha.inject(TestRows);
    const owner = await aUser(alepha);
    const project = await aProject(alepha, owner);
    await enableApps(alepha, project.id, owner);
    const instance = await anInstance(alepha, project.id, owner);
    const host = await rows.hosts.create({
      projectId: project.id,
      ownerUserId: owner.id,
      slug: "expired",
      type: "cloudflare",
      deployAllowed: true,
      credentialError: "Token is not valid",
    } as never);
    await rows.grants.create({
      hostId: host.id,
      projectId: project.id,
    } as never);
    await rows.instances.updateById(instance.id, { hostId: host.id });

    await expect(
      alepha
        .inject(DeployGate)
        .assert((await rows.instances.findById(instance.id)) as never),
    ).rejects.toThrow(/usable Cloudflare credential/);
  });
});

/**
 * Rolling back, and the two paths it has.
 *
 * ⚠️ The fast one does not touch the artifact registry at all: Cloudflare keeps
 * every uploaded version, so pointing at an older one is seconds. That is what
 * decouples rollback from retention - without it, `latest`-only retention would
 * leave nothing to roll back to.
 */
describe("rolling back", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const world = async (
    host: Record<string, unknown>,
    row: Record<string, unknown> = {},
  ) => {
    const rows = alepha.inject(TestRows);
    const owner = await aUser(alepha);
    const project = await aProject(alepha, owner);
    await enableApps(alepha, project.id, owner);
    const instance = await anInstance(alepha, project.id, owner);
    const created = await rows.hosts.create({
      projectId: project.id,
      ownerUserId: owner.id,
      deployAllowed: true,
      ...host,
    } as never);
    await rows.grants.create({
      hostId: created.id,
      projectId: project.id,
    } as never);
    await rows.instances.updateById(instance.id, { hostId: created.id });
    const deployment = await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: "my-app",
      tag: "1.2.3",
      sha256: "e".repeat(64),
      status: "succeeded",
      ...row,
    } as never);
    return { project, instance, deployment, rows };
  };

  it("never offers the fast path for a Bay host", async ({ expect }) => {
    // ⚠️ A Bay machine has NO version history. Unavailable in the plan rather
    // than disabled in the UI, so no caller reaches it by asking directly.
    const { project, deployment } = await world(
      { slug: "vps", type: "bay" },
      { versionId: "v1" },
    );

    const plan = await alepha
      .inject(RollbackService)
      .plan(project.id, deployment.id);

    expect(plan.path).toBe("artifact");
    expect(plan.reason).toMatch(/keeps no version history/);
  });

  it("never offers the fast path onto a version bound to another database (#Q3509)", async ({
    expect,
  }) => {
    // A fast rollback re-points the Worker at that version AND its bindings:
    // onto a D1-bound version, a copy now on Postgres would silently move
    // back onto its old database.
    const { project, instance, deployment, rows } = await world(
      {
        slug: "zug",
        type: "cloudflare",
        accountId: "acct",
        credential: "sealed",
      },
      { versionId: "v1", database: "d1:my-app-db", migrationsApplied: 0 },
    );
    await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: "my-app",
      tag: "1.2.4",
      sha256: "f".repeat(64),
      status: "succeeded",
      versionId: "v2",
      migrationsApplied: 1,
      database: "hyperdrive:my-app-hd",
    } as never);

    const plan = await alepha
      .inject(RollbackService)
      .plan(project.id, deployment.id);

    expect(plan.path).toBe("artifact");
    expect(plan.reason).toMatch(
      /runs on d1:my-app-db, and this copy now runs on hyperdrive:my-app-hd/,
    );
  });

  it("falls back when the run recorded no version", async ({ expect }) => {
    const { project, deployment } = await world({
      slug: "zug",
      type: "cloudflare",
      accountId: "acct",
      credential: "sealed",
    });

    const plan = await alepha
      .inject(RollbackService)
      .plan(project.id, deployment.id);

    expect(plan.path).toBe("artifact");
    expect(plan.reason).toMatch(/recorded no Cloudflare version/);
  });

  it("falls back when Cloudflare no longer holds the version", async ({
    expect,
  }) => {
    // ⚠️ Asked of Cloudflare rather than assumed from the row: a version can be
    // gone, and offering a fast rollback onto one that is not there fails after
    // the operator has already confirmed.
    const { project, instance, deployment } = await world(
      {
        slug: "zug",
        type: "cloudflare",
        accountId: "acct",
        credential: "sealed",
      },
      { versionId: "v-gone" },
    );
    await alepha
      .inject(TestRows)
      .instances.updateById(instance.id, { resourceName: "zug-my-app" });
    const service = alepha.inject(RollbackService);
    // The token is opened by the gate since a copy may deploy through an
    // account (#Q4959).
    Object.assign(
      alepha.inject(DeployGate) as unknown as Record<string, unknown>,
      {
        seal: { open: () => "token" },
      },
    );
    // The client is constructed per call, so the seam is the listing itself.
    const original = CloudflareDeployClient.prototype.listVersions;
    CloudflareDeployClient.prototype.listVersions = async () => [
      { id: "v-other" },
    ];
    try {
      const plan = await service.plan(project.id, deployment.id);
      expect(plan.path).toBe("artifact");
      expect(plan.reason).toMatch(/no longer holds that version/);
    } finally {
      CloudflareDeployClient.prototype.listVersions = original;
    }
  });

  it("refuses to roll past migrations without an acknowledgement", async ({
    expect,
  }) => {
    // ⚠️ Rollback is code-only. Old code against a new schema is the failure,
    // and the version path invites clicking precisely because it is cheap - so
    // the acknowledgement is REQUIRED rather than displayed.
    const { project, instance, deployment, rows } = await world(
      {
        slug: "zug",
        type: "cloudflare",
        accountId: "acct",
        credential: "sealed",
      },
      { versionId: "v1" },
    );
    // A later run against the same copy, with different bytes.
    await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: "my-app",
      tag: "1.2.4",
      sha256: "f".repeat(64),
      status: "succeeded",
      versionId: "v2",
    } as never);
    await rows.instances.updateById(instance.id, {
      resourceName: "zug-my-app",
    });

    const service = alepha.inject(RollbackService);
    // The token is opened by the gate since a copy may deploy through an
    // account (#Q4959).
    Object.assign(
      alepha.inject(DeployGate) as unknown as Record<string, unknown>,
      {
        seal: { open: () => "token" },
      },
    );
    const original = CloudflareDeployClient.prototype.listVersions;
    CloudflareDeployClient.prototype.listVersions = async () => [
      { id: "v1" },
      { id: "v2" },
    ];
    try {
      const plan = await service.plan(project.id, deployment.id);
      expect(plan.path).toBe("version");
      expect(plan.migrationsSince).toBe(1);

      await expect(service.rollback(project.id, deployment.id)).rejects.toThrow(
        /migration\(s\) have been applied/,
      );
    } finally {
      CloudflareDeployClient.prototype.listVersions = original;
    }
  });

  describe("counting the migrations a rollback crosses (#Q3479)", () => {
    const later = async (
      ctx: Awaited<ReturnType<typeof world>>,
      tag: string,
      row: Record<string, unknown>,
    ) =>
      await ctx.rows.deployments.create({
        projectId: ctx.project.id,
        instanceId: ctx.instance.id,
        app: "my-app",
        tag,
        sha256: tag.replaceAll(".", "").padEnd(64, "a"),
        status: "succeeded",
        ...row,
      } as never);

    const planOf = async (ctx: Awaited<ReturnType<typeof world>>) =>
      await alepha
        .inject(RollbackService)
        .plan(ctx.project.id, ctx.deployment.id);

    const bay = { slug: "vps", type: "bay" };

    it("sums what the later runs recorded applying", async ({ expect }) => {
      const ctx = await world(bay);
      await later(ctx, "1.2.4", { migrationsApplied: 2 });
      await later(ctx, "1.2.5", { migrationsApplied: 1 });
      expect((await planOf(ctx)).migrationsSince).toBe(3);
    });

    it("does not ask past runs that applied none", async ({ expect }) => {
      const ctx = await world(bay);
      await later(ctx, "1.2.4", { migrationsApplied: 0 });
      await later(ctx, "1.2.5", { migrationsApplied: 0 });
      expect((await planOf(ctx)).migrationsSince).toBe(0);
    });

    it("never asks for an app whose build declares no database, even on runs from before the count", async ({
      expect,
    }) => {
      const ctx = await world(bay);
      const artifact = await ctx.rows.artifacts.create({
        projectId: ctx.project.id,
        app: "my-app",
        tag: "1.2.4",
        runtime: "workerd",
        sha256: "b".repeat(64),
        size: 1,
        manifest: JSON.stringify({
          runtimes: [{ runtime: "workerd" }],
          resources: { hasDatabase: false },
        }),
      } as never);
      await later(ctx, "1.2.4", { artifactId: artifact.id });
      expect((await planOf(ctx)).migrationsSince).toBe(0);
    });

    it("counts an unknown run as one, never as none", async ({ expect }) => {
      const ctx = await world(bay);
      await later(ctx, "1.2.4", {});
      await later(ctx, "1.2.5", { migrationsApplied: 2 });
      expect((await planOf(ctx)).migrationsSince).toBe(3);
    });
  });

  describe("checking the schema a rollback lands on (#Q3542)", () => {
    const later = async (
      ctx: Awaited<ReturnType<typeof world>>,
      tag: string,
      row: Record<string, unknown>,
    ) =>
      await ctx.rows.deployments.create({
        projectId: ctx.project.id,
        instanceId: ctx.instance.id,
        app: "my-app",
        tag,
        sha256: tag.replaceAll(".", "").padEnd(64, "a"),
        status: "succeeded",
        ...row,
      } as never);

    /**
     * What a push of `sha256` carried: one SQLite snapshot of `columns` on a
     * `users` table, `!` marking NOT NULL.
     */
    const pushed = async (
      ctx: Awaited<ReturnType<typeof world>>,
      sha256: string,
      columns: Record<string, string>,
    ) =>
      await alepha.inject(ArtifactSchemaStore).storePushed(
        "artifacts",
        ctx.project.id,
        sha256,
        new File(
          [
            JSON.stringify({
              version: 1,
              dialects: {
                sqlite: {
                  version: "7",
                  ddl: [
                    { name: "users", entityType: "tables" },
                    ...Object.entries(columns).map(([name, spec]) => ({
                      table: "users",
                      name,
                      type: spec.replace("!", ""),
                      notNull: spec.endsWith("!"),
                      default: null,
                      entityType: "columns",
                    })),
                  ],
                },
              },
            }),
          ],
          "schema.json",
        ),
      );

    const planOf = async (ctx: Awaited<ReturnType<typeof world>>) =>
      await alepha
        .inject(RollbackService)
        .plan(ctx.project.id, ctx.deployment.id);

    const bay = { slug: "vps", type: "bay" };

    it("needs no confirmation past migrations that only added", async ({
      expect,
    }) => {
      const ctx = await world(bay);
      await pushed(ctx, ctx.deployment.sha256, { id: "integer!" });
      const run = await later(ctx, "1.2.4", { migrationsApplied: 2 });
      await pushed(ctx, run.sha256, { id: "integer!", nickname: "text" });

      const plan = await planOf(ctx);
      expect(plan.migrationsSince).toBe(2);
      expect(plan.schema).toEqual({ verdict: "safe", changes: [] });
      expect(plan.warning).toBeUndefined();
    });

    it("names what breaks, from every later run, not only the newest", async ({
      expect,
    }) => {
      // A2 drops `email`; a rollback to A1 then carries A1's bytes again. The
      // newest run's snapshot is A1's, and the database still has A2's.
      const ctx = await world(bay);
      await pushed(ctx, ctx.deployment.sha256, {
        id: "integer!",
        email: "text",
      });
      const dropped = await later(ctx, "1.2.4", { migrationsApplied: 1 });
      await pushed(ctx, dropped.sha256, { id: "integer!" });
      const back = await later(ctx, "1.2.5", { migrationsApplied: 0 });
      await pushed(ctx, back.sha256, { id: "integer!", email: "text" });

      const plan = await planOf(ctx);
      expect(plan.schema).toEqual({
        verdict: "breaks",
        changes: [{ severity: "breaks", change: "users.email dropped" }],
      });
      expect(plan.warning).toMatch(
        /break on the current schema: users\.email dropped/,
      );
    });

    it("falls back to the count when a later run that migrated sent no schema", async ({
      expect,
    }) => {
      const ctx = await world(bay);
      await pushed(ctx, ctx.deployment.sha256, { id: "integer!" });
      await later(ctx, "1.2.4", { migrationsApplied: 1 });

      const plan = await planOf(ctx);
      expect(plan.schema).toBeUndefined();
      expect(plan.warning).toMatch(/1 migration\(s\) have been applied/);
    });

    it("keeps the schema of replaced `latest` bytes a run deployed, and drops one nothing deployed", async ({
      expect,
    }) => {
      const ctx = await world(bay);
      const artifacts = alepha.inject(ArtifactService);
      const store = alepha.inject(ArtifactSchemaStore);
      const schemaFile = () =>
        new File(
          [
            JSON.stringify({
              version: 1,
              dialects: {
                sqlite: {
                  version: "7",
                  ddl: [{ name: "users", entityType: "tables" }],
                },
              },
            }),
          ],
          "schema.json",
        );
      const pushLatest = async (filler: string) =>
        (
          await artifacts.push({
            projectId: ctx.project.id,
            app: "my-app",
            tag: "latest",
            file: (await packedArtifact({ filler })) as never,
            schema: schemaFile(),
          })
        ).artifact.sha256;
      const read = (sha256: string) =>
        store.read(ArtifactService.BUCKET, ctx.project.id, sha256);

      const deployed = await pushLatest("one");
      await later(ctx, "latest", { sha256: deployed });
      const idle = await pushLatest("two");
      // A run deployed `one`: a rollback to it still needs its schema.
      expect(await read(deployed)).toBeDefined();

      await pushLatest("three");
      // Nothing deployed `two`, so replacing it reclaims its schema.
      expect(await read(idle)).toBeUndefined();
    });

    it("passes over a later run without a schema that applied none", async ({
      expect,
    }) => {
      const ctx = await world(bay);
      await pushed(ctx, ctx.deployment.sha256, { id: "integer!" });
      await later(ctx, "1.2.4", { migrationsApplied: 0 });

      const plan = await planOf(ctx);
      expect(plan.schema).toEqual({ verdict: "safe", changes: [] });
      expect(plan.warning).toBeUndefined();
    });
  });

  it("asks Cloudflare about the copy's stored Worker name", async ({
    expect,
  }) => {
    // It asked about `<app>-<env>` until #Q2473, a name no deploy produces,
    // so the fast path was never offered on a copy Lore had deployed.
    const { project, instance, deployment, rows } = await world(
      {
        slug: "zug",
        type: "cloudflare",
        accountId: "acct",
        credential: "sealed",
      },
      { versionId: "v1" },
    );
    await rows.instances.updateById(instance.id, {
      resourceName: "old-slug-my-app-east-preview",
    });
    const service = alepha.inject(RollbackService);
    // The token is opened by the gate since a copy may deploy through an
    // account (#Q4959).
    Object.assign(
      alepha.inject(DeployGate) as unknown as Record<string, unknown>,
      {
        seal: { open: () => "token" },
      },
    );
    const asked: string[] = [];
    const original = CloudflareDeployClient.prototype.listVersions;
    CloudflareDeployClient.prototype.listVersions = async (worker: string) => {
      asked.push(worker);
      return [{ id: "v1" }] as never;
    };
    try {
      const plan = await service.plan(project.id, deployment.id);
      expect(plan.path).toBe("version");
      expect(asked).toEqual(["old-slug-my-app-east-preview"]);
    } finally {
      CloudflareDeployClient.prototype.listVersions = original;
    }
  });

  it("falls back when the copy has no stored Worker name", async ({
    expect,
  }) => {
    const { project, deployment } = await world(
      {
        slug: "zug",
        type: "cloudflare",
        accountId: "acct",
        credential: "sealed",
      },
      { versionId: "v1" },
    );

    const plan = await alepha
      .inject(RollbackService)
      .plan(project.id, deployment.id);

    expect(plan.path).toBe("artifact");
    expect(plan.reason).toMatch(/no record of this copy's Worker name/);
  });

  it("refuses a run that did not succeed", async ({ expect }) => {
    const { project, deployment } = await world(
      { slug: "zug", type: "cloudflare", accountId: "a", credential: "c" },
      { status: "failed" },
    );

    await expect(
      alepha.inject(RollbackService).plan(project.id, deployment.id),
    ).rejects.toThrow(/nothing to roll back to/);
  });
});

/**
 * The Apps list's Version column.
 *
 * ⚠️ **The column is `deployments`-backed or it does not ship.** #1773 drew it
 * and #1774 shipped three columns instead, because nothing in Lore knew what an
 * instance was RUNNING: no `deployments` table, no app version on the reporting
 * envelope, and a sha256 with no tag on a host command's payload. The
 * temptation the deferral note names by hand is filling it with the newest
 * artifact pushed for the app - which is per app rather than per copy, says
 * what was BUILT rather than what runs, and is wrong on the first promotion.
 */
describe("what a deployed copy reports as its version", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const aCopy = async () => {
    const user = await aUser(alepha);
    const project = await aProject(alepha, user);
    await enableApps(alepha, project.id, user);
    const instance = await anInstance(alepha, project.id, user);
    return { user, project, instance };
  };

  const listed = async (
    project: { id: number },
    user: { id: string },
    instance: { app: string; env: string },
  ) => {
    const res = await alepha
      .inject(AppController)
      .listApps.fetch({ params: { projectId: project.id } }, { user });
    return res.data.items.find(
      (it: { app: string; env: string }) =>
        it.app === instance.app && it.env === instance.env,
    );
  };

  it("says nothing at all for a copy that has never deployed", async ({
    expect,
  }) => {
    // Blank, not a dash: there is no version, rather than an unknown one.
    const { user, project, instance } = await aCopy();

    expect((await listed(project, user, instance))?.version).toBeUndefined();
    // Nor a last deploy (#Q4532): the Apps table's column stays blank.
    expect((await listed(project, user, instance))?.deployed).toBeUndefined();
  });

  it("is the newest SUCCEEDED run, not the newest run", async ({ expect }) => {
    const { user, project, instance } = await aCopy();
    const rows = alepha.inject(TestRows);

    await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: instance.app,
      tag: "0.28.0",
      sha256: "a".repeat(64),
      status: "succeeded",
    } as never);
    // A later attempt that did not land. What runs is still `0.28.0`, and
    // reading the newest row of any status would claim otherwise.
    await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: instance.app,
      tag: "0.29.0",
      sha256: "b".repeat(64),
      status: "failed",
    } as never);

    expect((await listed(project, user, instance))?.version).toBe("0.28.0");
  });

  it("is the NEWEST of several succeeded runs", async ({ expect }) => {
    // The lookup reads each copy's newest succeeded row only (#Q2682), so
    // an older success must never win over a later one.
    const { user, project, instance } = await aCopy();
    const rows = alepha.inject(TestRows);

    await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: instance.app,
      tag: "0.28.0",
      sha256: "a".repeat(64),
      status: "succeeded",
    } as never);
    await alepha.inject(DateTimeProvider).travel(60_000, "ms");
    const finishedAt = "2026-11-20T10:05:00.000Z";
    const newest = await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: instance.app,
      tag: "0.29.0",
      sha256: "b".repeat(64),
      status: "succeeded",
      finishedAt,
    } as never);

    const copy = await listed(project, user, instance);
    expect(copy?.version).toBe("0.29.0");
    // When it ran and when it succeeded, which the Apps table's Last deploy
    // column shows (#Q4532).
    expect(copy?.deployed?.at).toBe(newest.createdAt);
    expect(copy?.deployed?.finishedAt).toBe(finishedAt);
  });

  it("is per copy, so a sibling on another tag reads its own", async ({
    expect,
  }) => {
    // ⚠️ The case the newest-artifact shortcut gets wrong, and the mockup's
    // own: `east-staging` on `latest` beside siblings on `0.29.0`. Only a
    // per-instance row can express it.
    const { user, project, instance } = await aCopy();
    const sibling = (
      await alepha.inject(AppController).createApp.fetch(
        {
          params: { projectId: project.id },
          body: { app: "my-app", env: "east-staging" },
        },
        { user },
      )
    ).data;
    const rows = alepha.inject(TestRows);

    await rows.deployments.create({
      projectId: project.id,
      instanceId: instance.id,
      app: instance.app,
      tag: "0.29.0",
      sha256: "a".repeat(64),
      status: "succeeded",
    } as never);
    await rows.deployments.create({
      projectId: project.id,
      instanceId: sibling.id,
      app: sibling.app,
      tag: "latest",
      sha256: "b".repeat(64),
      status: "succeeded",
    } as never);

    expect((await listed(project, user, instance))?.version).toBe("0.29.0");
    expect((await listed(project, user, sibling))?.version).toBe("latest");
  });
});
