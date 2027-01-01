import { stripVTControlCharacters } from "node:util";

import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { vendorOptions } from "../atoms/vendorOptions.ts";
import { VendorCommand } from "../commands/VendorCommand.ts";
import type {
  VendorBuildOptions,
  VendorBuildResult,
  VendorDiffResult,
  VendorSyncResult,
} from "../services/VendorService.ts";
import { VendorService } from "../services/VendorService.ts";

describe("VendorCommand", () => {
  /**
   * The copy is on disk and the build has not pointed its manifest at
   * `dist`, so the vendored package still serves raw TypeScript. Reporting
   * success over that is how #Q2490 went unnoticed across three consumers.
   */
  describe("sync", () => {
    const createEnv = (
      buildErrors: string[],
      syncErrors: string[] = [],
      aborted?: VendorSyncResult["aborted"],
    ) => {
      class FakeVendorService extends VendorService {
        public override async sync(): Promise<VendorSyncResult> {
          return aborted
            ? { synced: [], errors: [], aborted }
            : { synced: ["alepha"], errors: syncErrors };
        }

        public override async build(
          options: VendorBuildOptions,
        ): Promise<VendorBuildResult> {
          return {
            built: buildErrors.length > 0 ? [] : options.packages,
            skipped: [],
            errors: buildErrors,
          };
        }
      }

      class TestVendorCommand extends VendorCommand {
        public testSync = this.sync;
      }

      const alepha = Alepha.create()
        .with({ provide: ShellProvider, use: MemoryShellProvider })
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
        .with({ provide: VendorService, use: FakeVendorService });
      alepha.store.set(vendorOptions, { packages: ["alepha"] });

      return {
        cli: alepha.inject(CliProvider),
        cmd: alepha.inject(TestVendorCommand),
        fs: alepha.inject(MemoryFileSystemProvider),
      };
    };

    it("fails when a vendored package fails to build", async ({ expect }) => {
      const { cli, cmd, fs } = createEnv([
        'Failed to build "alepha": Command exited with code 1',
      ]);
      await fs.writeFile("/project/yarn.lock", "");

      await expect(
        cli.run(cmd.testSync, { root: "/project", argv: "" }),
      ).rejects.toThrow(/1 vendored package failed to build/);
    });

    it("fails when a package was not synced, though the others built", async ({
      expect,
    }) => {
      const { cli, cmd, fs } = createEnv(
        [],
        ['Package "alpha" not found in remote'],
      );
      await fs.writeFile("/project/yarn.lock", "");

      await expect(
        cli.run(cmd.testSync, { root: "/project", argv: "" }),
      ).rejects.toThrow(/1 vendored package could not be synced/);
    });

    it("fails when local modifications stopped the sync", async ({
      expect,
    }) => {
      const { cli, cmd, fs } = createEnv([], [], {
        packages: [
          { name: "alepha", added: ["src/mine.ts"], modified: [], removed: [] },
        ],
        totalChanges: 1,
      });
      await fs.writeFile("/project/yarn.lock", "");

      await expect(
        cli.run(cmd.testSync, { root: "/project", argv: "" }),
      ).rejects.toThrow(/local modifications, nothing was synced/);
    });

    describe("in a Bun project", () => {
      const output = async (files: Record<string, string>) => {
        const { cli, cmd, fs } = createEnv([]);
        for (const [path, content] of Object.entries(files)) {
          await fs.writeFile(path, content);
        }
        const chunks: string[] = [];
        const write = process.stdout.write;
        process.stdout.write = ((chunk: string) => {
          chunks.push(chunk);
          return true;
        }) as typeof process.stdout.write;
        try {
          await cli.run(cmd.testSync, { root: "/project", argv: "" });
        } finally {
          process.stdout.write = write;
        }
        return { fs, printed: stripVTControlCharacters(chunks.join("")) };
      };

      it("writes a bunfig.toml with the hoisted linker when there is none", async ({
        expect,
      }) => {
        const { fs, printed } = await output({ "/project/bun.lock": "" });
        expect(await fs.readTextFile("/project/bunfig.toml")).toBe(
          '[install]\nlinker = "hoisted"\n',
        );
        expect(printed).toContain("Wrote bunfig.toml with the hoisted linker");
      });

      it("leaves a bunfig.toml that says it", async ({ expect }) => {
        const bunfig =
          '[install]\n  linker = "hoisted"\n\n[test]\nroot = "src"\n';
        const { fs, printed } = await output({
          "/project/bun.lock": "",
          "/project/bunfig.toml": bunfig,
        });
        expect(await fs.readTextFile("/project/bunfig.toml")).toBe(bunfig);
        expect(printed).not.toContain("linker");
      });

      it("says what to add to a bunfig.toml that does not say it, and edits nothing", async ({
        expect,
      }) => {
        const bunfig = '[install]\nlinker = "isolated"\n';
        const { fs, printed } = await output({
          "/project/bun.lock": "",
          "/project/bunfig.toml": bunfig,
        });
        expect(await fs.readTextFile("/project/bunfig.toml")).toBe(bunfig);
        expect(printed).toContain('Set linker = "hoisted" under [install]');
      });

      it("writes nothing in a project that installs with another package manager", async ({
        expect,
      }) => {
        const { fs } = await output({ "/project/yarn.lock": "" });
        expect(await fs.exists("/project/bunfig.toml")).toBe(false);
      });
    });

    it("succeeds when every vendored package builds", async ({ expect }) => {
      const { cli, cmd, fs } = createEnv([]);
      await fs.writeFile("/project/yarn.lock", "");

      await expect(
        cli.run(cmd.testSync, { root: "/project", argv: "" }),
      ).resolves.not.toThrow();
    });
  });

  describe("diff", () => {
    const runDiff = async (result: VendorDiffResult) => {
      class FakeVendorService extends VendorService {
        public override async diff(): Promise<VendorDiffResult> {
          return result;
        }
      }

      class TestVendorCommand extends VendorCommand {
        public testDiff = this.diff;
      }

      const alepha = Alepha.create()
        .with({ provide: ShellProvider, use: MemoryShellProvider })
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
        .with({ provide: VendorService, use: FakeVendorService });
      alepha.store.set(vendorOptions, { packages: ["alepha"] });
      const cli = alepha.inject(CliProvider);
      const cmd = alepha.inject(TestVendorCommand);

      const chunks: string[] = [];
      const original = process.stdout.write;
      process.stdout.write = ((chunk: string) => {
        chunks.push(String(chunk));
        return true;
      }) as typeof process.stdout.write;
      try {
        await cli.run(cmd.testDiff, { root: "/project", argv: "" });
      } finally {
        process.stdout.write = original;
      }
      return stripVTControlCharacters(chunks.join(""));
    };

    const unchanged = { name: "alepha", added: [], modified: [], removed: [] };

    it("says a listed package absent from the vendor directory is not vendored yet, and to run sync", async ({
      expect,
    }) => {
      const output = await runDiff({
        packages: [unchanged],
        totalChanges: 0,
        notVendored: ["@alepha/smtp"],
      });

      expect(output).toContain("No changes");
      expect(output).toContain(
        "@alepha/smtp: not vendored yet, run alepha vendor sync to add it",
      );
      expect(output).not.toContain("differ");
    });

    it("says it beside another package's changes", async ({ expect }) => {
      const output = await runDiff({
        packages: [{ ...unchanged, added: ["mine.ts"] }],
        totalChanges: 1,
        notVendored: ["@alepha/smtp"],
      });

      expect(output).toContain("alepha: 1 file differs");
      expect(output).toContain("@alepha/smtp: not vendored yet");
      expect(output).not.toContain("No changes");
    });

    it("does not say nothing changed when nothing is vendored", async ({
      expect,
    }) => {
      const output = await runDiff({
        packages: [],
        totalChanges: 0,
        notVendored: ["alepha"],
      });

      expect(output).toContain("alepha: not vendored yet");
      expect(output).not.toContain("No changes");
    });
  });
});
