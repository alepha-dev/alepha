import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider, ShellProvider } from "alepha/system";

import type { BuildRuntime } from "../atoms/buildOptions.ts";
import { BuildManifestReader } from "./BuildManifestReader.ts";
import { BuildSlices } from "./BuildSlices.ts";
import { DesktopAdapterResolver } from "./DesktopAdapterResolver.ts";

/**
 * What `alepha compile` produces: one executable holding the app, its server
 * bundle and every file under `public/`.
 */
export interface WorkspaceCompileOptions {
  /**
   * The workspace root. `dist/` is read from here and the binary lands in it.
   */
  root: string;

  /**
   * File name of the binary inside `dist/`.
   */
  name: string;

  /**
   * Bun target triple, e.g. `bun-linux-arm64-musl`.
   *
   * ⚠️ **Not inherited from a default when the caller knows better.** A Bun
   * `--compile` binary is not fully static: the triple picks the libc, so an
   * image built on a `scratch` or distroless base has to be handed the musl
   * triple or it produces a container whose binary will not start, with an
   * error that says nothing about why. `alepha image` drives this rather than
   * taking whatever the host would default to.
   */
  target?: string;

  /**
   * Several binaries from ONE staged copy, each with its own name and
   * triple: `alepha image --platform linux/amd64,linux/arm64` compiles
   * `app-amd64` and `app-arm64`. Replaces `name` and `target`.
   *
   * ⚠️ One call, not one call per target: the cleanup removes the bun slice
   * once a binary exists, so a second call finds nothing to compile.
   */
  binaries?: Array<{ name: string; target: string }>;

  /**
   * Minify the compiled output.
   */
  minify?: boolean;

  /**
   * Compile to machine code ahead of time (`bun build --compile --aot`),
   * keeping class and function names. Experimental in Bun: it needs Bun 1.5,
   * and builds for the machine it runs on only.
   */
  aot?: boolean;

  /**
   * `dist` and `public` directory names, when they are not the defaults.
   */
  output?: { dist?: string; public?: string };

  /**
   * The slices the build produced, so the cleanup removes every entry wrapper
   * rather than guessing at one. Read from `manifest.json` when omitted.
   */
  runtimes?: BuildRuntime[];

  /**
   * The build time every embedded file takes as its modification time.
   */
  builtAt?: number;

  /**
   * Copy `migrations/` beside the binary. A bare binary needs them; an image
   * copies them itself.
   */
  migrations?: boolean;
}

/**
 * Compile a built workspace into one executable with `bun build --compile`,
 * its `public/` files embedded inside it.
 *
 * ## ⚠️ It compiles the BUN slice, and only that one
 *
 * `bun build --compile` is what exists, so the binary is a Bun binary and the
 * bundle it embeds has to be the one resolved against Bun's export conditions.
 * A `dist/` may hold several slices and the node slice runs under Bun, which
 * makes falling back to it plausible and wrong: it would compile the generic
 * build and quietly discard the reason the bun slice exists. A missing bun
 * slice is named instead.
 *
 * When Node gains the same capability this switches which slice it picks, and
 * nothing else moves.
 *
 * ## Why this is a service and not just `CompileCommand`
 *
 * The same reason {@link WorkspacePacker} is one: `Alepha.inject` registers the
 * module that DECLARES a service, so injecting a command from outside
 * `alepha/cli` registers the whole CLI. `alepha image` needs to compile
 * (#E63), and it must be able to without growing a `build`, a `dev` and a
 * `verify` it never asked for.
 */
export class WorkspaceCompiler {
  /**
   * What every compiled binary leaves alone in its working directory.
   */
  public static readonly NO_AUTOLOAD = [
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
  ] as const;

  /**
   * The first Bun release that compiles ahead of time. An older one ignores
   * `--aot` and writes an ordinary binary, without a word.
   */
  public static readonly AOT_BUN_VERSION = "1.5.0";

  /**
   * The one argument that makes a binary probe `/health` of the app already
   * running beside it and exit 0 or 1, without starting anything.
   */
  public static readonly HEALTHCHECK_ARGUMENT = "--alepha-healthcheck";

  /**
   * The file `bun build --compile` starts from, written into the staged copy.
   */
  public static readonly ENTRY = "index.compile.js";

