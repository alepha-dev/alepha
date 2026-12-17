import { ProjectController, ProjectSecurityService } from "@lore/core/api";
import { createPresetRanks } from "@lore/core/testing";
import {
  Alepha,
  type FileLike,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { FileService } from "alepha/api/files";
import { RankService } from "alepha/api/organizations";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { MemoryFileStorageProvider } from "alepha/bucket";
import { CloudflareAssetManifest } from "alepha/cli/infra-lib";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, isHttpError } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  ArtifactController,
  ArtifactSchemaStore,
  ArtifactService,
  ArtifactTarReader,
  DeployAssetCache,
  RegistryTransport,
} from "../src/api/index.ts";
import { LoreShipApi } from "../src/api/index.ts";
import { artifacts } from "../src/schemas/index.ts";
import { packedArtifact, tar } from "../src/testing/index.ts";
import { createTestMemberByProjectId } from "../src/testing/index.ts";
import { MemoryRegistryTransport } from "../src/testing/index.ts";

/**
 * The registry half of epic #18: CI pushes what it built, and Lore keeps it.
 *
 * The properties worth a test here are the ones that would be quietly wrong
 * rather than loudly broken:
 *
 * - **The runtime comes out of the artifact, never out of its filename.** A
 *   mislabelled upload lands where the manifest says, or the whole "one tag,
 *   N runtimes" model is decoration.
 * - **Identical bytes pushed twice are one row.** A re-run of a CI job is not
 *   a second artifact, and answering it with a conflict turns a green pipeline
 *   red for succeeding.
 * - **Different bytes under a tag that already exists are refused.** A tag
 *   that changed underneath a deploy makes "which version is running here"
 *   unanswerable.
 * - **A tarball that is not an Alepha artifact never gets a row.** The manifest
 *   check is what separates a registry from a bucket with a table beside it.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

class TestRows {
  public readonly artifacts = $repository(artifacts);
}

interface TestContext {
  alepha: Alepha;
  adminUserController: AdminUserController;
  projectController: ProjectController;
  artifactController: ArtifactController;
  artifactService: ArtifactService;
  rows: TestRows;
  fakeProvider: FakeProvider;
  registry: MemoryRegistryTransport;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  // ⚠️ BEFORE the modules that inject it. A substitution registered after the
  // service has been resolved is a `TooLateSubstitutionError`, and `LoreShipApi`
  // resolves `ArtifactService` - which holds the registry client - on the way
  // in. Substituted rather than mocked, so the whole file still runs with no
  // network and no credential.
  alepha.with({ provide: RegistryTransport, use: MemoryRegistryTransport });

  alepha.with(AlephaFake);
  alepha.with(LoreShipApi);
  alepha.with(TestRows);
  alepha.inject(RuntimeViolationRecorder);

  await alepha.start();

  return {
    alepha,
    adminUserController: alepha.inject(AdminUserController),
    projectController: alepha.inject(ProjectController),
    artifactController: alepha.inject(ArtifactController),
    artifactService: alepha.inject(ArtifactService),
    rows: alepha.inject(TestRows),
    fakeProvider: alepha.inject(FakeProvider),
    registry: alepha.inject(MemoryRegistryTransport),
  };
};

const createTestUser = async (ctx: TestContext) => {
  const fakeUser = ctx.fakeProvider.generate(userDataSchema);
  const response = await ctx.adminUserController.createUser.fetch(
    { body: { ...fakeUser, roles: ["user"] } },
    { user: adminUser },
  );
  return { id: response.data.id, roles: response.data.roles };
};

describe("artifacts", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const aProject = async () => {
    const owner = await createTestUser(ctx);
    const project = await ctx.projectController.createProject.fetch(
      { body: { title: `Artifacts ${crypto.randomUUID().slice(0, 8)}` } },
      { user: owner },
    );
    return { owner, projectId: project.data.id };
  };

  const push = async (
    projectId: number,
    user: { id: string },
    body: {
      app?: string;
      tag?: string;
      commitSha?: string;
      force?: boolean;
      manifest?: unknown;
      file: File;
      maps?: File;
      assets?: File;
      schema?: File;
    },
  ) =>
    ctx.artifactController.pushArtifact.fetch(
      {
        params: { projectId },
        body: {
          app: body.app ?? "my-app",
          tag: body.tag ?? "1.2.3",
          commitSha: body.commitSha,
          force: body.force,
          manifest: body.manifest as never,
          file: body.file,
          maps: body.maps,
          assets: body.assets,
          schema: body.schema,
        },
      },
      { user },
    );

  /**
   * A stand-in for the `.maps.tar.zst` an older CLI still sends beside an
   * artifact. Its contents do not matter: Lore reads the part and drops it.
   */
  const mapsArchive = (marker = "one") =>
    new File([`source-maps-${marker}`], "app-1.2.3.maps.tar.zst", {
      type: "application/gzip",
    });

  /**
   * The status a refusal came back with, so the specs below assert 400 or 409
   * rather than "something threw".
   *
   * A bad artifact is the caller's fault and has to read as one: a 500 blames
   * Lore for a request it was right to refuse, and a CI log full of "Internal
   * Server Error" tells nobody what to fix.
   */
  /**
   * The image sibling of `push`. Same defaults, and no `runtime` field to
   * pass even if a case wanted to.
   */
  const pushImage = async (
    projectId: number,
    user: { id: string },
    body: {
      app?: string;
      tag?: string;
      reference?: string;
      commitSha?: string;
      force?: boolean;
      digest?: string;
    },
  ) =>
    ctx.artifactController.pushImage.fetch(
      {
        params: { projectId },
        body: {
          app: body.app ?? "my-app",
          tag: body.tag ?? "0.30.0",
          reference: body.reference ?? "ghcr.io/alepha-dev/lore:0.30.0",
          commitSha: body.commitSha,
          force: body.force,
          digest: body.digest,
        },
      },
      { user },
    );

  const statusOf = async (call: Promise<unknown>): Promise<number> => {
    try {
      await call;
    } catch (error) {
      return isHttpError(error) ? error.status : 500;
    }
    return 200;
  };

  describe("pushing a build", () => {
    it("stores it, addressed by sha256", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      const result = await push(projectId, owner, {
        file: await packedArtifact(),
        commitSha: "0b35cb375",
      });

      expect(result.data.stored).toBe(true);
      expect(result.data.artifact.app).toBe("my-app");
      expect(result.data.artifact.tag).toBe("1.2.3");
      expect(result.data.artifact.runtime).toBe("node");
      expect(result.data.artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(result.data.artifact.size).toBeGreaterThan(0);
      expect(result.data.artifact.commitSha).toBe("0b35cb375");
    });

    /**
     * The admin Storage page reads "Uploaded by" from the `files` row
     * (#Q4541), on a new row and on a `latest` replace alike.
     */
    it("records the pusher as the stored file's creator", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      const files = ctx.alepha.inject(FileService).fileRepository;

      await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact(),
      });
      const first = await ctx.rows.artifacts.findOne({
        where: { projectId: { eq: projectId } },
      });
      expect((await files.findById(first!.fileId!))!.creator).toBe(owner.id);

      await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact({ filler: "next" }),
      });
      const replaced = await ctx.rows.artifacts.findOne({
        where: { projectId: { eq: projectId } },
      });
      expect(replaced!.fileId).not.toBe(first!.fileId);
      expect((await files.findById(replaced!.fileId!))!.creator).toBe(owner.id);
    });

    /**
     * The row must not carry the `files` id: it is how Lore stores the bytes,
     * not how a caller addresses them, and publishing it would invite a client
     * to fetch through the framework's own file endpoint instead of one that
     * knows what an artifact is.
     */
    it("does not publish the framework file id", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      const result = await push(projectId, owner, {
        file: await packedArtifact(),
      });

      expect("fileId" in result.data.artifact).toBe(false);
    });

    it("keeps the bytes in the artifacts storage", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, { file: await packedArtifact() });

      const [row] = await ctx.rows.artifacts.findMany({});
      // A pushed archive always has bytes; the column is optional only
      // because an IMAGE row has none, and this spec pushes a tarball.
      expect(row.format).toBe("archive");
      expect(row.fileId).toBeDefined();
      const stored = await ctx.artifactController.artifactBucket.get(
        row.fileId as string,
      );
      expect(stored.bucket).toBe(ArtifactService.BUCKET);
      expect(stored.size).toBe(row.size);
    });

    it("lowercases the app name and preserves the tag's case", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const result = await push(projectId, owner, {
        app: "My-App",
        tag: "RC1",
        file: await packedArtifact(),
      });

      expect(result.data.artifact.app).toBe("my-app");
      // The join key to `releases.tag`, which CI derives from a git tag byte
      // for byte. Lowercasing it would break the join for anything but a
      // lowercase tag, silently.
      expect(result.data.artifact.tag).toBe("RC1");
    });
  });

  describe("the build list", () => {
    /**
     * `surface` (#Q3401) runs past the column's 64 KB on Lore itself. Stored,
     * it would drop the whole manifest, and with it every field a deploy
     * reads; the archive's own `manifest.json` keeps it instead.
     */
    it("keeps the manifest in the column without its surface, however large", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      const manifest = {
        manifestVersion: 2,
        project: "my-app",
        runtimes: [{ runtime: "node", entry: "index.node.js" }],
        secrets: [{ name: "SIGIL_KEY" }],
        surface: {
          version: 1,
          classes: Array.from({ length: 2000 }, (_, i) => ({
            key: `acme.api:Controller${i}`,
            pure: true,
          })),
        },
      };

      const result = await push(projectId, owner, {
        file: await packedArtifact({ manifest }),
      });
      const row = await ctx.rows.artifacts.findById(result.data.artifact.id);
      const stored = JSON.parse(row!.manifest!);

      expect(JSON.stringify(manifest).length).toBeGreaterThan(65_536);
      expect(stored.surface).toBeUndefined();
      expect(stored.secrets).toEqual([{ name: "SIGIL_KEY" }]);
    });
  });

  describe("the runtime", () => {
    /**
     * The whole reason `runtime` is a column rather than part of a filename.
     */
    it("comes from the manifest, never from the filename", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const result = await push(projectId, owner, {
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "workerd" }] },
          name: "my-app_1.2.3_node.tar.gz",
        }),
      });

      expect(result.data.artifact.runtime).toBe("workerd");
    });

    /**
     * ⚠️ Both compressions, and gzip is not a legacy path to be dropped.
     * `alepha pack` produces zstd, but every artifact pushed before the move
     * is still in this registry and still has to be re-pushable and
     * deployable. Which one it is comes from the bytes' own magic, never from
     * the filename - which the case above proves is untrusted anyway.
     */
    it("reads a zstd artifact and a gzip one alike", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      const zstd = await push(projectId, owner, {
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "node" }] },
        }),
      });
      const gzip = await push(projectId, owner, {
        file: await packedArtifact({
          compression: "gzip",
          // Different bytes, so this is a distinct artifact rather than a
          // re-push that would be refused under the same tag.
          filler: "gzip",
          manifest: { runtimes: [{ runtime: "bun" }] },
        }),
      });

      expect(zstd.data.artifact.runtime).toBe("node");
      expect(gzip.data.artifact.runtime).toBe("bun");
    });

    // A zstd frame decoded in JavaScript fails differently from a gzip one, so
    // the refusal has to name both rather than say "not a gzip archive" at
    // somebody holding a zstd file.
    it("names both compressions when the bytes are neither", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const result = await push(projectId, owner, {
        file: new File([new Uint8Array([1, 2, 3, 4, 5])], "broken.tar.zst", {
          type: "application/zstd",
        }),
      }).catch((error: unknown) => error as { message?: string });

      expect(String((result as { message?: string }).message)).toMatch(
        /zstd.*gzip/,
      );
    });

    it("refuses an artifact that declares none", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      expect(
        await statusOf(
          push(projectId, owner, {
            file: await packedArtifact({ manifest: { runtimes: [] } }),
          }),
        ),
      ).toBe(400);
    });
  });

  /**
   * One archive is one row with its slices (#Q2462). A runtime lives in at
   * most one archive per tag, so a deploy for any runtime resolves to exactly
   * one build.
   */
  describe("one archive, several runtimes", () => {
    const twoSlices = (filler?: string) =>
      packedArtifact({
        filler,
        manifest: {
          runtimes: [
            { runtime: "node", entry: "index.node.js" },
            { runtime: "workerd", entry: "index.workerd.js" },
          ],
        },
      });

    it("stores a two-slice archive as one row carrying both runtimes", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const result = await push(projectId, owner, { file: await twoSlices() });

      expect(result.data.artifact.runtime).toBe("node");
      expect(result.data.artifact.runtimes).toEqual(["node", "workerd"]);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
    });

    it("refuses a pinned tag whose runtime another archive already holds", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      await push(projectId, owner, {
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "workerd" }] },
        }),
      });

      const refused = push(projectId, owner, { file: await twoSlices() });

      expect(await statusOf(refused)).toBe(409);
      await expect(refused).rejects.toThrow(/workerd/);
    });

    it("takes over every runtime it carries on latest, dropping the archive it overlaps", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "workerd" }] },
        }),
      });

      const result = await push(projectId, owner, {
        tag: "latest",
        file: await twoSlices(),
      });

      const rows = await ctx.rows.artifacts.findMany({});
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(result.data.artifact.id);
      expect(rows[0]?.runtimes).toEqual(["node", "workerd"]);
      // The dropped archive's bytes go with it.
      const held = await ctx.artifactController.artifactBucket.list({});
      expect(held.content).toHaveLength(1);
    });

    it("replaces a same-primary archive in place under force, widening its runtimes", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      const first = await push(projectId, owner, {
        file: await packedArtifact(),
      });

      const second = await push(projectId, owner, {
        force: true,
        file: await twoSlices(),
      });

      expect(second.data.artifact.id).toBe(first.data.artifact.id);
      expect(second.data.artifact.runtimes).toEqual(["node", "workerd"]);
    });

    it("keeps archives whose runtimes do not overlap side by side", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      await push(projectId, owner, {
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "workerd" }] },
        }),
      });
      await push(projectId, owner, {
        file: await packedArtifact({
          filler: "bun",
          manifest: { runtimes: [{ runtime: "bun" }] },
        }),
      });

      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(2);
    });

    it("re-pushing the same two-slice bytes changes nothing", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      const file = await twoSlices();
      const first = await push(projectId, owner, { file });

      const again = await push(projectId, owner, { file });

      expect(again.data.stored).toBe(false);
      expect(again.data.artifact.id).toBe(first.data.artifact.id);
    });
  });

  describe("the manifest check", () => {
    it("refuses a tarball carrying no manifest", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      expect(
        await statusOf(
          push(projectId, owner, {
            file: await packedArtifact({ manifest: null }),
          }),
        ),
      ).toBe(400);
    });

    // Manifest v1's scalar pair, which no current build writes (#Q2462).
    it("refuses a manifest that declares only the old scalar runtime", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      expect(
        await statusOf(
          push(projectId, owner, {
            file: await packedArtifact({
              manifest: { version: 1, runtime: "node", entry: "index.node.js" },
            }),
          }),
        ),
      ).toBe(400);
    });

    it("refuses bytes that are not a gzip archive", async ({ expect }) => {
      const { owner, projectId } = await aProject();
      const notGzip = new File(
        [tar({ "manifest.json": "{}" }) as BlobPart],
        "my-app.tar.gz",
        {
          type: "application/gzip",
        },
      );

      // ⚠️ 400, not 500. The inflate failure surfaces on the first read of the
      // decompression stream, well inside the reader, and an uncaught one
      // there would answer a malformed upload with "Internal Server Error".
      expect(await statusOf(push(projectId, owner, { file: notGzip }))).toBe(
        400,
      );
    });

    it("leaves no row and no bytes behind when it refuses", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      expect(
        await statusOf(
          push(projectId, owner, {
            file: await packedArtifact({ manifest: null }),
          }),
        ),
      ).toBe(400);

      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(0);
      const held = await ctx.artifactController.artifactBucket.list({});
      expect(held.content).toHaveLength(0);
    });
  });

  describe("a manifest sent beside the bytes (#Q2681)", () => {
    it("is refused at push when it disagrees with the archive's own (#Q3388)", async ({
      expect,
    }) => {
      // The archive says node; the sent manifest says workerd. Before #Q3388
      // the row followed what was sent, and the queue, sigil provisioning and
      // the secret listing all trusted it before any deploy compared it.
      const { owner, projectId } = await aProject();

      expect(
        await statusOf(
          push(projectId, owner, {
            file: await packedArtifact(),
            manifest: JSON.stringify({
              runtimes: [{ runtime: "workerd", entry: "index.workerd.js" }],
            }),
          }),
        ),
      ).toBe(400);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(0);
    });

    it("is accepted when it is the archive's own, whatever its key order", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      const file = await packedArtifact();
      const own = (await new ArtifactTarReader().readManifest(
        new Uint8Array(await file.arrayBuffer()),
      )) as Record<string, unknown>;
      const reordered = Object.fromEntries(Object.entries(own).toReversed());

      const res = await push(projectId, owner, {
        file,
        manifest: JSON.stringify(reordered),
      });

      expect(res.data.artifact.runtime).toBe("node");
      const [row] = await ctx.rows.artifacts.findMany({
        where: { projectId: { eq: projectId } },
      });
      expect(JSON.parse(row!.manifest!)).toEqual(own);
    });

    it("checks a manifest too large for the column, and stores the archive's runtimes", async ({
      expect,
    }) => {
      // Over 64 KB the column drops the document, so the row must still say
      // what the archive says rather than what a pusher claimed.
      const { owner, projectId } = await aProject();
      const variables = Array.from({ length: 2_000 }, (_, i) => ({
        name: `VARIABLE_${i}`,
        description: "x".repeat(30),
      }));
      const file = await packedArtifact({
        manifest: {
          manifestVersion: 2,
          project: "my-app",
          runtimes: [{ runtime: "node", entry: "index.node.js" }],
          variables,
        },
      });
      const own = (await new ArtifactTarReader().readManifest(
        new Uint8Array(await file.arrayBuffer()),
      )) as Record<string, unknown>;

      expect(
        await statusOf(
          push(projectId, owner, {
            file,
            manifest: JSON.stringify({
              ...own,
              runtimes: [{ runtime: "workerd", entry: "index.workerd.js" }],
            }),
          }),
        ),
      ).toBe(400);

      const res = await push(projectId, owner, { file });
      const [row] = await ctx.rows.artifacts.findMany({
        where: { projectId: { eq: projectId } },
      });
      expect(row!.manifest).toBeUndefined();
      expect(res.data.artifact.runtime).toBe("node");
    });

    it("is refused when it is not JSON or declares no runtime", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      expect(
        await statusOf(
          push(projectId, owner, {
            file: await packedArtifact(),
            manifest: "{not json",
          }),
        ),
      ).toBe(400);
      expect(
        await statusOf(
          push(projectId, owner, {
            file: await packedArtifact(),
            manifest: JSON.stringify({ runtimes: [] }),
          }),
        ),
      ).toBe(400);
    });
  });

  describe("the migrations' schema sent beside the bytes (#Q3542)", () => {
    const schema = new File(
      [
        JSON.stringify({
          version: 1,
          dialects: {
            sqlite: {
              version: "7",
              ddl: [
                { name: "users", entityType: "tables" },
                {
                  table: "users",
                  name: "id",
                  type: "integer",
                  notNull: true,
                  default: null,
                  entityType: "columns",
                },
              ],
            },
          },
        }),
      ],
      "schema.json",
      { type: "application/json" },
    );

    it("stores its reduction under this project, keyed by the archive", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const pushed = await push(projectId, owner, {
        file: await packedArtifact(),
        schema,
      });

      const stored = await ctx.alepha
        .inject(ArtifactSchemaStore)
        .read(ArtifactService.BUCKET, projectId, pushed.data.artifact.sha256);
      expect(Object.keys(stored?.dialects.sqlite.tables ?? {})).toEqual([
        "users",
      ]);
    });
  });

  describe("an asset list sent beside the bytes (#Q3381)", () => {
    const list = (body: unknown) =>
      new File([JSON.stringify(body)], "assets.json", {
        type: "application/json",
      });
    const valid = {
      version: 1,
      assets: [
        {
          path: "/index.html",
          sha256:
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
          size: 5,
          contentType: "text/html; charset=utf-8",
        },
        {
          path: "/_headers",
          sha256: "a".repeat(64),
          size: 3,
          contentType: "application/null",
        },
      ],
      config: { _headers: "/*\n  X: y\n" },
    };

    it("stores it under this project, with each Cloudflare key derived from the digest", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const pushed = await push(projectId, owner, {
        file: await packedArtifact(),
        assets: list(valid),
      });

      const cache = ctx.alepha.inject(DeployAssetCache);
      const storage = ctx.alepha.inject(MemoryFileStorageProvider);
      const sha256 = pushed.data.artifact.sha256;
      const stored = JSON.parse(
        await (
          await storage.download(
            ArtifactService.BUCKET,
            cache.pushedKey(projectId, sha256),
          )
        ).text(),
      );
      const keys = ctx.alepha.inject(CloudflareAssetManifest);
      expect(stored.source).toBe("push");
      // The config file listed as an asset is dropped: it travels as text.
      expect(Object.keys(stored.manifest)).toEqual(["/index.html"]);
      expect(stored.manifest["/index.html"]).toEqual({
        hash: await keys.cloudflareKey(valid.assets[0]!.sha256, "/index.html"),
        size: 5,
        digest: valid.assets[0]!.sha256,
      });
      expect(stored.configTexts).toEqual(valid.config);
      // Never under the shared key, which only a deploy writes.
      expect(
        await storage.exists(ArtifactService.BUCKET, cache.key(sha256)),
      ).toBe(false);
    });

    it("refuses a list it cannot read, and stores nothing", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      await expect(
        push(projectId, owner, {
          file: await packedArtifact(),
          assets: list({ version: 1, assets: [{ path: "no-slash" }] }),
        }),
      ).rejects.toThrow(/asset list/);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(0);
    });

    it("drops the pushed list with the build", async ({ expect }) => {
      const { owner, projectId } = await aProject();
      const pushed = await push(projectId, owner, {
        file: await packedArtifact(),
        assets: list(valid),
      });
      const cache = ctx.alepha.inject(DeployAssetCache);
      const storage = ctx.alepha.inject(MemoryFileStorageProvider);
      const key = cache.pushedKey(projectId, pushed.data.artifact.sha256);
      expect(await storage.exists(ArtifactService.BUCKET, key)).toBe(true);

      await ctx.alepha
        .inject(ArtifactService)
        .delete((await ctx.rows.artifacts.findById(pushed.data.artifact.id))!);

      expect(await storage.exists(ArtifactService.BUCKET, key)).toBe(false);
    });
  });

  describe("re-pushing", () => {
    it("recognises identical bytes instead of storing them twice", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const first = await push(projectId, owner, {
        file: await packedArtifact(),
      });
      const second = await push(projectId, owner, {
        file: await packedArtifact(),
      });

      expect(second.data.stored).toBe(false);
      expect(second.data.artifact.id).toBe(first.data.artifact.id);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
      const held = await ctx.artifactController.artifactBucket.list({});
      expect(held.content).toHaveLength(1);
    });

    it("refuses different bytes under a tag that already exists", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, { file: await packedArtifact() });

      expect(
        await statusOf(
          push(projectId, owner, {
            file: await packedArtifact({ filler: "// a later commit" }),
          }),
        ),
      ).toBe(409);
    });

    /**
     * The message is the whole remedy. A pusher that hits this has tagged the
     * wrong commit, and the fix is one flag away - but only if the refusal
     * names it.
     */
    it("names --force in the refusal", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, { file: await packedArtifact() });

      await expect(
        push(projectId, owner, {
          file: await packedArtifact({ filler: "// a later commit" }),
        }),
      ).rejects.toThrow(/--force/);
    });

    /**
     * `1.2.3` for workerd and `1.2.3` for node are one release with two
     * variants, so the second must not read as a conflict with the first.
     */
    it("keeps one row per runtime under the same tag", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, {
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "node" }] },
        }),
      });
      await push(projectId, owner, {
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "workerd" }] },
        }),
      });

      const rows = await ctx.rows.artifacts.findMany({});
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.runtime).sort()).toEqual([
        "node",
        "workerd",
      ]);
    });
  });

  describe("the latest tag", () => {
    /**
     * `latest` replacing in place IS the retention policy: one row, one stored
     * object, no sweep job to schedule and nothing to cap.
     */
    it("replaces in place, leaving one row and one stored object", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const first = await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact(),
      });
      const storage = ctx.alepha.inject(MemoryFileStorageProvider);
      const cache = ctx.alepha.inject(DeployAssetCache);
      const sidecar = cache.key(first.data.artifact.sha256);
      await storage.upload(
        ArtifactService.BUCKET,
        new File(["{}"], "cache.json"),
        sidecar,
      );
      const second = await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact({ filler: "// a later commit" }),
      });

      expect(second.data.stored).toBe(true);
      // The same row, moved - not a second one beside the first.
      expect(second.data.artifact.id).toBe(first.data.artifact.id);
      expect(second.data.artifact.sha256).not.toBe(first.data.artifact.sha256);
      expect(await storage.exists(ArtifactService.BUCKET, sidecar)).toBe(false);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);

      // The previous bytes are reclaimed, which is the half a row count
      // cannot see: a replace that only rewrote the row would leave every
      // superseded build in the bucket forever.
      const held = await ctx.artifactController.artifactBucket.list({});
      expect(held.content).toHaveLength(1);
    });

    it("re-pushing the same bytes churns nothing", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      const first = await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact(),
      });
      const second = await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact(),
      });

      expect(second.data.stored).toBe(false);
      expect(second.data.artifact.updatedAt).toBe(
        first.data.artifact.updatedAt,
      );
      const held = await ctx.artifactController.artifactBucket.list({});
      expect(held.content).toHaveLength(1);
    });

    /**
     * ⚠️ The ORM reads an explicit `undefined` as an absent key, so the naive
     * update leaves the row naming the commit that produced the bytes it just
     * threw away.
     */
    it("clears the commit when the replacing push names none", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, {
        tag: "latest",
        commitSha: "0b35cb375",
        file: await packedArtifact(),
      });
      const second = await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact({ filler: "// pushed from a laptop" }),
      });

      expect(second.data.artifact.commitSha).toBeUndefined();
    });
  });

  describe("force", () => {
    it("moves a pinned tag onto new bytes", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      const first = await push(projectId, owner, {
        tag: "1.2.3",
        file: await packedArtifact(),
      });
      const forced = await push(projectId, owner, {
        tag: "1.2.3",
        force: true,
        file: await packedArtifact({ filler: "// the right commit this time" }),
      });

      expect(forced.data.artifact.id).toBe(first.data.artifact.id);
      expect(forced.data.artifact.sha256).not.toBe(first.data.artifact.sha256);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
      const held = await ctx.artifactController.artifactBucket.list({});
      expect(held.content).toHaveLength(1);
    });

    /**
     * A CI job that always passes `--force` should not have to know which tag
     * it is pushing, so passing it where it changes nothing is not an error.
     */
    it("is inert on a first push", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      const fresh = await push(projectId, owner, {
        tag: "2.0.0",
        force: true,
        file: await packedArtifact(),
      });

      expect(fresh.data.stored).toBe(true);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
    });

    it("does not turn identical bytes into a replace", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      const first = await push(projectId, owner, {
        tag: "2.0.0",
        force: true,
        file: await packedArtifact(),
      });
      const same = await push(projectId, owner, {
        tag: "2.0.0",
        force: true,
        file: await packedArtifact(),
      });

      // `--force` says "you may move this tag", never "move it anyway": the
      // sha256 check comes first, so a forced re-push of the same build still
      // stores nothing and leaves `updatedAt` where it was.
      expect(same.data.stored).toBe(false);
      expect(same.data.artifact.updatedAt).toBe(first.data.artifact.updatedAt);
    });

    it("is inert on latest, which moves either way", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact(),
      });
      const forced = await push(projectId, owner, {
        tag: "latest",
        force: true,
        file: await packedArtifact({ filler: "// a later commit" }),
      });

      expect(forced.data.stored).toBe(true);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
    });
  });

  describe("listing", () => {
    const list = async (
      projectId: number,
      user: { id: string },
      query: { app?: string; tag?: string } = {},
    ) =>
      ctx.artifactController.listArtifacts.fetch(
        { params: { projectId }, query },
        { user },
      );

    /**
     * The property the whole `(app, tag, runtime)` key exists for. A flat list
     * would render one release as two, on the first screen anyone sees.
     */
    it("folds every runtime of a tag into one group", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, {
        tag: "1.2.3",
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "workerd" }] },
        }),
      });
      await push(projectId, owner, {
        tag: "1.2.3",
        file: await packedArtifact({
          manifest: { runtimes: [{ runtime: "node" }] },
        }),
      });

      const { groups } = (await list(projectId, owner)).data;

      expect(groups).toHaveLength(1);
      expect(groups[0].tag).toBe("1.2.3");
      // Sorted by runtime, so the group does not reshuffle between two reads
      // that pushed nothing.
      expect(groups[0].variants.map((v) => v.runtime)).toEqual([
        "node",
        "workerd",
      ]);
    });

    it("keeps two apps on the same tag apart", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, {
        app: "my-app",
        tag: "1.2.3",
        file: await packedArtifact(),
      });
      await push(projectId, owner, {
        app: "my-docs",
        tag: "1.2.3",
        file: await packedArtifact({ filler: "// the docs build" }),
      });

      const { groups } = (await list(projectId, owner)).data;

      expect(groups).toHaveLength(2);
      expect(groups.map((g) => g.app).sort()).toEqual(["my-app", "my-docs"]);
    });

    it("narrows to one app, and to one tag", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, {
        app: "my-app",
        tag: "1.2.3",
        file: await packedArtifact(),
      });
      await push(projectId, owner, {
        app: "my-docs",
        tag: "2.0.0",
        file: await packedArtifact({ filler: "// the docs build" }),
      });

      const byApp = (await list(projectId, owner, { app: "my-app" })).data;
      expect(byApp.groups.map((g) => g.app)).toEqual(["my-app"]);

      // The release page's whole query: the join to a release is tag equality.
      const byTag = (await list(projectId, owner, { tag: "2.0.0" })).data;
      expect(byTag.groups.map((g) => g.app)).toEqual(["my-docs"]);
    });

    /**
     * ⚠️ Ordering by `createdAt` would bury a `latest` that moves daily under
     * every pinned version pushed since it first appeared.
     */
    it("puts the most recently pushed bytes first", async ({ expect }) => {
      const { owner, projectId } = await aProject();

      await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact(),
      });
      await push(projectId, owner, {
        tag: "1.2.3",
        file: await packedArtifact({ filler: "// a pinned build" }),
      });
      // `latest` moves, which makes it the newest push again even though its
      // row is the oldest.
      await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact({ filler: "// today's build" }),
      });

      const { groups } = (await list(projectId, owner)).data;

      expect(groups.map((g) => g.tag)).toEqual(["latest", "1.2.3"]);
    });

    it("reports an empty project as empty rather than as an error", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();

      const { groups, truncated } = (await list(projectId, owner)).data;

      expect(groups).toEqual([]);
      expect(truncated).toBe(false);
    });

    it("never publishes the framework file id", async ({ expect }) => {
      const { owner, projectId } = await aProject();
      await push(projectId, owner, { file: await packedArtifact() });

      const { groups } = (await list(projectId, owner)).data;

      expect("fileId" in groups[0].variants[0]).toBe(false);
    });

    it("refuses a caller who is not a member of the project", async ({
      expect,
    }) => {
      const { projectId } = await aProject();
      const stranger = await createTestUser(ctx);

      expect(await statusOf(list(projectId, stranger))).toBe(403);
    });
  });

  describe("downloading a build", () => {
    const download = (
      projectId: number,
      artifactId: string,
      user: { id: string },
    ) =>
      ctx.artifactController.downloadArtifact.fetch(
        { params: { projectId, artifactId } },
        { user },
      );

    it("returns the stored tarball bytes and filename without caching", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      const file = await packedArtifact();
      const pushed = await push(projectId, owner, { file });
      const response = await download(
        projectId,
        pushed.data.artifact.id,
        owner,
      );
      const received = response.data as unknown as FileLike;
      expect(new Uint8Array(await received.arrayBuffer())).toEqual(
        new Uint8Array(await file.arrayBuffer()),
      );
      expect(received.name).toBe(file.name);
      expect(response.headers.get("cache-control")).toBe("no-store");
    });

    it("refuses image references with an explanatory 404", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      ctx.registry.healthy();
      const image = await pushImage(projectId, owner, {});
      const request = () => download(projectId, image.data.artifact.id, owner);
      expect(await statusOf(request())).toBe(404);
      await expect(request()).rejects.toThrow(/reference.*bytes/);
    });

    it("refuses unknown and cross-project artifact ids", async ({ expect }) => {
      const { owner, projectId } = await aProject();
      const other = await aProject();
      const pushed = await push(other.projectId, other.owner, {
        file: await packedArtifact(),
      });
      for (const id of [crypto.randomUUID(), pushed.data.artifact.id]) {
        expect(await statusOf(download(projectId, id, owner))).toBe(404);
        await expect(download(projectId, id, owner)).rejects.toThrow(
          /No such artifact in this project/,
        );
      }
    });

    it("requires artifact:read even from a project member", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      const pushed = await push(projectId, owner, {
        file: await packedArtifact(),
      });
      const reader = await createTestUser(ctx);
      await ctx.alepha.inject(RankService).save(
        await ctx.alepha
          .inject(ProjectSecurityService)
          .organizationIdOf(projectId),
        {
          key: "no-artifacts",
          name: "No artifacts",
          permissions: ["project:read"],
        },
        owner,
      );
      await createTestMemberByProjectId(ctx.alepha, projectId, reader.id, {
        rank: "no-artifacts",
      });
      expect(
        await statusOf(download(projectId, pushed.data.artifact.id, reader)),
      ).toBe(403);
    });
  });

  /**
   * An older CLI still sends a `maps` part beside the artifact (#Q1515).
   * Lore stopped storing it (#Q3549), and must not refuse the push for it:
   * that would turn every unupgraded pipeline red.
   */
  it("accepts an older CLI's source maps part and stores nothing for it", async ({
    expect,
  }) => {
    const { owner, projectId } = await aProject();
    const pushed = await push(projectId, owner, {
      file: await packedArtifact(),
      maps: mapsArchive(),
    });

    expect(pushed.data.stored).toBe(true);
    const [row] = await ctx.rows.artifacts.findMany({});
    expect(row).not.toHaveProperty("mapsFileId");
  });

  /**
   * #Q2356 (feedback #P2209): the project Artifacts table deletes a build.
   *
   * The endpoint's properties that would be quietly wrong rather than loudly
   * broken: a rank that may push must not be able to delete, an id belonging
   * to another project must not be deletable through this one's gate, and a
   * delete must take the stored bytes with the row rather than leave them
   * unreachable.
   */
  describe("deleting a build", () => {
    /**
     * With Apps on: a delete is a write under that capability, unlike a push.
     */
    const anAppsProject = async (owner?: { id: string; roles: string[] }) => {
      const user = owner ?? (await createTestUser(ctx));
      const project = await ctx.projectController.createProject.fetch(
        {
          body: {
            title: `Artifacts ${crypto.randomUUID().slice(0, 8)}`,
            capabilities: [{ key: "ship" }],
          },
        },
        { user },
      );
      await createPresetRanks(ctx.alepha, project.data.id);
      return { owner: user, projectId: project.data.id };
    };

    /**
     * Direct row insert, bypassing the invitation flow. `member` is the
     * built-in default rank; `anAppsProject` creates the presets, which a
     * new project no longer starts with (#Q2511).
     */
    const joinAs = async (projectId: number, rank: string) => {
      const user = await createTestUser(ctx);
      await createTestMemberByProjectId(ctx.alepha, projectId, user.id, {
        rank,
      });
      return user;
    };

    const remove = async (
      projectId: number,
      user: { id: string },
      artifactId: string,
    ) =>
      ctx.artifactController.deleteArtifact.fetch(
        { params: { projectId, artifactId } },
        { user },
      );

    it("removes the row, its stored bytes and asset cache", async ({
      expect,
    }) => {
      const { owner, projectId } = await anAppsProject();
      await push(projectId, owner, { file: await packedArtifact() });
      const [row] = await ctx.rows.artifacts.findMany({});

      const storage = ctx.alepha.inject(MemoryFileStorageProvider);
      const sidecar = ctx.alepha.inject(DeployAssetCache).key(row.sha256);
      await storage.upload(
        ArtifactService.BUCKET,
        new File(["{}"], "cache.json"),
        sidecar,
      );
      const answer = await remove(projectId, owner, row.id);

      expect(answer.data.ok).toBe(true);
      expect(await storage.exists(ArtifactService.BUCKET, sidecar)).toBe(false);
      expect(await ctx.rows.artifacts.findMany({})).toEqual([]);
      await expect(
        ctx.artifactController.artifactBucket.get(row.fileId as string),
      ).rejects.toThrow();
    });

    it("refuses a member whose rank may push but not delete", async ({
      expect,
    }) => {
      const { owner, projectId } = await anAppsProject();
      await push(projectId, owner, { file: await packedArtifact() });
      const [row] = await ctx.rows.artifacts.findMany({});

      for (const rank of ["member", "contributor", "viewer"]) {
        const user = await joinAs(projectId, rank);
        expect(await statusOf(remove(projectId, user, row.id))).toBe(403);
      }
      expect(
        await statusOf(remove(projectId, await createTestUser(ctx), row.id)),
      ).toBe(403);

      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
    });

    it("refuses a push from a Viewer, and takes one from a Contributor or a Member", async ({
      expect,
    }) => {
      // #Q2501: the push used to be gated on `artifact:read`, which the
      // Viewer preset holds, so a Viewer could replace `latest`.
      const { projectId } = await anAppsProject();
      const file = await packedArtifact();

      const viewer = await joinAs(projectId, "viewer");
      expect(await statusOf(push(projectId, viewer, { file }))).toBe(403);
      expect(
        await statusOf(pushImage(projectId, viewer, { reference: "x" })),
      ).toBe(403);
      expect(await ctx.rows.artifacts.findMany({})).toEqual([]);

      const contributor = await joinAs(projectId, "contributor");
      expect(await statusOf(push(projectId, contributor, { file }))).toBe(200);
      const member = await joinAs(projectId, "member");
      expect(
        await statusOf(push(projectId, member, { file, tag: "1.2.4" })),
      ).toBe(200);
    });

    it("refuses a forced push from a rank that may push but not delete", async ({
      expect,
    }) => {
      const { owner, projectId } = await anAppsProject();
      await push(projectId, owner, { file: await packedArtifact() });
      const contributor = await joinAs(projectId, "contributor");

      expect(
        await statusOf(
          push(projectId, contributor, {
            file: await packedArtifact({ filler: "// the right commit" }),
            force: true,
          }),
        ),
      ).toBe(403);

      const admin = await joinAs(projectId, "admin");
      expect(
        await statusOf(
          push(projectId, admin, {
            file: await packedArtifact({ filler: "// the right commit" }),
            force: true,
          }),
        ),
      ).toBe(200);
    });

    it("lets a member holding the Admin preset delete", async ({ expect }) => {
      const { owner, projectId } = await anAppsProject();
      await push(projectId, owner, { file: await packedArtifact() });
      const [row] = await ctx.rows.artifacts.findMany({});
      const admin = await joinAs(projectId, "admin");

      expect(await statusOf(remove(projectId, admin, row.id))).toBe(200);
      expect(await ctx.rows.artifacts.findMany({})).toEqual([]);
    });

    /**
     * ⚠️ The gate passes on the project in the PATH, which the caller owns.
     * Only the lookup's project filter stands between them and a build of a
     * project they may not even read.
     */
    it("refuses an artifact id from another project, and leaves it there", async ({
      expect,
    }) => {
      const { owner, projectId: mine } = await anAppsProject();
      const { owner: other, projectId: theirs } = await anAppsProject();
      await push(theirs, other, { file: await packedArtifact() });
      const [row] = await ctx.rows.artifacts.findMany({});

      expect(await statusOf(remove(mine, owner, row.id))).toBe(404);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
      await expect(
        ctx.artifactController.artifactBucket.get(row.fileId as string),
      ).resolves.toBeDefined();
    });

    it("refuses while the Ship capability is off", async ({ expect }) => {
      const { owner, projectId } = await aProject();
      await push(projectId, owner, { file: await packedArtifact() });
      const [row] = await ctx.rows.artifacts.findMany({});

      expect(await statusOf(remove(projectId, owner, row.id))).toBe(400);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
    });
  });

  describe("the gate", () => {
    it("refuses a caller who is not a member of the project", async ({
      expect,
    }) => {
      const { projectId } = await aProject();
      const stranger = await createTestUser(ctx);

      expect(
        await statusOf(
          push(projectId, stranger, { file: await packedArtifact() }),
        ),
      ).toBe(403);
    });

    it("gates the image push the same way, on artifact:read", async ({
      expect,
    }) => {
      const { projectId } = await aProject();
      const stranger = await createTestUser(ctx);
      ctx.registry.healthy();

      expect(await statusOf(pushImage(projectId, stranger, {}))).toBe(403);
    });
  });

  /**
   * An image is a reference, not bytes.
   *
   * The properties worth pinning here are the ones that separate this from
   * `push`: what the row records, what it refuses, and what makes a re-run of
   * a release job exit 0.
   */
  describe("pushing an image", () => {
    const REFERENCE = "ghcr.io/alepha-dev/lore:0.30.0";

    it("records the reference, the bare index digest and the index", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      ctx.registry.healthy();

      const response = await pushImage(projectId, owner, {});

      expect(response.data.stored).toBe(true);
      const [row] = await ctx.rows.artifacts.findMany({});
      expect(row.format).toBe("image");
      expect(row.reference).toBe(REFERENCE);
      // ⚠️ Bare hex. The column is exactly 64 characters and the registry
      // reports `sha256:` plus 64, which is 71.
      expect(row.sha256).toBe("a".repeat(64));
      // ⚠️ No bytes at all: Lore records a reference and stores nothing.
      expect(row.fileId).toBeUndefined();
      // The OCI INDEX, which carries the platform list and the per-arch
      // digests - which is why there is no arch column.
      expect(JSON.parse(row.manifest as string).manifests).toHaveLength(3);
    });

    it("takes the runtime from the label, never from the request", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      ctx.registry.healthy({ runtime: "bun" });

      await pushImage(projectId, owner, {});

      const [row] = await ctx.rows.artifacts.findMany({});
      expect(row.runtime).toBe("bun");
      // And there is no field on the endpoint that could have said otherwise.
      // ⚠️ Read off the action rather than from a list written here: a
      // `runtime` added to the body would sail past a hand-maintained one.
      const body = ctx.artifactController.pushImage.options.schema?.body as {
        shape: Record<string, unknown>;
      };
      expect(Object.keys(body.shape)).not.toContain("runtime");
    });

    it("returns the format and the reference on the wire", async ({
      expect,
    }) => {
      // ⚠️ `schema.response` is what serializes: a field on the row that is
      // not on the resource is absent from the payload, silently.
      const { owner, projectId } = await aProject();
      ctx.registry.healthy();

      const response = await pushImage(projectId, owner, {});

      expect(response.data.artifact.format).toBe("image");
      expect(response.data.artifact.reference).toBe(REFERENCE);
    });

    it("keeps a size the registry answered, and tolerates one it did not", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      ctx.registry.healthy();

      await pushImage(projectId, owner, {});
      const [sized] = await ctx.rows.artifacts.findMany({});
      expect(sized.size).toBe(42_002_000);

      // ⚠️ An absent size is a NORMAL row, not an error. Every surface
      // renders N/A for it.
      ctx.registry.on("/manifests/sha256:" + "b".repeat(64), {
        status: 200,
        body: JSON.stringify({
          config: { digest: `sha256:${"e".repeat(64)}` },
          layers: [{ size: 1 }],
        }),
      });
      await pushImage(projectId, owner, { tag: "0.31.0" });

      const rows = await ctx.rows.artifacts.findMany({
        where: { tag: { eq: "0.31.0" } },
      });
      expect(rows[0].size).toBeUndefined();
    });

    it("refuses a workerd image by name: a Worker does not run in a container", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      ctx.registry.healthy({ runtime: "workerd" });

      await expect(pushImage(projectId, owner, {})).rejects.toThrow(
        /a Worker does not run in a container/,
      );
      expect(await ctx.rows.artifacts.findMany({})).toEqual([]);
    });

    it("is a no-op that exits 0 when the digest AND the reference match", async ({
      expect,
    }) => {
      // A re-run of a release job. Answering it with a conflict would turn an
      // idempotent pipeline red for succeeding.
      const { owner, projectId } = await aProject();
      ctx.registry.healthy();

      await pushImage(projectId, owner, {});
      const again = await pushImage(projectId, owner, {});

      expect(again.data.stored).toBe(false);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
    });

    it("is NOT a no-op when the same digest arrives under a new reference", async ({
      expect,
    }) => {
      // ⚠️ Where this differs from the archive path, which decides on
      // `sha256` alone. The same image published under two references is a
      // different answer to "what do I pull", and a row still naming the old
      // string would send a reader to a tag CI no longer pushes.
      const { owner, projectId } = await aProject();
      ctx.registry.healthy();
      await pushImage(projectId, owner, {});

      ctx.registry.healthy({ repository: "alepha-dev/lore-mirror" });

      await expect(
        pushImage(projectId, owner, {
          reference: "ghcr.io/alepha-dev/lore-mirror:0.30.0",
        }),
      ).rejects.toThrow(/already names .* write-once - push --force/);
    });

    it("refuses to move a pinned tag without force, and moves it with one", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      ctx.registry.healthy();
      await pushImage(projectId, owner, {});

      ctx.registry.healthy({ digest: `sha256:${"9".repeat(64)}` });

      await expect(pushImage(projectId, owner, {})).rejects.toThrow(
        /write-once - push --force to move it/,
      );

      const moved = await pushImage(projectId, owner, { force: true });
      expect(moved.data.stored).toBe(true);
      const rows = await ctx.rows.artifacts.findMany({});
      expect(rows).toHaveLength(1);
      expect(rows[0].sha256).toBe("9".repeat(64));
    });

    it("moves `latest` with no force at all", async ({ expect }) => {
      const { owner, projectId } = await aProject();
      ctx.registry.healthy({ tag: "latest" });
      await pushImage(projectId, owner, {
        tag: "latest",
        reference: "ghcr.io/alepha-dev/lore:latest",
      });

      ctx.registry.healthy({
        tag: "latest",
        digest: `sha256:${"9".repeat(64)}`,
      });
      const moved = await pushImage(projectId, owner, {
        tag: "latest",
        reference: "ghcr.io/alepha-dev/lore:latest",
      });

      expect(moved.data.stored).toBe(true);
      expect(await ctx.rows.artifacts.findMany({})).toHaveLength(1);
    });

    it("refuses a supplied digest that disagrees with the registry", async ({
      expect,
    }) => {
      // `release.yml` sends none, deliberately. The field stays because
      // somebody else's CI may want it, and an unexercised branch is worse
      // than an unused field.
      const { owner, projectId } = await aProject();
      ctx.registry.healthy();

      await expect(
        pushImage(projectId, owner, { digest: `sha256:${"f".repeat(64)}` }),
      ).rejects.toThrow(/is aaaaaaaaaaaa in the registry, and the push claims/);
      expect(await ctx.rows.artifacts.findMany({})).toEqual([]);
    });

    it("sorts a group's variants on (runtime, format), deterministically", async ({
      expect,
    }) => {
      // ⚠️ `listGrouped`'s sort exists so "a group does not reshuffle between
      // two reads that pushed nothing". Two variants sharing a runtime both
      // return 0 from a runtime-only comparator, which makes that guarantee
      // false - and it is also what decides the digest `AppArtifactsRow`
      // shows, since that takes `variants[0]`.
      const { owner, projectId } = await aProject();
      ctx.registry.healthy({ tag: "1.2.3" });

      await push(projectId, owner, { file: await packedArtifact() });
      await pushImage(projectId, owner, {
        tag: "1.2.3",
        reference: "ghcr.io/alepha-dev/lore:1.2.3",
      });

      const listing = await ctx.artifactController.listArtifacts.fetch(
        { params: { projectId }, query: { tag: "1.2.3" } },
        { user: owner },
      );

      const [group] = listing.data.groups;
      expect(group.variants.map((it) => `${it.runtime}:${it.format}`)).toEqual([
        "node:archive",
        "node:image",
      ]);
    });

    it("coexists with an archive of the same tag and runtime", async ({
      expect,
    }) => {
      // The widened key, from the push side: the archive push must not
      // resolve to the image row and try to replace it.
      const { owner, projectId } = await aProject();
      ctx.registry.healthy({ tag: "1.2.3" });

      await push(projectId, owner, { file: await packedArtifact() });
      await pushImage(projectId, owner, {
        tag: "1.2.3",
        reference: "ghcr.io/alepha-dev/lore:1.2.3",
      });

      const rows = await ctx.rows.artifacts.findMany({});
      expect(rows).toHaveLength(2);
      expect(rows.map((it) => it.format).sort()).toEqual(["archive", "image"]);
      // One of them holds bytes, and it is not the image.
      expect(rows.filter((it) => it.fileId)).toHaveLength(1);
    });
  });

  describe("push performance and runtime rules (#Q5397)", () => {
    it("declares reasoned request.slow-action overrides on pushArtifact, pushImage, and downloadArtifact", ({
      expect,
    }) => {
      const pushRule =
        ctx.artifactController.pushArtifact.options.rules?.[
          "request.slow-action"
        ];
      expect(pushRule?.limit).toBe(10_000);
      expect(pushRule?.reason).toBeTruthy();

      const imageRule =
        ctx.artifactController.pushImage.options.rules?.["request.slow-action"];
      expect(imageRule?.limit).toBe(10_000);
      expect(imageRule?.reason).toBeTruthy();

      const downloadRule =
        ctx.artifactController.downloadArtifact.options.rules?.[
          "request.slow-action"
        ];
      expect(downloadRule?.limit).toBe(5_000);
      expect(downloadRule?.reason).toBeTruthy();
    });

    it("replaces `latest` with assets and schema in parallel under RuntimeViolationRecorder.expectNone()", async ({
      expect,
    }) => {
      const { owner, projectId } = await aProject();
      const rules = ctx.alepha.inject(RuntimeRulesProvider);
      rules.options.coldStart = false;
      const violations = ctx.alepha.inject(RuntimeViolationRecorder);

      const assetsOf = (sha: string) =>
        new File(
          [
            JSON.stringify({
              version: 1,
              assets: [
                {
                  path: "/index.html",
                  sha256: sha,
                  size: 5,
                  contentType: "text/html",
                },
              ],
              config: {},
            }),
          ],
          "assets.json",
          { type: "application/json" },
        );
      const schemaOf = (table: string) =>
        new File(
          [
            JSON.stringify({
              version: 1,
              dialects: {
                sqlite: {
                  version: "7",
                  ddl: [
                    { name: table, entityType: "tables" },
                    {
                      table,
                      name: "id",
                      type: "integer",
                      notNull: true,
                      default: null,
                      entityType: "columns",
                    },
                  ],
                },
              },
            }),
          ],
          "schema.json",
          { type: "application/json" },
        );

      const first = await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact({ filler: "build-one" }),
        assets: assetsOf("1".repeat(64)),
        schema: schemaOf("users_v1"),
      });

      violations.clear();
      const second = await push(projectId, owner, {
        tag: "latest",
        file: await packedArtifact({ filler: "build-two" }),
        assets: assetsOf("2".repeat(64)),
        schema: schemaOf("users_v2"),
      });
      violations.expectNone();

      expect(second.data.stored).toBe(true);
      expect(second.data.artifact.sha256).not.toBe(first.data.artifact.sha256);

      const cache = ctx.alepha.inject(DeployAssetCache);
      const schemas = ctx.alepha.inject(ArtifactSchemaStore);
      const storage = ctx.alepha.inject(MemoryFileStorageProvider);

      // Previous build's cached asset list and undeployed schema were cleaned up.
      expect(
        await storage.exists(
          ArtifactService.BUCKET,
          cache.pushedKey(projectId, first.data.artifact.sha256),
        ),
      ).toBe(false);
      expect(
        await schemas.read(
          ArtifactService.BUCKET,
          projectId,
          first.data.artifact.sha256,
        ),
      ).toBeUndefined();

      // New build's asset list and schema are stored.
      expect(
        await storage.exists(
          ArtifactService.BUCKET,
          cache.pushedKey(projectId, second.data.artifact.sha256),
        ),
      ).toBe(true);
      const storedSchema = await schemas.read(
        ArtifactService.BUCKET,
        projectId,
        second.data.artifact.sha256,
      );
      expect(storedSchema?.dialects.sqlite?.tables).toHaveProperty("users_v2");
    });
  });
});
