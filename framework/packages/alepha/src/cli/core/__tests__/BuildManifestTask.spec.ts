import { Alepha, AlephaError } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { WebSocketHost } from "alepha/websocket";
import { describe, expect, it } from "vitest";

import { dbOptions } from "../atoms/dbOptions.ts";
import { BuildManifestTask } from "../tasks/BuildManifestTask.ts";

/**
 * Exposes the protected writer so the manifest shape can be asserted without
 * driving a full build.
 */
class TestBuildManifestTask extends BuildManifestTask {
  public testWriteManifest = this.writeManifest.bind(this);
  public testResolveRuntimeVersion = this.resolveRuntimeVersion.bind(this);
}

/**
 * Minimal fake of the workspace's live `ctx.alepha`: only `primitives` is
 * exercised meaningfully; every other lookup `writeManifest` makes (`inject`,
 * `dump`) is wrapped in try/catch there, so a throwing stub is enough to
 * exercise the "resource absent" paths without a real Alepha instance.
 */
const fakeAlepha = {
  primitives: (name: string) =>
    name === "$websocket"
      ? [{ options: { channel: { options: { path: "/ws/chat" } } } }]
      : [],
  graph: () => ({}),
  inject: (name: string) => {
    if (name === "alepha.actor.ActorHostRegistry")
      return { list: () => [WebSocketHost.declaration] };
    throw new AlephaError(`Service not found: ${name}`);
  },
  dump: () => {
    throw new AlephaError("not available in this fake");
  },
};

/**
 * Same fake, but with the primitive answers parameterized per name, for the
 * `$websocket` / `$room` union cases.
 */
const fakeAlephaWithPrimitives = (byName: Record<string, string[]>) =>
  ({
    primitives: (name: string) =>
      (byName[name] ?? []).map((path) => ({
        options: { channel: { options: { path } } },
      })),
    graph: () => ({}),
    inject: (name: string) => {
      if (name === "alepha.actor.ActorHostRegistry")
        return {
          list: () =>
            Object.values(byName).some((paths) => paths.length)
              ? [WebSocketHost.declaration]
              : [],
        };
      throw new AlephaError(`Service not found: ${name}`);
    },
    dump: () => {
      throw new AlephaError("not available in this fake");
    },
  }) as any;

/**
 * Same fake, but answering `dump()` with a declared env surface: the shape
 * `writeManifest` reads to fill `env` and `secrets`.
 */
const fakeAlephaWithEnv = (env: Record<string, { secret?: boolean }>) =>
  ({
    primitives: () => [],
    graph: () => ({}),
    inject: (name: string) => {
      if (name === "alepha.actor.ActorHostRegistry") return { list: () => [] };
      throw new AlephaError(`Service not found: ${name}`);
    },
    dump: () => ({ env, providers: {} }),
  }) as any;