  /**
   * Where an ahead-of-time compile keeps the server's source maps, inside
   * `dist/`. Neither the binary nor the image holds them: `alepha stacktrace`
   * reads them.
   */
  public static readonly SOURCE_MAPS = "sourcemaps";

  protected readonly manifestReader = $inject(BuildManifestReader);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly shell = $inject(ShellProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly slices = $inject(BuildSlices);
  protected readonly desktopAdapters = $inject(DesktopAdapterResolver);
  protected readonly log = $logger();

  /**
   * Compile `dist/` into one binary and say where it landed.
   *
   * Reads `./dist` and nothing else: it never unpacks an archive. If you have
   * one, unpack it first.
   */
  async compile(options: WorkspaceCompileOptions): Promise<string> {
    const distDir = options.output?.dist ?? "dist";
    const publicDir = options.output?.public ?? "public";
    const dist = this.fs.join(options.root, distDir);
    const bunEntry = this.slices.entryFileName("bun");

    await this.assertBunSlice(dist, bunEntry);
    await this.assertNoExternals(dist);
    const aot = options.aot ?? false;

    // Staged, like the desktop path: `dist/` is copied, the public files are
    // embedded into the COPY's entry and the copy is compiled, so a failure
    // leaves `dist/` exactly as the build wrote it. Embedding in place
    // appended the imports to `dist/index.bun.js` before `bun build`, nothing
    // rolled it back on failure, and a retry appended `import a0` again: a
    // SyntaxError that only a rebuild cured.
    //
    // ⚠️ Ahead of time, staged OUTSIDE the project. That compiler also follows
    // a `require` made with `createRequire`, and puts in the binary whatever
    // it finds in a `node_modules` above the bundle: Lore's grew from 146 to
    // 240 MB with Vite and drizzle-kit, which a built server never loads.
    const stage = aot
      ? this.fs.join(tmpdir(), `alepha-compile-${randomUUID()}`)
      : this.fs.join(options.root, "node_modules", ".alepha", "compile-stage");
    const stagedDist = this.fs.join(stage, "dist");
    const binaries = options.binaries?.length
      ? options.binaries
      : [
          {
            name: options.name,
            target:
              options.target ??
              this.defaultBunTarget({ musl: aot && this.hostUsesMusl() }),
          },
        ];
    if (aot) {
      for (const { target } of binaries) {
        this.assertAotTarget(target);
      }
      await this.assertAotBun();
    }
    const binary = this.fs.join(
      dist,
      this.binaryFileName(binaries[0].name, binaries[0].target),
    );
    await this.fs.rm(stage, { recursive: true, force: true });
    try {
      await this.fs.mkdir(stage, { recursive: true });
      await this.fs.cp(dist, stagedDist, { recursive: true });
      await this.embedPublicFiles(
        stagedDist,
        publicDir,
        options.builtAt ?? this.dateTime.nowMillis(),
        bunEntry,
      );
      await this.writeEntry(stagedDist, bunEntry);

      for (const { name, target } of binaries) {
        await this.shell.run(
          this.compileCommand({
            outfile: name,
            target,
            minify: options.minify ?? true,
            aot,
          }).join(" "),
          { root: stagedDist },
        );
        const file = this.binaryFileName(name, target);
        const staged = this.fs.join(stagedDist, file);
        if (!(await this.fs.exists(staged))) {
          throw new AlephaError(
            `\`bun build --compile\` finished but wrote no '${file}' in ${stagedDist}.`,
          );
        }
      }
      for (const { name, target } of binaries) {
        const file = this.binaryFileName(name, target);
        const out = this.fs.join(dist, file);
        await this.fs.rm(out, { force: true });
        await this.fs.cp(this.fs.join(stagedDist, file), out);
      }
    } finally {
      await this.fs.rm(stage, { recursive: true, force: true });
    }

    await this.fs.rm(this.fs.join(dist, WorkspaceCompiler.SOURCE_MAPS), {
      recursive: true,
      force: true,
    });
    if (aot) {
      await this.keepSourceMaps(dist);
    }
    await this.cleanupPreCompileArtifacts(
      dist,
      publicDir,
      options.runtimes ?? (await this.declaredRuntimes(dist)),
    );

    if (options.migrations !== false) {
      await this.copyMigrations(options.root, dist);
    }

    for (const { name, target } of binaries) {
      await this.logBinary(
        this.fs.join(dist, this.binaryFileName(name, target)),
      );
    }
    return binary;
  }

  /**
   * Prepare what a Dockerfile's build stage compiles, in `<dist>/<stage>`:
   * the bun slice with its public files embedded, and nothing else. No source
   * map: a build stage's layers can end up in a shared cache.
   *
   * ⚠️ Unlike {@link compile}, `dist/` is left as the build wrote it: the
   * binary is compiled by Docker, so nothing here knows it succeeded.
   */
  public async prepareImageStage(options: {
    root: string;
    stage: string;
    output?: { dist?: string; public?: string };
    builtAt?: number;
  }): Promise<void> {
    const dist = this.fs.join(options.root, options.output?.dist ?? "dist");
    const publicDir = options.output?.public ?? "public";
    const bunEntry = this.slices.entryFileName("bun");
    await this.assertBunSlice(dist, bunEntry);
    await this.assertNoExternals(dist);

    const stage = this.fs.join(dist, options.stage);
    await this.fs.rm(stage, { recursive: true, force: true });
    await this.fs.mkdir(stage, { recursive: true });
    for (const name of [
      bunEntry,
      "package.json",
      publicDir,
      this.slices.serverDir("bun"),
    ]) {
      const from = this.fs.join(dist, name);
      if (await this.fs.exists(from)) {
        await this.fs.cp(from, this.fs.join(stage, name), { recursive: true });
      }
    }
    for (const map of await this.serverSourceMaps(stage)) {
      await this.fs.rm(this.fs.join(stage, map));
    }
    await this.embedPublicFiles(
      stage,
      publicDir,
      options.builtAt ?? this.dateTime.nowMillis(),
      bunEntry,
    );
    await this.writeEntry(stage, bunEntry);

    await this.fs.rm(this.fs.join(dist, WorkspaceCompiler.SOURCE_MAPS), {
      recursive: true,
      force: true,
    });
    await this.keepSourceMaps(dist);
  }

  /**
   * The bun slice's source maps, relative to `dist`.
   */
  protected async serverSourceMaps(dist: string): Promise<string[]> {
    const serverDir = this.slices.serverDir("bun");
    const dir = this.fs.join(dist, serverDir);
    if (!(await this.fs.exists(dir))) {
      return [];
    }
    return (await this.fs.ls(dir, { recursive: true }))
      .map((file) => file.replace(/\\/g, "/"))
      .filter((file) => file.endsWith(".js.map"))
      .map((file) => `${serverDir}/${file}`)
      .sort();
  }

  /**
   * Copy the bun slice's source maps under {@link SOURCE_MAPS}, at the path
   * the binary's stack traces name: `./server/bun/<chunk>.js:10:7402` is read
   * with `sourcemaps/server/bun/<chunk>.js.map`.
   */
  protected async keepSourceMaps(dist: string): Promise<void> {
    for (const map of await this.serverSourceMaps(dist)) {
      const to = this.fs.join(dist, WorkspaceCompiler.SOURCE_MAPS, map);
      await this.fs.mkdir(to.slice(0, to.lastIndexOf("/")), {
        recursive: true,
      });
      await this.fs.cp(this.fs.join(dist, map), to);
    }
  }

  /**
   * Write {@link ENTRY}: the binary answers one reserved invocation, the
   * health probe of an image that carries no shell and no runtime to probe
   * with, and starts the app for any other.
   *
   * ⚠️ The app is imported, never listed first: a static import would load
   * every module of the app before the argument is read, and Docker runs the
   * probe every second while the container starts. The probe only counts as
   * the one argument given, so an app that reads its own arguments keeps them.
   */
  protected async writeEntry(dist: string, bunEntry: string): Promise<void> {
    await this.fs.writeFile(
      this.fs.join(dist, WorkspaceCompiler.ENTRY),
      `// Written by \`alepha compile\`.
if (process.argv.length === 3 && process.argv[2] === "${WorkspaceCompiler.HEALTHCHECK_ARGUMENT}") {
  const ok = await fetch(\`http://127.0.0.1:\${process.env.SERVER_PORT || 3000}/health\`).then((it) => it.ok, () => false);
  process.exit(ok ? 0 : 1);
}
await import("./${bunEntry}");
`,
    );
  }

  /**
   * Refuse a Bun that has no `--aot`, by version.
   *
   * ⚠️ Bun 1.4 accepts the flag and ignores it: the build succeeds and the
   * binary is an ordinary one.
   */
  protected async assertAotBun(): Promise<void> {
    const wanted = WorkspaceCompiler.AOT_BUN_VERSION;
    const { exitCode, stdout } = await this.shell.capture(["bun", "--version"]);
    const found = stdout.trim();
    const [major = 0, minor = 0] = found.split(".").map(Number);
    const [wantedMajor, wantedMinor] = wanted.split(".").map(Number);
    if (
      exitCode === 0 &&
      (major > wantedMajor || (major === wantedMajor && minor >= wantedMinor))
    ) {
      return;
    }
    throw new AlephaError(
      `\`--aot\` needs Bun ${wanted} or later, and ${
        exitCode === 0 && found
          ? `this machine has ${found}`
          : "`bun --version` did not answer"
      }. Upgrade Bun, or drop \`--aot\`.`,
    );
  }

  /**
   * Refuse a target that is not this machine: Bun has no cross-compilation
   * ahead of time. `-baseline` and `-modern` name a processor generation, not
   * another platform.
   */
  protected assertAotTarget(target: string): void {
    const host = this.defaultBunTarget({ musl: this.hostUsesMusl() });
    if (target.replace(/-(baseline|modern)(?=-|$)/, "") === host) {
      return;
    }
    throw new AlephaError(
      `\`--aot\` cannot compile for another platform: this machine is '${host}', and the target is '${target}'. ` +
        "For a Linux image, use `alepha image --compile --aot`, which compiles inside Docker. " +
        "Otherwise run the command on a machine of that platform.",
    );
  }

  /**
   * The file `bun build --compile --outfile <name>` writes for a target: Bun
   * appends `.exe` for a `bun-windows-*` target (#Q3729), on a Windows host
   * and in a cross-compile alike, unless the name already ends so.
   */
  protected binaryFileName(name: string, target: string): string {
    return target.includes("windows") && !name.toLowerCase().endsWith(".exe")
      ? `${name}.exe`
      : name;
  }

  /**
   * Compile `dist/` into a native macOS app, `dist/<name>.app`, with
   * `@alepha/desktop` resolved from the app's own dependencies.
   *
   * ⚠️ **Nothing in `dist/` changes until everything succeeded.** Every check
   * (the config, the host, the target, the bun slice, the package, the tools)
   * runs first. Then `dist/` is copied into a staging directory, where the
   * public files are embedded, the shell, supervisor and server Worker
   * entries are generated and compiled, and the bundle is assembled. Only a
   * finished bundle is promoted into `dist/`, after which the inputs the
   * binary now carries are removed, as an ordinary compile does. A failure
   * anywhere leaves `dist/` exactly as the build wrote it, so the command can
   * simply be run again.
   *
   * V1 targets the machine it runs on: macOS, its own architecture.
   */
  async compileDesktop(
    options: WorkspaceCompileOptions & {
      config: unknown;
      /**
       * Compile-time fixture injection for the clean-room CI fixture
       * (#Q2522), never a flag or an environment switch: `shell` replaces the
       * generated shell entry (a headless window that drives the app over
       * HTTP), the host's own Bun target is used on any platform, the macOS
       * tools are not required, and no bundle is assembled (`migrations/` is
       * copied beside the executable instead). The server
       * Worker, the supervisor and the admission guard are the real ones.
       */
      headless?: { shell: string };
    },
  ): Promise<string> {
    const distDir = options.output?.dist ?? "dist";
    const publicDir = options.output?.public ?? "public";
    const dist = this.fs.join(options.root, distDir);
    const bunEntry = this.slices.entryFileName("bun");
    const native = `bun-darwin-${this.hostArch()}`;

    const headless = options.headless;
    if (!headless && this.hostPlatform() !== "darwin") {
      throw new AlephaError(
        `\`alepha compile --desktop\` builds a macOS app and runs on macOS only (this machine is ${this.hostPlatform()}).`,
      );
    }
    const target =
      options.target ?? (headless ? this.defaultBunTarget() : native);
    if (!headless && target !== native) {
      throw new AlephaError(
        `\`alepha compile --desktop\` targets this Mac only (${native}), not '${target}'. Run \`alepha compile --desktop\` without --target, on a Mac of the architecture you want.`,
      );
    }
    if (!options.config || typeof options.config !== "object") {
      throw new AlephaError(
        "`alepha compile --desktop` needs a top-level `desktop: { name, identifier }` in alepha.config.ts.",
      );
    }
    await this.assertBunSlice(dist, bunEntry);
    await this.assertNoExternals(dist);
    const adapter = await this.desktopAdapters.resolve(options.root);
    const config = await adapter.preflight({
      root: options.root,
      config: options.config,
      target,
      bundle: !headless,
    });
    const runtimes = options.runtimes ?? (await this.declaredRuntimes(dist));

    const stage = this.fs.join(
      options.root,
      "node_modules",
      ".alepha",
      "desktop-stage",
    );
    const stagedDist = this.fs.join(stage, "dist");
    await this.fs.rm(stage, { recursive: true, force: true });
    try {
      await this.fs.mkdir(stage, { recursive: true });
      await this.fs.cp(dist, stagedDist, { recursive: true });
      await this.embedPublicFiles(
        stagedDist,
        publicDir,
        options.builtAt ?? this.dateTime.nowMillis(),
        bunEntry,
      );
      const entries = await adapter.writeEntries({ dist: stagedDist, config });
      if (headless) {
        await this.fs.cp(headless.shell, this.fs.join(stagedDist, entries[0]));
      }
      await this.shell.run(
        this.buildDesktopCompileCommand(
          options.name,
          target,
          options.minify ?? true,
          entries,
        ),
        { root: stagedDist },
      );
      const staged = headless
        ? this.fs.join(stagedDist, options.name)
        : await adapter.assemble({
            root: options.root,
            stage,
            dist: stagedDist,
            binary: this.fs.join(stagedDist, options.name),
            name: options.name,
            config,
          });

      const artifact = this.fs.join(dist, staged.split("/").pop() ?? "");
      await this.fs.rm(artifact, { recursive: true, force: true });
      await this.fs.cp(staged, artifact, { recursive: true });
      await this.cleanupPreCompileArtifacts(dist, publicDir, runtimes);
      if (headless) {
        // No bundle carries them: beside the executable, which is where a
        // bare desktop executable looks for its resources.
        await this.copyMigrations(options.root, dist);
      }
      this.log.info(`Desktop app → ${artifact}`);
      return artifact;
    } finally {
      await this.fs.rm(stage, { recursive: true, force: true });
    }
  }

  /**
   * The `bun build --compile` invocation for a desktop app: the shell is the
   * main entry, the supervisor and the server Worker bootstrap are embedded
   * beside it. An argv array, never a parsed string: nothing here is
   * re-split on a space.
   */
  protected buildDesktopCompileCommand(
    name: string,
    target: string,
    minify: boolean,
    entries: string[],
  ): string[] {
    return [
      "bun",
      "build",
      "--compile",
      ...WorkspaceCompiler.NO_AUTOLOAD,
      `--target=${target}`,
      ...(minify ? ["--minify"] : []),
      `--outfile=${name}`,
      ...entries,
    ];
  }

  /**
   * The machine's platform. A method, so a spec can play another one.
   */
  protected hostPlatform(): string {
    return process.platform;
  }

  /**
   * The machine's architecture. A method, so a spec can play another one.
   */
  protected hostArch(): string {
    return process.arch;
  }

  /**
   * Whether this machine is a Linux with musl rather than glibc. A method, so
   * a spec can play another one.
   */
  protected hostUsesMusl(): boolean {
    if (this.hostPlatform() !== "linux") {
      return false;
    }
    const report = process.report?.getReport() as
      | { header?: { glibcVersionRuntime?: string } }
      | undefined;
    return !!report?.header && !report.header.glibcVersionRuntime;
  }

  /**
   * The Bun target triple when the caller names none: this machine.
   *
   * ⚠️ **A caller that is not targeting this machine must say so.** `alepha
   * image` always passes `linux: true`, because an image runs Linux whatever
   * the machine that built it, and the libc, because a Bun `--compile` binary
   * is dynamically linked and the triple picks its interpreter. Getting either
   * wrong produces a container that exits immediately with
   * `exec /app/app: no such file or directory`, which names a file that is
   * right there.
   */
  public defaultBunTarget(
    options: { linux?: boolean; musl?: boolean } = {},
  ): string {
    const arch =
      process.arch === "x64" || process.arch === "arm64"
        ? process.arch
        : undefined;
    const platform =
      process.platform === "darwin"
        ? "darwin"
        : process.platform === "linux"
          ? "linux"
          : process.platform === "win32"
            ? "windows"
            : undefined;

    // musl is a SUFFIX on the linux triple, never a platform of its own, so
    // asking for it is also asking for linux.
    const linux = options.linux || options.musl;
    if (!arch || (!linux && !platform)) {
      throw new AlephaError(
        `No Bun target for '${process.platform}-${process.arch}'. Pass --target with an explicit Bun triple.`,
      );
    }

    if (!linux) {
      return `bun-${platform}-${arch}`;
    }
    return options.musl ? `bun-linux-${arch}-musl` : `bun-linux-${arch}`;
  }

  /**
   * The `bun build --compile` invocation, one word per entry. Runs from the
   * staged copy of `dist/`, so the entry path stays relative. The one place
   * its flags are written: `alepha compile` runs it, and the build stage of
   * an ahead-of-time image holds it.
   *
   * No `target` means the platform it runs on, which is what a build stage
   * wants.
   *
   * ⚠️ `--keep-names` goes with `--aot`: without it the logs name a service
   * `Lebl` or `fsJ`.
   *
   * ⚠️ No `.env` nor `bunfig.toml` autoload: Bun's default reads them from
   * the directory the binary is started in, so a stray file there would
   * silently reconfigure a deployed app. Its configuration is its
   * environment, as with `node dist`.
   */
  public compileCommand(options: {
    outfile: string;
    target?: string;
    minify: boolean;
    aot: boolean;
  }): string[] {
    return [
      "bun",
      "build",
      "--compile",
      ...(options.aot ? ["--aot", "--keep-names"] : []),
      ...WorkspaceCompiler.NO_AUTOLOAD,
      ...(options.target ? [`--target=${options.target}`] : []),
      ...(options.minify ? ["--minify"] : []),
      `--outfile=${options.outfile}`,
      WorkspaceCompiler.ENTRY,
    ];
  }

  /**
   * Every slice the build declared, from the manifest.
   *
   * ⚠️ **It has to be every one, not just the compiled slice.** Compiling
   * consumes `dist/`: `server/` and `public/` both go, because the binary
   * carries them. A sibling `index.node.js` left behind then imports a
   * `server/node/` that is no longer there: a file that looks runnable,
   * is not, and fails at `node index.node.js` with a resolution error rather
   * than anything naming the compile that removed its chunks.
   *
   * The manifest is the discovery mechanism for slices, so it is what is read.
   * A missing or incompatible manifest is refused.
   */
  protected async declaredRuntimes(dist: string): Promise<BuildRuntime[]> {
    const manifest = await this.manifestReader.read(
      this.fs.join(dist, "manifest.json"),
    );
    return manifest.runtimes
      .map((slice) => slice.runtime)
      .filter((runtime): runtime is BuildRuntime => runtime !== "static");
  }

  /**
   * Refuse a `dist/` with no bun slice, by name.
   *
   * ⚠️ **Never a fallback to whatever slice is there.** The node slice runs
   * under Bun, so compiling it would succeed and produce a working binary,
   * built from the generic bundle, with every Bun-native API and every
   * dependency the bun conditions exist to drop still in it. A binary that
   * works is the worst possible failure here, because nothing ever says the
   * slice was wrong.
   */
  protected async assertBunSlice(dist: string, entry: string): Promise<void> {
    if (await this.fs.exists(this.fs.join(dist, entry))) {
      return;
    }
    throw new AlephaError(
      `\`alepha compile\` needs the bun slice, and \`${entry}\` is not in the build. ` +
        "Rebuild with `alepha build --runtime bun` (or add `bun` to `build.runtime`).",
    );
  }

  /**
   * Compiling requires fully-bundled output. If Vite left anything in
   * `dist/package.json`'s `dependencies`, fail loudly so the user can
   * either bundle the dep or not compile.
   */
  protected async assertNoExternals(dist: string): Promise<void> {
    const pkgPath = this.fs.join(dist, "package.json");
    if (!(await this.fs.exists(pkgPath))) {
      return;
    }
    let pkg: { dependencies?: Record<string, string> };
    try {
      pkg = JSON.parse(await this.fs.readTextFile(pkgPath));
    } catch {
      return;
    }
    const names = Object.keys(pkg.dependencies ?? {});
    if (names.length > 0) {
      throw new AlephaError(
        `Cannot compile: the following dependencies were not bundled by Vite: ${names.join(", ")}. ` +
          "All dependencies must be bundleable to produce a single-binary build.",
      );
    }
  }

  /**
   * Append the embedding to the bun slice's entry wrapper: one file import per public
   * file, in a stable order, and the map the app reads at boot. Dot files
   * are left out, as the disk source leaves them out. An app with no client
   * has nothing to embed.
   */
  protected async embedPublicFiles(
    dist: string,
    publicDir: string,
    builtAt: number,
    entry: string,
  ): Promise<void> {
    const pub = this.fs.join(dist, publicDir);
    if (!(await this.fs.exists(pub))) {
      return;
    }

    const files: string[] = [];
    const entries = (await this.fs.ls(pub, { recursive: true }))
      .map((entry) => entry.replace(/\\/g, "/"))
      .sort();
    for (const entry of entries) {
      const stat = await this.fs.stat(this.fs.join(pub, entry));
      if (!stat.isDirectory) {
        files.push(entry);
      }
    }
    if (files.length === 0) {
      return;
    }

    const imports = files.map(
      (file, i) =>
        `import a${i} from ${JSON.stringify(`./${publicDir}/${file}`)} with { type: "file" };`,
    );
    const map = files
      .map((file, i) => `${JSON.stringify(`/${file}`)}: a${i}`)
      .join(", ");

    const indexPath = this.fs.join(dist, entry);
    const index = await this.fs.readTextFile(indexPath);
    await this.fs.writeFile(
      indexPath,
      `${index.trimEnd()}\n\n` +
        "// Embedded by `alepha compile`: every public file, read from inside the binary.\n" +
        `${imports.join("\n")}\n` +
        `__alepha.set("alepha.server.static.embedded", { builtAt: ${builtAt}, files: { ${map} } });\n`,
    );
  }

  /**
   * Remove what the binary now carries. `manifest.json` stays (deploy
   * tooling reads it), and so do `migrations/`, which the app reads from
   * disk.
   */
  protected async cleanupPreCompileArtifacts(
    dist: string,
    publicDir: string,
    runtimes: BuildRuntime[],
  ): Promise<void> {
    // `server/` whole, and EVERY slice's entry wrapper, not just the compiled
    // one. A multi-slice build that also compiles leaves the other slices
    // beside the binary otherwise: megabytes of bundle the binary already
    // carries, and an `index.node.js` an operator could plausibly run instead
    // of the binary they were given.
    const entries = runtimes.map((runtime) =>
      this.slices.entryFileName(runtime),
    );
    for (const target of ["server", ...entries, "package.json", publicDir]) {
      const path = this.fs.join(dist, target);
      if (await this.fs.exists(path)) {
        await this.fs.rm(path, { recursive: true });
      }
    }
  }

  protected async copyMigrations(root: string, dist: string): Promise<void> {
    const migrationsDir = this.fs.join(root, "migrations");
    if (await this.fs.exists(migrationsDir)) {
      await this.fs.cp(migrationsDir, this.fs.join(dist, "migrations"));
    }
  }

  protected async logBinary(path: string): Promise<void> {
    if (!(await this.fs.exists(path))) {
      return;
    }
    const { size } = await this.fs.stat(path);
    this.log.info(`Compiled ${path} (${(size / 1024 / 1024).toFixed(1)} MB)`);
  }
}
