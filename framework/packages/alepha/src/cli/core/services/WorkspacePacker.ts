import { $inject, $store, AlephaError } from "alepha";
import type { RunnerMethod } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider, ShellProvider } from "alepha/system";

import { buildOptions } from "../atoms/buildOptions.ts";
import { ArchiveCompressor } from "./ArchiveCompressor.ts";
import { AssetWalker } from "./AssetWalker.ts";
import { BuildManifestReader } from "./BuildManifestReader.ts";

export interface WorkspacePackOptions {
  /**
   * Workspace directory holding `dist/` and, when the app has one,
   * `migrations/`. Everything the archive contains is resolved from here, and
   * `tar` runs with it as its working directory.
   */
  root: string;

  /**
   * The build's folder, relative to {@link root}. Defaults to the
   * `build.output.dist` of this process's config, which is not the one of an
   * app packed from the root of its workspace.
   */
  dist?: string;

  /**
   * Project name for the artifact filename.
   *
   * Taken verbatim when given, so a caller that passes it can build the same
   * filename without re-implementing {@link WorkspacePacker.slugify}. That
   * second derivation is exactly what let `pack` write one file while
   * `BayAdapter` looked for another. Omitted, the `package.json` `name` is
   * read and slugified.
   */
  name?: string;

  /**
   * Tag suffix, Docker-style. Defaults to `latest`.
   */
  tag?: string;

  /**
   * Directory the archive is written to. Defaults to {@link root}.
   */
  output?: string;

  /**
   * Progress reporting, when the caller has a runner to lend.
   *
   * Optional because the caller decides whether the tar deserves a line of
   * its own: `alepha pack` is the whole command so it does, while
   * `lore artifacts push` packs as one step among several.
   */
  run?: RunnerMethod;
}

export interface WorkspacePackResult {
  /**
   * `<project>-<tag>.tar.zst`, the name the archive was written under.
   */
  filename: string;

  /**
   * Absolute path of the archive, i.e. {@link WorkspacePackOptions.output}
   * joined with {@link WorkspacePackResult.filename}.
   */
  outputPath: string;
}

/**
 * Pack a built workspace into a deployable `tar.zst`.
 *
 * The tar contains everything a remote runner (Lore Deploy, Alepha Bay, or
 * any `alepha deploy --prebuilt` consumer) needs to deploy the app:
 *
 *   public/               client bundle and prerendered HTML
 *   server/<runtime>/     one chunk directory per server slice
 *   index.<runtime>.js    one entry wrapper per slice
 *   manifest.json         what the build declared
 *   migrations/           SQL files (if present), without `snapshot.json`
 *
 * ## ⚠️ The archive root is the CONTENTS, not a `dist/` wrapper
 *
 * `tar xf` yields `./public`, `./server`, `./index.node.js`, `./manifest.json`
 * and `./migrations` at the top. It used to yield `dist/` and `migrations/`,
 * and the manifest named the `dist` directory as its entry rather than a file.
 *
 * No compatibility alias is carried: Bay shipped its reader first, and every
 * artifact produced from here on has this shape. A consumer meeting the old
 * one should say so and ask for a redeploy, which is what Bay does.
 *
 * No source, no `alepha.config.ts`, no `package.json`: the deploy side reads
 * everything from `manifest.json` and never touches source.
 *
 * ## ⚠️ zstd, with a pinned window, and why that is not a detail
 *
 * A multi-slice artifact holds near-identical copies of the same bundle
 * megabytes apart. DEFLATE's match window is 32 KB, so gzip never sees the
 * second copy; zstd with long-range matching does, but only if its window is
 * large enough to hold both.
 *
 * Measured on Lore's node slice, duplicated (7.94 MB -> 15.88 MB raw):
 *
 * | | one slice | two slices | ratio |
 * | --- | --- | --- | --- |
 * | `gzip -9` | 1.72 MB | 3.44 MB | **2.00x** |
 * | zstd, default window | 1.45 MB | 2.88 MB | **1.99x** |
 * | zstd, pinned `windowLog` | 1.45 MB | 1.47 MB | **1.02x** |
 *
 * At the default window the dedup silently does not happen and the archive is
 * twice the size it should be. Nothing fails, which is the entire reason
 * {@link ArchiveCompressor.WINDOW_LOG} is pinned explicitly AND the ratio is
 * asserted in a spec: a pinned value alone drifts as apps outgrow it, and an
 * assertion alone never sets it.
 *
 * ## ⚠️ Why this is a service and not just `PackCommand`
 *
 * `Alepha.inject` registers the module that DECLARES a service, through a
 * `[MODULE]` back-reference. So `$inject(PackCommand)` from outside
 * `alepha/cli` does not pull in one command: it registers `AlephaCli` entire,
 * and the injecting binary grows a `build`, a `dev`, a `db` and a `verify` it
 * never asked for. Measured, before this service existed: `AlephaCommand`
 * plus `inject(PackCommand)` reported 25 commands.
 *
 * This class lives in `AlephaCliServices`, which is command-free, so a caller
 * that wants to pack can inject packing rather than the whole CLI.
 */
