import { $inject, $store, AlephaError, z } from "alepha";
import { PackageManagerUtils } from "alepha/cli";
import { $command, CommandError } from "alepha/command";
import { ConsoleColorProvider } from "alepha/logger";

import { vendorOptions } from "../atoms/vendorOptions.ts";
import type {
  VendorBuildResult,
  VendorDiffResult,
  VendorPackageDiff,
  VendorSyncResult,
} from "../services/VendorService.ts";
import { VendorService } from "../services/VendorService.ts";

export class VendorCommand {
  /**
   * Default remote when none is configured. The HTTPS URL is used so anyone
   * (CI runners, AI agents, contributors without SSH keys) can clone without
   * extra setup.
   */
  protected readonly defaultRemote = "https://github.com/alepha-dev/alepha";

  protected readonly options = $store(vendorOptions);
  protected readonly vendorService = $inject(VendorService);
  protected readonly color = $inject(ConsoleColorProvider);
  protected readonly pm = $inject(PackageManagerUtils);

  /**
   * Ensure vendor config is present and return resolved options.
   */
  protected resolveOptions() {
    if (!this.options) {
      throw new AlephaError(
        "Missing vendor configuration. Register vendor({ packages: [...] }) from alepha/cli/vendor in the plugins of alepha.config.ts.",
      );
    }
    return {
      remote: this.options.remote ?? this.defaultRemote,
      branch: this.options.branch ?? "main",
      tag: this.options.tag ?? "latest",
      dir: this.options.dir ?? ".vendor",
      packages: this.options.packages,
      build: this.options.build ?? true,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // alepha vendor sync
  // ─────────────────────────────────────────────────────────────────────────

  protected readonly syncFlags = z.object({
    force: z
      .boolean()
      .meta({ aliases: ["f"] })
      .describe("Skip local modification check")
      .optional(),
    remote: z
      .text({
        description:
          "Override the configured remote for this invocation. Accepts any git-clone URL, including local paths (`file:///abs/path/to/alepha`). Useful for CI canaries that need to sync against a local checkout instead of the published repo.",
      })
      .optional(),
  });

  protected readonly sync = $command({
    name: "sync",
    description: "Replace local packages with remote source",
    flags: this.syncFlags,
    handler: async ({ flags, root, run }) => {
      const opts = this.resolveOptions();
      const remote = flags.remote ?? opts.remote;
      const c = this.color;

      let result: VendorSyncResult = { synced: [], errors: [] };

      await run({
        name: `Syncing from ${this.describeSource(opts.tag, opts.branch)}`,
        handler: async () => {
          result = await this.vendorService.sync({
            root,
            remote,
            branch: opts.branch,
            tag: opts.tag,
            dir: opts.dir,
            packages: opts.packages,
            force: flags.force,
            build: opts.build,
          });
        },
      });

      if (result.aborted) {
        run.end();

        process.stdout.write(
          `\nLocal modifications detected. Use ${c.set("CYAN", "--force")} to overwrite.\n`,
        );

        for (const pkg of result.aborted.packages) {
          this.printPackageDiff(pkg);
        }

        process.stdout.write("\n");

        // Nothing was synced: a script must not read that as a success.
        throw new CommandError(
          "Vendored packages have local modifications, nothing was synced (see the changes above)",
        );
      }

      let buildResult: VendorBuildResult = {
        built: [],
        skipped: [],
        errors: [],
      };

      let linker: "written" | "kept" | "advise" = "kept";

      if (result.synced.length > 0) {
        const pmName = await this.pm.getPackageManager(root);
        // Before the install, which it changes: see `hoistBunLinker`.
        if (pmName === "bun") {
          linker = await this.vendorService.hoistBunLinker(root);
        }
        await run(`${pmName} install`, { root });

        // ⚠️ **After the install, and it has to be.** The vendored packages
        // are workspaces of this project, so the install is what puts their
        // devDependencies - `tsdown` among them - on disk. Building before
        // it has no toolchain to build with.
        //
        // Without this step the vendored copy serves raw TypeScript to
        // anything that loads it outside Vite, and `.tsx` cannot be loaded by
        // Node at all: any published package importing `alepha/react` is
        // unbootable in a project that vendors the framework (#Q2150). See
        // `VendorService.build`. A project that opts out with `build: false`
        // loads every vendored package through Vite and keeps the source
        // manifests the remote committed.
        if (opts.build) {
          await run({
            name: "Building vendored packages",
            handler: async () => {
              buildResult = await this.vendorService.build({
                root,
                dir: opts.dir,
                packages: result.synced,
                packageManager: pmName,
              });
            },
          });
        }
      }

      run.end();

      for (const error of [...result.errors, ...buildResult.errors]) {
        process.stdout.write(`${c.set("RED", "  error")} ${error}\n`);
      }

      if (result.synced.length > 0) {
        process.stdout.write(
          `\nSynced ${c.set("CYAN", String(result.synced.length))} ${result.synced.length === 1 ? "package" : "packages"} from ${c.set("CYAN", this.describeSynced(result, opts.branch))}\n`,
        );
        for (const pkg of result.synced) {
          process.stdout.write(`  ${c.set("GREEN", "\u2713")} ${pkg}\n`);
        }
      }

      if (result.stayed) {
        process.stdout.write(
          `\nStayed at ${c.set("CYAN", this.shortCommit(result.stayed.commit))}: the newest release, ${c.set("CYAN", result.stayed.release)}, does not contain it. A later sync moves to the first release that does.\n`,
        );
      }

      if (linker === "written") {
        process.stdout.write(
          `\nWrote ${c.set("CYAN", "bunfig.toml")} with the hoisted linker: vendored packages are workspaces, and Bun's default linker would give them and the app two copies of a dependency.\n`,
        );
      } else if (linker === "advise") {
        process.stdout.write(
          `\n${c.set("ORANGE", "warning")} Vendored packages are workspaces, and Bun's default linker can give them and the app two copies of a dependency. Set ${c.set("CYAN", 'linker = "hoisted"')} under ${c.set("CYAN", "[install]")} in ${c.set("CYAN", "bunfig.toml")}, then install again.\n`,
        );
      }

      process.stdout.write("\n");

      // A package the remote does not have was not copied: a typo in
      // `packages` must not read as a completed sync.
      if (result.errors.length > 0) {
        throw new CommandError(
          `${result.errors.length} vendored ${result.errors.length === 1 ? "package" : "packages"} could not be synced (see the errors above)`,
        );
      }

      // ⚠️ A failed build fails the sync. The copy is on disk, but its
      // manifest still points at `src`, so anything loading it outside Vite
      // gets raw TypeScript: the exact state the build exists to prevent.
      // Reporting success over it is how #Q2490 went unnoticed.
      if (buildResult.errors.length > 0) {
        throw new CommandError(
          `${buildResult.errors.length} vendored ${buildResult.errors.length === 1 ? "package" : "packages"} failed to build (see the errors above)`,
        );
      }
    },
  });

  // ─────────────────────────────────────────────────────────────────────────
  // alepha vendor diff
  // ─────────────────────────────────────────────────────────────────────────

  protected readonly diff = $command({
    name: "diff",
    description: "Compare local packages against the last synced commit",
    handler: async ({ root, run }) => {
      const opts = this.resolveOptions();

      let result: VendorDiffResult = { packages: [], totalChanges: 0 };

      await run({
        name: `Cloning ${opts.remote} at the last synced commit`,
        handler: async () => {
          result = await this.vendorService.diff({
            root,
            remote: opts.remote,
            branch: opts.branch,
            dir: opts.dir,
            packages: opts.packages,
            build: opts.build,
          });
        },
      });

      run.end();

      const notVendored = result.notVendored ?? [];

      if (result.totalChanges > 0) {
        for (const pkg of result.packages) {
          this.printPackageDiff(pkg);
        }
      } else if (result.packages.length > 0 || notVendored.length === 0) {
        process.stdout.write("\nNo changes\n");
      }

      for (const pkg of notVendored) {
        process.stdout.write(
          `\n${this.color.set("CYAN", pkg)}: not vendored yet, run ${this.color.set("CYAN", "alepha vendor sync")} to add it\n`,
        );
      }

      process.stdout.write("\n");
    },
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Helpers
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * What a sync is about to read, before the remote answered.
   */
  protected describeSource(tag: string, branch: string): string {
    if (tag === "latest") return branch;
    return tag === "release" ? "the newest release" : `release ${tag}`;
  }

  /**
   * What a sync read: the commit it stayed at, the release, or the branch.
   */
  protected describeSynced(result: VendorSyncResult, branch: string): string {
    if (result.stayed) return this.shortCommit(result.stayed.commit);
    return result.release ? `release ${result.release}` : branch;
  }

  protected shortCommit(commit: string): string {
    return commit.slice(0, 7);
  }

  protected printPackageDiff(pkg: VendorPackageDiff) {
    const c = this.color;
    const count = pkg.added.length + pkg.modified.length + pkg.removed.length;

    if (count === 0) {
      process.stdout.write(`\n${c.set("CYAN", pkg.name)}: no changes\n`);
      return;
    }

    process.stdout.write(
      `\n${c.set("CYAN", pkg.name)}: ${count} ${count === 1 ? "file differs" : "files differ"}\n`,
    );

    for (const file of pkg.added) {
      process.stdout.write(`  ${c.set("GREEN", "A")} ${file}\n`);
    }

    for (const fileDiff of pkg.modified) {
      process.stdout.write(`  ${c.set("ORANGE", "M")} ${fileDiff.file}\n`);
      for (const change of fileDiff.changes) {
        const prefix = change.type === "removed" ? "-" : "+";
        const color = change.type === "removed" ? "RED" : "GREEN";
        const lineNum = `L${change.line}`;
        process.stdout.write(
          `      ${c.set("DIM", lineNum.padEnd(5))} ${c.set(color, `${prefix} ${change.text}`)}\n`,
        );
      }
    }

    for (const file of pkg.removed) {
      process.stdout.write(`  ${c.set("RED", "D")} ${file}\n`);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Parent command
  // ─────────────────────────────────────────────────────────────────────────

  public readonly vendor = $command({
    name: "vendor",
    description: "Vendor Alepha packages into the project",
    children: [this.sync, this.diff],
    handler: async ({ help }) => {
      help();
    },
  });
}
