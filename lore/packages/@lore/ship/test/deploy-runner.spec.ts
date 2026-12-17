import { Alepha } from "alepha";
import {
  CloudflareAssetManifest,
  WorkerCloudflareAdapter,
} from "alepha/cli/infra-lib";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreShipApi } from "../src/api/index.ts";
import {
  ArtifactTarReader,
  DeployAssetCache,
  DeployRunner,
} from "../src/api/index.ts";
import { DeployFileSystemProvider } from "../src/api/services/DeployFileSystemProvider.ts";
import { gzip, type TarEntry, tar } from "../src/testing/index.ts";

/**
 * The runner, driven end to end with only Cloudflare faked.
 *
 * ⚠️ **The ORDER is what this exists for.** A packed `wrangler.jsonc` carries
 * no `d1_databases`, no `r2_buckets` and no `vars`, deliberately (folio
 * #F1209), so `provision` has to run before the config is regenerated and the
 * ids it obtained are what the build reads. Uploading the packed config instead
 * is the implementation that looks right and produces a Worker whose
 * `DATABASE_URL` is absent - which `alepha/orm` answers by binding
 * `NodeSqliteProvider` and resolving `":memory:"`, saved from silence only by
 * `await import("node:sqlite")` failing on workerd. Loud, but by one step.
 *
 * ⚠️ **A replay is not checked here, and cannot be.** A retried or replayed
 * job execution runs the whole deploy again, so every step has to be safe to
 * repeat - but the fakes below replace the provisioning client and the
 * deployer whole, so no find-before-create, asset dedup or `d1_migrations`
 * guard ever runs under them. A replay driven through these fakes never
 * exercises what makes a replay safe. It is checked in two places instead:
 *
 * - `src/cli/infra-lib/__tests__/deployIdempotence.spec.ts` in alepha-dev/alepha
 *   runs one Worker deploy twice through the real clients, against a fake
 *   account behind `fetch` that refuses a duplicate the way Cloudflare does.
 * - `deployments.spec.ts`, beside this file, holds the half that is Lore's
 *   own: "does not re-run a deploy that already finished".
 *
 * One path neither covers: this runner hands its assets to the adapter through
 * `useAssets`, streamed out of the tarball, while the platform-lib spec lets
 * the adapter read them off a filesystem. Nothing checks that a replayed Lore
 * deploy uploads no asset a second time.
 */