describe("BuildManifestTask", () => {
  const createTask = () => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    return {
      task: alepha.inject(TestBuildManifestTask),
      fs: alepha.inject(MemoryFileSystemProvider),
    };
  };

  const contextFor = (options: Record<string, unknown> = {}) =>
    ({
      alepha: fakeAlepha,
      root: "/root/my-app",
      options,
    }) as any;

  const readManifest = (fs: MemoryFileSystemProvider) =>
    JSON.parse(fs.getFileContent("/root/my-app/dist/manifest.json") ?? "{}");

  describe("writeManifest", () => {
    // Two DISJOINT lists (#Q2465): each declared key lands in exactly one, and
    // a key nobody annotated is a secret, which is the direction that fails safe.
    it("records declassified keys as variables, every other declared key as a secret", async () => {
      const { task, fs } = createTask();
      const ctx = contextFor();
      ctx.alepha = fakeAlephaWithEnv({
        STRIPE_SECRET_KEY: { secret: true },
        PUBLIC_URL: { secret: false },
        UNANNOTATED: {},
      });

      await task.testWriteManifest(ctx, "dist");

      const manifest = readManifest(fs);
      expect(manifest.secrets).toEqual([
        { name: "STRIPE_SECRET_KEY" },
        { name: "UNANNOTATED" },
      ]);
      expect(manifest.variables).toEqual([{ name: "PUBLIC_URL" }]);
    });

    it("records db.dialects, and nothing when the config lists none", async () => {
      const declared = Alepha.create().with({
        provide: FileSystemProvider,
        use: MemoryFileSystemProvider,
      });
      declared.set(dbOptions, { dialects: ["sqlite"] });
      const declaredFs = declared.inject(MemoryFileSystemProvider);
      await declared
        .inject(TestBuildManifestTask)
        .testWriteManifest(contextFor(), "dist");
      expect(readManifest(declaredFs).dialects).toEqual(["sqlite"]);

      const { task, fs } = createTask();
      await task.testWriteManifest(contextFor(), "dist");
      expect(readManifest(fs).dialects).toBeUndefined();
    });

    it("writes an empty variables list when nothing is declassified", async () => {
      const { task, fs } = createTask();
      const ctx = contextFor();
      ctx.alepha = fakeAlephaWithEnv({ PUBLIC_URL: {}, LOG_LEVEL: {} });

      await task.testWriteManifest(ctx, "dist");

      const manifest = readManifest(fs);
      expect(manifest.secrets).toEqual([
        { name: "LOG_LEVEL" },
        { name: "PUBLIC_URL" },
      ]);
      expect(manifest.variables).toEqual([]);
    });

    it("records TRACING_SAMPLE_RATIO for a workerd slice, so a prebuilt deploy keeps the traces opt-in", async () => {
      const { task, fs } = createTask();
      const ctx = contextFor({ runtime: "workerd" });
      ctx.env = { TRACING_SAMPLE_RATIO: "0.25" };

      await task.testWriteManifest(ctx, "dist");

      expect(readManifest(fs).cloudflare.tracingSampleRatio).toBe(0.25);
    });

    it("records no ratio when the build did not set one", async () => {
      const { task, fs } = createTask();
      const ctx = contextFor({ runtime: "workerd" });
      ctx.env = {};

      await task.testWriteManifest(ctx, "dist");

      expect(readManifest(fs).cloudflare).not.toHaveProperty(
        "tracingSampleRatio",
      );
    });

    it("captures registered $websocket channel paths into the manifest", async () => {
      const { task, fs } = createTask();

      await task.testWriteManifest(contextFor({ runtime: "workerd" }), "dist");

      const manifest = readManifest(fs);
      expect(manifest.cloudflare.websocketPaths).toEqual(["/ws/chat"]);
      expect(manifest.resources.hasWebSocket).toBe(true);
    });

    /**
     * A `$room` rides the same worker upgrade branch and the same Durable
     * Object as a `$websocket`, so an app whose realtime layer is rooms-only
     * must still record `hasWebSocket` + its channel paths; otherwise the
     * `--prebuilt` deploy path emits a worker with no WebSocket wiring.
     */
    it("unions $room channel paths into websocketPaths", async () => {
      const { task, fs } = createTask();
      const ctx = contextFor({ runtime: "workerd" });
      ctx.alepha = fakeAlephaWithPrimitives({
        $room: ["/ws/world", "/ws/party", "/ws/presence"],
      });

      await task.testWriteManifest(ctx, "dist");

      const manifest = readManifest(fs);
      expect(manifest.cloudflare.websocketPaths).toEqual([
        "/ws/world",
        "/ws/party",
        "/ws/presence",
      ]);
      expect(manifest.resources.hasWebSocket).toBe(true);
    });

    it("dedups a channel path shared by a $websocket and a $room", async () => {
      const { task, fs } = createTask();
      const ctx = contextFor({ runtime: "workerd" });
      ctx.alepha = fakeAlephaWithPrimitives({
        $websocket: ["/ws/chat"],
        $room: ["/ws/chat"],
      });

      await task.testWriteManifest(ctx, "dist");

      expect(readManifest(fs).cloudflare.websocketPaths).toEqual(["/ws/chat"]);
    });

    it("derives `project` from the workspace directory name, slugified", async () => {
      const { task, fs } = createTask();

      await task.testWriteManifest(contextFor(), "dist");

      // Slugified because the same value doubles as the wrangler placeholder
      // name, which must match `^[a-z0-9-]+$`.
      expect(readManifest(fs).project).toBe("my-app");
    });

    it("records the entry FILE so a deployer can spawn `<runtime> <entry>`", async () => {
      const { task, fs } = createTask();

      // A self-hosted deployer receives the build's contents and `migrations/`
      // with no package.json, so the entry point has to be in the manifest.
      //
      // ⚠️ A file, not the `dist` directory it used to be. The archive root is
      // the contents now, so `dist` would name a directory that is not there,
      // and `node dist` against it fails as "never became ready".
      await task.testWriteManifest(contextFor(), "dist");

      expect(readManifest(fs).runtimes[0].entry).toBe("index.node.js");
    });

    it("defaults the runtime to node when the build did not specify one", async () => {
      const { task, fs } = createTask();

      await task.testWriteManifest(contextFor(), "dist");

      expect(readManifest(fs).runtimes[0].runtime).toBe("node");
    });

    it("records the runtime the build targeted", async () => {
      const { task, fs } = createTask();

      await task.testWriteManifest(contextFor({ runtime: "bun" }), "dist");

      expect(readManifest(fs).runtimes[0].runtime).toBe("bun");
    });

    it("creates the dist directory rather than failing when it does not exist", async () => {
      const { task, fs } = createTask();

      // `writeFile` does not create parents. This used to be safe only by
      // accident: the manifest was written from the Cloudflare task, which ran
      // after the bundle steps had already created `dist/`.
      await task.testWriteManifest(contextFor(), "build");

      expect(fs.wasWritten("/root/my-app/build/manifest.json")).toBe(true);
    });
  });

  describe("run", () => {
    it("does not overwrite the manifest in prebuilt mode", async () => {
      const { task, fs } = createTask();
      const ctx = {
        ...contextFor(),
        // Prebuilt mode read this manifest off disk; rewriting it would only
        // re-emit the same data and would destroy the record of how the
        // artifact was actually built.
        manifest: { version: 1, project: "my-app" },
        run: async (_step: unknown) => {
          throw new AlephaError("run must not be called in prebuilt mode");
        },
      };

      await task.run(ctx);

      expect(fs.wasWritten("/root/my-app/dist/manifest.json")).toBe(false);
    });
  });

  describe("resolveRuntimeVersion", () => {
    it("keeps only the major so a runtime patch does not need a redeploy", async () => {
      const { task, fs } = createTask();
      await fs.writeFile(
        "/root/my-app/package.json",
        JSON.stringify({ engines: { node: "^26.1.0" } }),
      );

      // Pinning `26.1.0` would mean a runtime security fix cannot be picked
      // up without rebuilding and redeploying every app.
      expect(await task.testResolveRuntimeVersion("/root/my-app", "node")).toBe(
        "26",
      );
    });

    it("accepts range syntax", async () => {
      const { task, fs } = createTask();
      await fs.writeFile(
        "/root/my-app/package.json",
        JSON.stringify({ engines: { node: ">=26" } }),
      );

      expect(await task.testResolveRuntimeVersion("/root/my-app", "node")).toBe(
        "26",
      );
    });

    it("falls back to the major of the runtime that ran the build", async () => {
      const { task } = createTask();

      // No package.json at all: the honest second answer is the runtime whose
      // export conditions and syntax level the bundle was resolved against.
      expect(await task.testResolveRuntimeVersion("/root/my-app", "node")).toBe(
        process.versions.node.split(".")[0],
      );
    });

    it("reports no version for workerd", async () => {
      const { task } = createTask();

      // Cloudflare selects the workerd build via `compatibility_date`; there
      // is no version for a deployer to install.
      expect(
        await task.testResolveRuntimeVersion("/root/my-app", "workerd"),
      ).toBeUndefined();
    });
  });
});