export class WorkspacePacker {
  protected readonly build = $store(buildOptions);
  protected readonly manifestReader = $inject(BuildManifestReader);
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly shell = $inject(ShellProvider);
  protected readonly compressor = $inject(ArchiveCompressor);

  /**
   * What an explicit name may contain.
   *
   * It lands verbatim in a path, so a separator or a parent reference would
   * write the archive outside the output directory. Deliberately the same
   * shape Bay validates an app key against, so the platform name it hands
   * over always passes.
   */
  protected readonly namePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

  /**
   * Include list: the CONTENTS of `dist/`, plus `migrations/` as a directory.
   *
   * ⚠️ These are no longer two equivalent entries. `dist` is unwrapped (its
   * contents land at the archive root) while `migrations` keeps its name,
   * because a deployer looks for `migrations/<dialect>` relative to the root.
   * {@link tarArguments} is where that asymmetry is expressed; this list only
   * says what to look for.
   */
  protected static readonly CANDIDATES = ["dist", "migrations"];

  /**
   * Paths that slip in via `dist/` and must not reach the archive:
   * {@link AssetWalker.EXCLUDES}, the one list every reader of a build's
   * assets shares (#Q3378), so a laptop deploy and a Lore deploy of one build
   * upload the same files.
   *
   * ⚠️ **`*.map` is on it, so this changes what EVERY `alepha pack`
   * produces**. Measured on Lore's `dist`, 266 of 267 server JS files had a
   * sibling map and they were roughly 5 MB of a 6.4 MB gzipped archive - a 4x
   * on every push, every pull and every stored version, and nothing read
   * them: no runtime loads a map out of a tarball.
   *
   * A sibling maps archive was packed and stored beside every Lore artifact
   * once (#Q1515), and removed unread (#Q3549): nothing symbolicated with it.
   * Maybe one day symbolicated production stacks will want the maps back,
   * from here or uploaded with the Worker, but not today.
   *
   * The entries are `tar` arguments, expanded by `tar` and not by the shell -
   * each is single-quoted at the call site, so an unquoted `*.map` cannot be
   * expanded against the cwd first. `--exclude='*.map'` matches at any depth
   * in GNU and BSD tar alike, which is the rule `AssetWalker.isExcluded`
   * reproduces.
   */
  protected static readonly EXCLUDES = AssetWalker.EXCLUDES;