describe("deploying an artifact from inside the Worker", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(LoreShipApi);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const packed = async (
    resources: Record<string, boolean> = {},
    extra: Record<string, string | TarEntry> = {},
  ) =>
    await gzip(
      tar({
        // A complete manifest, because `buildManifestSchema` is strict and
        // the adapter parses rather than casts: an artifact from a different
        // tool must be refused by name rather than emit a Worker with no
        // bindings and report success.
        //
        // ⚠️ It names no environment at all: Lore reads the environment out
        // of a ROW, never out of the artifact.
        "manifest.json": JSON.stringify({
          manifestVersion: 2,
          project: "my-app",
          runtimes: [
            { runtime: "node", entry: "index.node.js" },
            { runtime: "workerd", entry: "index.workerd.js" },
          ],
          crons: [],
          secrets: [],
          variables: [],
          cloudflare: { websocketPaths: [] },
          resources: {
            hasDatabase: true,
            hasBucket: false,
            hasAnalytics: false,
            hasKV: false,
            hasQueue: false,
            hasCron: false,
            hasWebSocket: false,
            ...resources,
          },
        }),
        // ⚠️ The WORKERD slice. A Cloudflare deploy uploads the slice the
        // generated `wrangler.jsonc` globs name, and a node slice is
        // deliberately not one of them: it is the other half of the same
        // artifact and the Worker cannot run it.
        "index.workerd.js":
          "export default { fetch: () => new Response('ok') };",
        "migrations/sqlite/0001_init/migration.sql":
          "CREATE TABLE t (id integer);",
        ...extra,
      }),
    );

  /**
   * Every Cloudflare call a deploy would make, recorded rather than sent.
   *
   * The adapter builds its two clients per call, so those factories are the
   * seam - which is also what keeps one deploy's credential out of another's.
   */
  const withFakeCloudflare = async (
    bytes: Uint8Array,
    options: { askForEveryAsset?: boolean } = {},
  ) => {
    const calls: string[] = [];
    const sent: string[] = [];
    const rows: string[] = [];
    const containers: Alepha[] = [];
    let uploaded: {
      scriptName?: string;
      bindings?: any[];
      mainModule?: string;
      modules?: Array<{ name: string; bytes: Uint8Array }>;
      assets?: {
        manifest: Record<string, unknown>;
        config?: Record<string, unknown>;
      };
    } = {};

    const provision = {
      ensureD1: async (name: string, options?: { knownId?: string }) => {
        calls.push(`provision:d1:${name}`);
        if (options?.knownId) calls.push(`known:d1:${options.knownId}`);
        return { uuid: "db-uuid", name };
      },
      ensureR2: async (name: string) => {
        calls.push(`provision:r2:${name}`);
      },
      ensureKV: async (title: string) => {
        calls.push(`provision:kv:${title}`);
        return { id: "kv-id", title };
      },
      ensureQueue: async (name: string) => {
        calls.push(`provision:queue:${name}`);
        return { queue_id: "q", queue_name: name };
      },
      resolveD1Id: async () => "db-uuid",
      // The rows an import writes are read back, as D1 would hold them: a
      // migration is recorded inside its own import (#Q4805).
      d1Query: async () => [{ results: rows.map((name) => ({ name })) }],
      d1Import: async (_id: string, sql: string) => {
        calls.push(`migrate:${sql.trim().slice(0, 20)}`);
        for (const match of sql.matchAll(/VALUES \('([^']+)'\)/g)) {
          rows.push(match[1] as string);
        }
      },
    };

    const deploy = {
      deploy: async (plan: typeof uploaded & { scriptName: string }) => {
        calls.push(`deploy:${plan.scriptName}`);
        uploaded = plan;
        // Cloudflare asking for every asset, as it does on a first deploy:
        // the second pass then streams each body to the upload.
        const assets = plan.assets as
          | {
              manifest: Record<string, unknown>;
              readAll?: (
                keys: Set<string>,
                onFile: (key: string) => Promise<void>,
              ) => Promise<void>;
            }
          | undefined;
        if (options.askForEveryAsset && assets?.readAll) {
          await assets.readAll(
            new Set(Object.keys(assets.manifest)),
            async (key) => {
              sent.push(key);
            },
          );
        }
      },
      // A copy with no domain answers on workers.dev (#Q2132), and the
      // adapter reads the account's subdomain to compose that address.
      getSubdomain: async () => "acme",
    };

    const runner = alepha.inject(DeployRunner);
    const container = (
      runner as unknown as { container: () => Alepha }
    ).container.bind(runner);

    Object.assign(runner as unknown as Record<string, unknown>, {
      // The bytes come from `$storage` in production; what is under test here
      // starts at the tarball.
      artifactStream: async () => new Blob([bytes as BlobPart]).stream(),
      container: () => {
        const child = container();
        containers.push(child);
        Object.assign(
          child.inject(WorkerCloudflareAdapter) as unknown as Record<
            string,
            unknown
          >,
          {
            provisioner: () => provision,
            deployer: () => deploy,
          },
        );
        return child;
      },
    });

    return {
      runner,
      calls,
      sent,
      uploaded: () => uploaded,
      // The deploy's own filesystem, to say what the unpack wrote.
      files: () => containers[0]!.inject(DeployFileSystemProvider),
    };
  };

  const request = (over: Record<string, unknown> = {}) => ({
    artifact: {
      app: "my-app",
      sha256: "a".repeat(64),
      fileId: "file-1",
    },
    env: "east-preview",
    // ⚠️ The copy's stored name, `<project>-<app>-<env>`. The project segment
    // is what keeps two Lore projects that both call an app `my-app` off each
    // other's database. `DeployService.resourceNameOf` decides it once; here it
    // is given.
    name: "acme-my-app-east-preview",
    credential: { apiToken: "host-token", accountId: "host-account" },
    ...over,
  });

  it("provisions, then builds, then migrates, then uploads", async ({
    expect,
  }) => {
    const { runner, calls } = await withFakeCloudflare(await packed());

    await runner.run(request() as never);

    expect(calls).toEqual([
      "provision:d1:acme-my-app-east-preview",
      "migrate:CREATE TABLE t (id i",
      "deploy:acme-my-app-east-preview",
    ]);
  });

  it("uploads bindings the packed config never carried", async ({ expect }) => {
    // ⚠️ The folio #F1209 property, stated as an assertion. The artifact's own
    // `wrangler.jsonc` has no `d1_databases` at all - it is not even in the
    // tarball - so a binding here can only have come from provisioning.
    const { runner, uploaded } = await withFakeCloudflare(await packed());

    await runner.run(request() as never);

    const d1 = uploaded().bindings?.find((it: any) => it.type === "d1");
    expect(d1).toMatchObject({ id: "db-uuid" });
  });

  describe("the Worker entry", () => {
    /**
     * The entry the upload carries as its main module, as text.
     */
    const entryOf = (plan: {
      mainModule?: string;
      modules?: Array<{ name: string; bytes: Uint8Array }>;
    }) => {
      const main = plan.modules?.find((it) => it.name === plan.mainModule);
      return main ? new TextDecoder().decode(main.bytes) : undefined;
    };

    it("keeps the artifact's own main.cloudflare.js", async ({ expect }) => {
      // ⚠️ #Q2677. The build step regenerates the entry with LORE's vendored
      // framework, while the bundle it imports was built with the APP's: an
      // entry emitting a hook the app's framework had retired made every
      // dynamic request of alepha.dev throw. The entry belongs to its bundle.
      const own =
        'import "./index.workerd.js"; export default { fetch: () => new Response("own") };';
      const { runner, uploaded } = await withFakeCloudflare(
        await packed({}, { "main.cloudflare.js": own }),
      );

      await runner.run(request() as never);

      expect(uploaded().mainModule).toBe("main.cloudflare.js");
      expect(entryOf(uploaded())).toBe(own);
    });

    it("generates one for an artifact that ships none", async ({ expect }) => {
      const { runner, uploaded } = await withFakeCloudflare(await packed());

      await runner.run(request() as never);

      expect(uploaded().mainModule).toBe("main.cloudflare.js");
      expect(entryOf(uploaded())).toContain("index.workerd.js");
    });
  });

  it("provisions only what the manifest says the app binds", async ({
    expect,
  }) => {
    // An over-broad answer bills somebody for a bucket their app never opens.
    const { runner, calls } = await withFakeCloudflare(
      await packed({ hasDatabase: false, hasBucket: true }),
    );

    await runner.run(request() as never);

    expect(calls.filter((it) => it.startsWith("provision:"))).toEqual([
      "provision:r2:acme-my-app-east-preview",
    ]);
    // No database means no migration either.
    expect(calls.some((it) => it.startsWith("migrate:"))).toBe(false);
  });

  it("takes the environment from the request, not from the artifact", async ({
    expect,
  }) => {
    // ⚠️ The epic's founding difference. `alepha infra` reads
    // `config.environments[env]` from a file the app committed; Lore has a ROW,
    // so an artifact built before this environment existed deploys to it with
    // no rebuild. The manifest here declares no environments at all.
    const { runner, calls } = await withFakeCloudflare(await packed());

    await runner.run(
      request({ env: "pr-482", name: "acme-my-app-pr-482" }) as never,
    );

    expect(calls).toContain("deploy:acme-my-app-pr-482");
  });

  describe("the name it provisions under", () => {
    /**
     * ⚠️ Cloudflare has no rename. A copy keeps the name its first deploy
     * gave it, so the runner must use it as is: recomposing it from the
     * current project, app or env would create an empty database beside the
     * live one and report success.
     */
    it("is the stored one, even when the project it names was renamed", async ({
      expect,
    }) => {
      const { runner, calls } = await withFakeCloudflare(
        await packed({ hasBucket: true }),
      );

      await runner.run(
        request({ name: "old-slug-my-app-east-preview" }) as never,
      );

      expect(calls).toEqual([
        "provision:d1:old-slug-my-app-east-preview",
        "provision:r2:old-slug-my-app-east-preview",
        "migrate:CREATE TABLE t (id i",
        "deploy:old-slug-my-app-east-preview",
      ]);
    });

    it("is the stored one when the copy's env was renamed since", async ({
      expect,
    }) => {
      // `app_instance_update` renames `env`. The copy's resources do not move
      // with it, so the stored name no longer ends in the env the row says.
      const { runner, calls } = await withFakeCloudflare(await packed());

      await runner.run(
        request({ env: "staging", name: "acme-my-app-east-preview" }) as never,
      );

      expect(calls).toContain("provision:d1:acme-my-app-east-preview");
      expect(calls).toContain("deploy:acme-my-app-east-preview");
    });
  });

  /**
   * ⚠️ **The archive path, which is the one `apps/docs` deploys through.** Its
   * `_headers` was listed in the asset manifest like any file, so Cloudflare
   * served `https://alepha.dev/_headers` as a page and applied none of it. The
   * adapter spec covers a deploy off a disk; this is the runner's own first
   * pass, which never writes `dist/public` to a filesystem at all.
   */
  it("sends _headers and _redirects as asset config, and uploads none of the three config files", async ({
    expect,
  }) => {
    const headers = "/*\n  X-Content-Type-Options: nosniff\n";
    const redirects = "/old /new 301\n";
    const { runner, uploaded } = await withFakeCloudflare(
      await packed(
        {},
        {
          // A directory entry, as `alepha pack` writes one: it is what makes
          // the build see a `public/` and emit an `assets` block at all.
          "public/": { typeflag: "5" },
          "public/index.html": "<!doctype html>",
          "public/_headers": headers,
          "public/_redirects": redirects,
          "public/.assetsignore": "*.map\n",
        },
      ),
    );

    await runner.run(request() as never);

    const assets = uploaded().assets!;
    // The manifest is the whole upload: Cloudflare asks for files by the
    // hashes it names, and the second pass streams only what it is asked for.
    expect(Object.keys(assets.manifest)).toEqual(["/index.html"]);
    expect(assets.config).toMatchObject({
      _headers: headers,
      _redirects: redirects,
    });
  });

  it("hands provision the database id the copy's last deploy recorded (#Q3386)", async ({
    expect,
  }) => {
    const { runner, calls } = await withFakeCloudflare(await packed());

    await runner.run(
      request({
        known: { d1: { name: "acme-my-app-east-preview", id: "db-recorded" } },
      }) as never,
    );

    expect(calls).toContain("known:d1:db-recorded");
  });

  it("leaves the node slice out of the isolate, and keeps the workerd one (#Q3383)", async ({
    expect,
  }) => {
    const { runner, files } = await withFakeCloudflare(
      await packed(
        {},
        {
          "index.node.js": "node entry",
          "server/node/chunk.js": "x".repeat(10_000),
          "server/workerd/chunk.js": "export const a = 1;",
        },
      ),
    );

    await runner.run(request() as never);

    expect(await files().exists("/deploy/server/node/chunk.js")).toBe(false);
    expect(await files().exists("/deploy/index.node.js")).toBe(false);
    expect(await files().exists("/deploy/server/workerd/chunk.js")).toBe(true);
    expect(await files().exists("/deploy/index.workerd.js")).toBe(true);
  });

  it("leaves a migration's snapshot.json out of the isolate, and still applies its SQL (#Q5319)", async ({
    expect,
  }) => {
    const { runner, calls, files, uploaded } = await withFakeCloudflare(
      await packed(
        {},
        {
          // What an archive packed before #Q5318 carries beside each SQL.
          "migrations/sqlite/0001_init/snapshot.json": JSON.stringify({
            tables: "x".repeat(10_000),
          }),
          // The pre-v1 layout's snapshots go too; its journal stays.
          "migrations/sqlite/meta/0000_snapshot.json": "{}",
          "migrations/sqlite/meta/_journal.json": "{}",
          // A site file of the same name is an asset, never a migration's.
          "public/": { typeflag: "5" as const },
          "public/migrations/0001/snapshot.json": "{}",
        },
      ),
    );

    await runner.run(request() as never);

    expect(
      await files().exists("/deploy/migrations/sqlite/0001_init/snapshot.json"),
    ).toBe(false);
    expect(
      await files().exists("/deploy/migrations/sqlite/0001_init/migration.sql"),
    ).toBe(true);
    expect(
      await files().exists("/deploy/migrations/sqlite/meta/0000_snapshot.json"),
    ).toBe(false);
    expect(
      await files().exists("/deploy/migrations/sqlite/meta/_journal.json"),
    ).toBe(true);
    expect(calls).toContain("migrate:CREATE TABLE t (id i");
    expect(Object.keys(uploaded().assets!.manifest)).toContain(
      "/migrations/0001/snapshot.json",
    );
  });

  describe("the asset list pushed with the build (#Q3381)", () => {
    const site = {
      "public/": { typeflag: "5" as const },
      "public/index.html": "page",
    };

    it("uploads from the pushed list, checking each body against its digest", async ({
      expect,
    }) => {
      const { runner, sent, uploaded } = await withFakeCloudflare(
        await packed({}, site),
        {
          askForEveryAsset: true,
        },
      );
      const digest = await new CloudflareAssetManifest().digest(
        new TextEncoder().encode("page"),
      );
      await alepha
        .inject(DeployAssetCache)
        .storePushed("artifacts", 7, "a".repeat(64), {
          version: 1,
          assets: [
            {
              path: "/index.html",
              sha256: digest,
              size: 4,
              contentType: "text/html; charset=utf-8",
            },
          ],
          config: {},
        });

      await runner.run(
        request({
          artifact: {
            app: "my-app",
            sha256: "a".repeat(64),
            fileId: "file-1",
            projectId: 7,
          },
        }) as never,
      );

      expect(Object.keys(uploaded().assets!.manifest)).toEqual(["/index.html"]);
      // Only `hash` and `size` reach Cloudflare, never Lore's digest.
      expect(uploaded().assets!.manifest["/index.html"]).toEqual({
        hash: await new CloudflareAssetManifest().cloudflareKey(
          digest,
          "/index.html",
        ),
        size: 4,
      });
      expect(sent).toEqual(["/index.html"]);
    });

    it("refuses a body that does not match the pushed digest", async ({
      expect,
    }) => {
      const { runner, sent } = await withFakeCloudflare(
        await packed({}, site),
        {
          askForEveryAsset: true,
        },
      );
      await alepha
        .inject(DeployAssetCache)
        .storePushed("artifacts", 7, "a".repeat(64), {
          version: 1,
          assets: [
            {
              path: "/index.html",
              sha256: "f".repeat(64),
              size: 4,
              contentType: "text/html; charset=utf-8",
            },
          ],
          config: {},
        });

      await expect(
        runner.run(
          request({
            artifact: {
              app: "my-app",
              sha256: "a".repeat(64),
              fileId: "file-1",
              projectId: 7,
            },
          }) as never,
        ),
      ).rejects.toThrow(/does not match the archive at \/index.html/);
      expect(sent).toEqual([]);
    });
  });

  describe("the manifest recorded at push (#Q2681)", () => {
    // A push may send `manifest.json` beside the bytes, and the row then
    // records what was sent. The deploy holds it to the archive's own copy.
    const archived = async (bytes: Uint8Array) =>
      (await new ArtifactTarReader().readManifest(bytes)) as Record<
        string,
        unknown
      >;

    it("deploys when it is the archive's own, whatever its key order", async ({
      expect,
    }) => {
      const bytes = await packed();
      const own = await archived(bytes);
      const reordered = Object.fromEntries(Object.entries(own).toReversed());
      const { runner, calls } = await withFakeCloudflare(bytes);

      await runner.run(
        request({
          artifact: {
            app: "my-app",
            tag: "1.2.3",
            sha256: "a".repeat(64),
            fileId: "file-1",
            manifest: JSON.stringify(reordered),
          },
        }) as never,
      );

      expect(calls).toContain("deploy:acme-my-app-east-preview");
    });

    it("refuses before provisioning anything when it differs", async ({
      expect,
    }) => {
      const bytes = await packed();
      const own = await archived(bytes);
      const { runner, calls } = await withFakeCloudflare(bytes);

      await expect(
        runner.run(
          request({
            artifact: {
              app: "my-app",
              tag: "1.2.3",
              sha256: "a".repeat(64),
              fileId: "file-1",
              manifest: JSON.stringify({
                ...own,
                runtimes: [{ runtime: "node", entry: "index.node.js" }],
              }),
            },
          }) as never,
        ),
      ).rejects.toThrow(/does not match the manifest.json inside the archive/);
      expect(calls).toEqual([]);
    });
  });

  it("runs with no deployment row at all", async ({ expect }) => {
    // A deploy driven from a test, or from the CLI against an instance whose
    // row does not exist yet, has nothing to write against and must still run.
    const { runner, calls } = await withFakeCloudflare(await packed());

    await runner.run(request() as never);

    expect(calls).toContain("deploy:acme-my-app-east-preview");
  });
});
