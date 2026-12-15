import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { AlephaSystem } from "../index.ts";
import { MemoryFileSystemProvider } from "../providers/MemoryFileSystemProvider.ts";
import { DataDirectory } from "../services/DataDirectory.ts";

describe("DataDirectory", () => {
  const create = (env: Record<string, string> = {}) => {
    const alepha = Alepha.create({ env }).with(AlephaSystem);
    return {
      dataDir: alepha.inject(DataDirectory),
      fs: alepha.inject(MemoryFileSystemProvider),
    };
  };

  describe("root", () => {
    it("defaults to node_modules/.alepha", ({ expect }) => {
      expect(create({ DATA_DIR: "" }).dataDir.root).toBe(
        "node_modules/.alepha",
      );
    });

    it("follows DATA_DIR", ({ expect }) => {
      expect(create({ DATA_DIR: "/var/lib/myapp" }).dataDir.root).toBe(
        "/var/lib/myapp",
      );
    });

    it("throws on a runtime with no local disk, pointing at $storage", ({
      expect,
    }) => {
      const { dataDir } = create({ ALEPHA_SERVERLESS: "true" });
      expect(() => dataDir.root).toThrow(/\$storage/);
      expect(() => dataDir.resolve("exports")).toThrow(/alepha\/bucket/);
    });

    it("throws on a Cloudflare Worker", ({ expect }) => {
      // What `Alepha.isServerless()` detects workerd by.
      const global = globalThis as { Cloudflare?: unknown };
      global.Cloudflare = {};
      try {
        expect(() => create().dataDir.root).toThrow(/no local disk/);
      } finally {
        delete global.Cloudflare;
      }
    });
  });

  describe("resolve", () => {
    it("joins segments under the root", ({ expect }) => {
      const { dataDir } = create({ DATA_DIR: "/var/lib/myapp/" });
      expect(dataDir.resolve("exports", "album.zip")).toBe(
        "/var/lib/myapp/exports/album.zip",
      );
      expect(dataDir.resolve()).toBe("/var/lib/myapp");
    });

    it("refuses a segment that climbs out of the root", ({ expect }) => {
      const { dataDir } = create({ DATA_DIR: "/var/lib/myapp" });
      expect(() => dataDir.resolve("..", "etc")).toThrow(/climbs out/);
      expect(() => dataDir.resolve("exports/../../etc")).toThrow(/climbs out/);
      expect(() => dataDir.resolve("exports\\..\\..")).toThrow(/climbs out/);
    });

    it("refuses an absolute segment", ({ expect }) => {
      const { dataDir } = create({ DATA_DIR: "/var/lib/myapp" });
      expect(() => dataDir.resolve("/etc/passwd")).toThrow(/absolute/);
      expect(() => dataDir.resolve("C:\\Windows")).toThrow(/absolute/);
    });
  });

  describe("path", () => {
    it("creates the directory, parents included, and returns it", async ({
      expect,
    }) => {
      const { dataDir, fs } = create({ DATA_DIR: "/data" });
      const dir = await dataDir.path("exports", "2026");
      expect(dir).toBe("/data/exports/2026");
      expect(await fs.exists("/data/exports/2026")).toBe(true);
      // Idempotent: a second call on an existing directory is fine.
      expect(await dataDir.path("exports", "2026")).toBe(dir);
    });

    it("refuses traversal before touching the disk", async ({ expect }) => {
      const { dataDir } = create({ DATA_DIR: "/data" });
      await expect(dataDir.path("..")).rejects.toThrow(/climbs out/);
    });
  });
});