  /**
   * Make a package name safe to use as a filename.
   *
   * A scoped name like `@acme/app` carries a path separator, so the archive
   * path pointed into a directory that does not exist and tar failed.
   * `@acme/app` → `acme-app`.
   *
   * Public, and the only copy: a caller that predicts the filename in order
   * to read the archive back has to slugify the same way, and the two copies
   * that used to exist were held together by a comment.
   *
   * `infra-lib`'s `NamingService` does the same thing for cloud resource
   * names, but `cli/core` must not depend on `infra-lib`: the dependency
   * runs the other way.
   */
  public slugify(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  /**
   * Write `<project>-<tag>.tar.zst` and say where it landed.
   */
  public async pack(
    options: WorkspacePackOptions,
  ): Promise<WorkspacePackResult> {
    const { root } = options;
    const project = await this.resolveName(root, options.name);
    const tag = options.tag ?? "latest";
    if (!this.namePattern.test(tag)) {
      throw new AlephaError(
        `Invalid --tag "${tag}": the artifact filename is built from it, so it must be a single filename segment matching ${this.namePattern}.`,
      );
    }
    const outputDir = options.output ?? root;
    const filename = `${project}-${tag}.tar.zst`;
    const outputPath = this.fs.join(outputDir, filename);

    const dist = options.dist ?? this.build.output?.dist ?? "dist";
    const includes = await this.resolveIncludes(root, dist);

    const write = async () => {
      // Under `.alepha/`, which every pack excludes, so an output directory
      // inside `dist/` never puts the staged copy in the archive twice.
      const staging = this.fs.join(outputDir, ".alepha", `${filename}.staging`);
      try {
        if (includes.includes("migrations")) {
          await this.stageMigrations(root, staging);
        }
        await this.writeArchive(
          root,
          outputPath,
          this.tarArguments(root, includes, staging, dist),
        );
      } finally {
        await this.fs.rm(staging, { recursive: true, force: true });
      }
    };

    if (options.run) {
      await options.run({ name: `pack → ${filename}`, handler: write });
    } else {
      await write();
    }

    return { filename, outputPath };
  }

  /**
   * The `tar` operands that put the build's contents at the archive root.
   *
   * ⚠️ **Repeated `-C` is the whole trick**, and it is positional: `tar`
   * changes directory where the option appears and the operands after it are
   * resolved from there. So `-C <root>/dist .` writes `./public`,
   * `./index.node.js` and the rest at the top, while a following
   * `-C <root> migrations` steps back out and adds that one as a named
   * directory. Both GNU and BSD tar read it this way.
   *
   * The alternative, `tar -C dist .` then a second archive appended, needs
   * `-r`, which no compressed stream supports.
   */
  protected tarArguments(
    root: string,
    includes: string[],
    staging: string,
    dist: string,
  ): string {
    const parts: string[] = [];
    for (const include of includes) {
      if (include === "dist") {
        // Unwrapped: its contents ARE the archive root.
        parts.push(`-C ${this.quote(this.fs.join(root, dist))} .`);
      } else {
        // Named, because a deployer looks for `migrations/<dialect>`, and
        // taken from the staged copy, which holds no `snapshot.json`.
        parts.push(`-C ${this.quote(staging)} ${this.quote(include)}`);
      }
    }
    return parts.join(" ");
  }

  /**
   * Copy `<root>/migrations` to `<staging>/migrations`, every file but the
   * `snapshot.json` drizzle-kit writes beside each `migration.sql` (#Q5318).
   *
   * ⚠️ **Nothing deployed reads a snapshot.** A deploy applies
   * `<tag>/migration.sql` only, and the one snapshot Lore's rollback check
   * reads is sent beside the archive by its CLI, from the checkout. Yet they
   * are the bulk of an artifact: about 400 KB each, one per migration,
   * measured at 83% of what a deploy held in memory for an app with 218 of
   * them, which is what ran Lore's deploy Worker out of memory.
   *
   * ⚠️ **A copy, not a `tar --exclude`.** tar matches an exclude pattern
   * unanchored, against any suffix of a member's path, in GNU and BSD tar
   * alike, so a pattern naming `migrations/<dialect>/<tag>/snapshot.json`
   * would also drop a `public/migrations/<x>/snapshot.json` the site serves,
   * and there is no portable way to anchor it. The SQL is small (about 1 MB
   * for those 218 migrations), so copying it aside is cheap, and the rule
   * stays where it is read: only under `migrations/`, at any depth there,
   * and nowhere else. An empty directory is not copied: nothing reads one.
   */
  protected async stageMigrations(
    root: string,
    staging: string,
  ): Promise<void> {
    const source = this.fs.join(root, "migrations");
    const target = this.fs.join(staging, "migrations");
    await this.fs.rm(staging, { recursive: true, force: true });
    await this.fs.mkdir(target, { recursive: true });
    // `hidden`, so a dot entry under `migrations/` is packed as before: tar
    // kept them, and only `snapshot.json` is meant to go.
    for (const entry of await this.fs.ls(source, {
      recursive: true,
      hidden: true,
    })) {
      const relative = entry.replace(/\\/g, "/");
      if (relative.split("/").pop() === WorkspacePacker.SNAPSHOT) {
        continue;
      }
      const from = this.fs.join(source, entry);
      // A recursive listing names directories too on the node provider.
      if (!(await this.fs.stat(from)).isFile) {
        continue;
      }
      const segments = relative.split("/");
      await this.fs.mkdir(this.fs.join(target, ...segments.slice(0, -1)), {
        recursive: true,
      });
      await this.fs.cp(from, this.fs.join(target, ...segments));
    }
  }

  /**
   * The file `alepha pack` leaves out of `migrations/`: see
   * {@link stageMigrations}.
   */
  protected static readonly SNAPSHOT = "snapshot.json";

  /**
   * One word of the `sh -c` script, single-quoted. A quote inside the value
   * closes the word, adds an escaped quote and opens it again, the POSIX
   * idiom, so a path holding `'`, `"`, `$` or a space stays one argument.
   */
  protected quote(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
  }

  /**
   * `tar -cf` to a temporary file, then zstd it into place.
   *
   * ⚠️ **Not `tar --zstd`.** That needs GNU tar 1.31+ on every machine that
   * packs, which macOS does not have, and it exposes no way to set
   * `windowLog`, which would make {@link ArchiveCompressor.WINDOW_LOG} unenforceable and
   * the dedup silently absent.
   *
   * ⚠️ **Not an in-memory buffer either.** Lore's uncompressed archive is
   * 61 MB and every slice added is another 30, so the tar goes to disk and is
   * streamed through the compressor. The temp file is removed whether the
   * compression succeeds or throws.
   */
  protected async writeArchive(
    root: string,
    outputPath: string,
    operands: string,
  ): Promise<void> {
    /*
      macOS sets COPYFILE_DISABLE=0 by default; tar will then include
      AppleDouble `._*` files. Force it off here so the tarball is portable.
      The explicit excludes cover `node_modules`, `.DS_Store` and friends,
      which slip in via `dist/`.
    */
    const excludes = WorkspacePacker.EXCLUDES.map(
      (p) => `--exclude=${this.quote(p)}`,
    ).join(" ");

    const tarPath = `${outputPath}.tar`;
    // `sh -c` so the env-var assignment is interpreted by the shell instead
    // of being taken as the binary name. The script is ONE argv entry, so
    // only `sh` parses it and {@link quote} is the only quoting it needs.
    await this.shell.run(
      [
        "sh",
        "-c",
        `COPYFILE_DISABLE=1 tar -cf ${this.quote(tarPath)} ${excludes} ${operands}`,
      ],
      { root },
    );

    try {
      await this.compressor.compress(tarPath, outputPath);
    } finally {
      await this.fs.rm(tarPath, { force: true });
    }
  }

  /**
   * The name the archive is filed under.
   *
   * An explicit one is taken verbatim and only validated; the `package.json`
   * fallback is slugified, because a scoped name is not a filename.
   */
  protected async resolveName(
    root: string,
    name: string | undefined,
  ): Promise<string> {
    if (name !== undefined) {
      if (!this.namePattern.test(name)) {
        throw new AlephaError(
          `Invalid --name "${name}": the artifact filename is built from it, so it must be a single filename segment matching ${this.namePattern}.`,
        );
      }
      return name;
    }

    const pkgPath = this.fs.join(root, "package.json");
    try {
      const pkg = await this.fs.readJsonFile<{ name?: string }>(pkgPath);
      if (!pkg.name) {
        throw new AlephaError(
          'Missing "name" in package.json: `alepha pack` needs it for the artifact filename. Pass `--name` to set it explicitly.',
        );
      }
      return this.slugify(pkg.name);
    } catch (err) {
      if (err instanceof AlephaError) throw err;
      throw new AlephaError(
        `Could not read package.json at ${pkgPath}. Run \`alepha pack\` from a workspace directory.`,
      );
    }
  }

  /**
   * What of `dist/` and `migrations/` exists, having refused the two shapes
   * that pack cleanly and then fail at deploy time.
   */
  protected async resolveIncludes(
    root: string,
    dist: string,
  ): Promise<string[]> {
    const includes: string[] = [];
    for (const candidate of WorkspacePacker.CANDIDATES) {
      if (
        await this.fs.exists(
          this.fs.join(root, candidate === "dist" ? dist : candidate),
        )
      ) {
        includes.push(candidate);
      }
    }

    if (!includes.includes("dist")) {
      throw new AlephaError(
        "dist/ missing: run `alepha build` before `alepha pack`.",
      );
    }
    const manifestPath = this.fs.join(root, dist, "manifest.json");
    if (!(await this.fs.exists(manifestPath))) {
      throw new AlephaError(
        `dist/manifest.json missing: it is required for prebuilt deploys. Rebuild with the current alepha version (\`alepha build\`).`,
      );
    }

    // An app that declares a database but ships no migrations is packed
    // silently and then fails at runtime with missing tables, far from the
    // cause. The mismatch is knowable here, so it is refused here.
    //
    // It is a real shape, not a hypothetical: in a monorepo the migrations
    // often live in a shared package (`packages/server/migrations`) while the
    // deployable workspace is `apps/<name>`, and a self-hosted runtime
    // resolves `migrations/<dialect>` relative to its own working directory,
    // so only what `pack` includes ever exists.
    const manifest = await this.manifestReader.read(manifestPath);
    if (manifest.resources?.hasDatabase && !includes.includes("migrations")) {
      throw new AlephaError(
        "This app declares a database but there is no `migrations/` next to " +
          "`dist/`, so the artifact would deploy with no schema and fail at " +
          "runtime with missing tables.\n\n" +
          "Generate them with `alepha db migrations create`, or, if they live " +
          "in another workspace, make them reachable from this one before " +
          "packing.",
      );
    }

    return includes;
  }
}
