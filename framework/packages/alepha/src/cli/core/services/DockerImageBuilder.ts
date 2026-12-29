import { $inject, AlephaError } from "alepha";
import type { RunnerMethod } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider, ShellProvider } from "alepha/system";

import type { BuildRuntime } from "../atoms/buildOptions.ts";
import type { ImageOptions } from "../atoms/imageOptions.ts";
import { AlephaCliUtils } from "./AlephaCliUtils.ts";
import { BuildSlices } from "./BuildSlices.ts";
import { SbomBuilder } from "./SbomBuilder.ts";
import { StaticImageBundler } from "./StaticImageBundler.ts";
import { WorkspaceCompiler } from "./WorkspaceCompiler.ts";

/**
 * Everything `alepha image` hands the builder: what was built, where, and how
 * the author wants it packaged.
 */
export interface ImageContext {
  /**
   * The app directory, where `alepha.config.ts` lives, and where a generated
   * Dockerfile lands so the author can commit and edit it.
   */
  root: string;

  /**
   * `dist` unless the build renamed it. The docker build context.
   */
  distDir: string;

  /**
   * The PRIMARY slice, whose entry wrapper the image runs. Same rule as the
   * manifest and every deployer: the first declared runtime. `static` for a
   * static site, whose image runs the bundled static server.
   */
  runtime: BuildRuntime | "static";

  /**
   * The author's `image:` configuration.
   */
  image: ImageOptions;

  /**
   * The name of a compiled binary inside `dist/`, when one was compiled.
   * Switches the Dockerfile to the minimal-base variant.
   */
  compile?: string;

  /**
   * Compile inside the image build, ahead of time: the Dockerfile gets a
   * build stage that compiles `dist/{@link DockerImageBuilder.COMPILE_STAGE}`.
   */
  aot?: boolean;

  /**
   * `--tag`'s value, or true for `latest`. Absent writes the Dockerfile and
   * builds nothing.
   */
  build?: boolean | string;

  /**
   * The platforms to build for (`image.platforms` or `--platform`), already
   * validated. More than one makes the compiled Dockerfile pick its binary
   * with `TARGETARCH`.
   */
  platforms?: string[];

  /**
   * Attach an SBOM attestation (`image.sbom` or `--sbom`).
   */
  sbom?: boolean;

  /**
   * Attach a `mode=max` provenance attestation (`image.provenance` or
   * `--provenance`).
   */
  provenance?: boolean;

  /**
   * Push the image as it is built (`--push`), rather than load it into the
   * local daemon.
   */
  push?: boolean;

  run: RunnerMethod;
}

/**
 * What the compile Dockerfile needs: the binary's name and the base image.
 */
interface ResolvedCompile {
  name: string;
  base: string;
  /**
   * One binary per architecture, `<name>-<arch>`, picked by `TARGETARCH`.
   */
  multiArch: boolean;
  /**
   * Compiled by a build stage, ahead of time, rather than copied from `dist/`.
   */
  aot: boolean;
}

/**
 * Generate Docker deployment configuration and optionally build the image.
 *
 * Two modes:
 *
 * 1. Standard (default) - copies the bundled JS + `package.json` and runs
 *    `bun install` (or `npm install`) inside the container.
 * 2. Compile - packages the single binary `alepha image --compile` compiled
 *    just before (`WorkspaceCompiler`) inside a minimal distroless image. No
 *    `node_modules` are ever installed.
 *
 * Creates:
 * - Dockerfile (compile or standard variant)
 * - Copies migrations directory if it exists
 * - Builds the Docker image, in both modes, unless `--dockerfile` asked
 *   for the file alone
 */
export class DockerImageBuilder {
  protected readonly slices = $inject(BuildSlices);
  protected readonly compiler = $inject(WorkspaceCompiler);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly shell = $inject(ShellProvider);
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly log = $logger();

  /**
   * The base for a compiled image: no shell, no package manager, and exactly
   * the three libraries a Bun binary actually needs.
   *
   * ## ⚠️ It was `distroless/static-debian12`, and that never worked
   *
   * Measured, because the failure is invisible from the build side. A Bun
   * `--compile` binary is **not static at all**, not with the musl triple
   * either:
   *
   * ```
   * $ file dist/app
   * ELF 64-bit LSB executable, ARM aarch64, dynamically linked,
   * interpreter /lib/ld-musl-aarch64.so.1
   * $ ldd dist/app          # on alpine
   * Error loading shared library libstdc++.so.6: No such file or directory
   * Error loading shared library libgcc_s.so.1: No such file or directory
   * ```
   *
   * `distroless/static` carries no libc, so the binary could never start
   * there. What that looks like is `exec /app/app: no such file or directory`,
   * an error naming a file that plainly exists, from a container that just
   * stops. Nothing about it points at a base image.
   *
   * `cc-debian12` is the same distroless family plus glibc, `libstdc++` and
   * `libgcc`, which is exactly the set above. Verified by running a real
   * compiled binary on it: it boots and reaches the app's own configuration
   * checks.
   *
   * ⚠️ **Public, and read by `alepha image` to pick the Bun triple.** Two
   * copies of this string would eventually disagree, and the symptom would be
   * the unreadable error above.
   */
  public static readonly DEFAULT_COMPILE_BASE = "gcr.io/distroless/cc-debian12";

  /**
   * The compiled image's default user: distroless's `nonroot`, as a number.
   *
   * Numeric and not the base's `:nonroot` tag: `image.from` is a supported
   * override, {@link DEFAULT_COMPILE_BASE} is read as one string by the triple
   * chooser, and a numeric id works on any base. The same rule the standard
   * variant follows with `1000`.
   */
  public static readonly DEFAULT_COMPILE_USER = "65532:65532";

  /**
   * An empty directory `alepha image` creates in `dist/` for the compiled
   * variant, copied with `--chown` onto `/app` and onto every declared
   * volume.
   *
   * ⚠️ **This is how a shell-less image gets a writable directory.** A named
   * volume inherits the ownership of the image directory at its path, and
   * the standard variant prepares it with `RUN mkdir && chown`. Distroless
   * cannot run that line. `COPY --chown` of an empty directory creates the
   * destination owned by the user, with no `RUN` at all, which also keeps
   * the file free of anything that would need emulation on a foreign
   * platform. A hand-run `docker build` on the generated file needs the
   * directory too: run `alepha image --dockerfile` once, which creates it.
   */
  public static readonly EMPTY_DIR = ".alepha-empty";

  /**
   * What the build stage of an ahead-of-time image compiles, inside `dist/`.
   * `alepha image` prepares it, and removes it once the image is built.
   */
  public static readonly COMPILE_STAGE = ".alepha-compile";

  /**
   * Whether a base carries no shell, so no `RUN` line can work on it.
   *
   * ⚠️ Known by name: distroless, its `:debug` tags included, whose busybox
   * is not at `/bin/sh`. Any other base is trusted to have a shell, and
   * Docker says so when it has none.
   */
  protected hasNoShell(base: string): boolean {
    return base.toLowerCase().includes("distroless");
  }

  /**
   * Whether a base is the official Alpine image, which carries musl and
   * neither `libstdc++` nor `libgcc`, that a Bun binary needs.
   */
  protected isPlainAlpine(base: string): boolean {
    return /^(docker\.io\/)?(library\/)?alpine([:@]|$)/.test(base);
  }

  /**
   * Refuse `image.run` on a compiled image whose base has no shell: ignoring
   * explicit OS commands silently would produce an image missing the tools
   * the app expects at runtime.
   */
  public assertRunAllowed(
    compile?: boolean,
    run?: string[],
    from?: string,
  ): void {
    const base = from ?? DockerImageBuilder.DEFAULT_COMPILE_BASE;
    if (compile && run && run.length > 0 && this.hasNoShell(base)) {
      throw new AlephaError(
        `\`image.run\` cannot be used with \`--compile\` on \`${base}\`: a distroless ` +
          "base carries no shell to execute `RUN` instructions. Set `image.from` " +
          'to a base with a shell (e.g. "alpine:3.24"), or remove `image.run` from ' +
          "alepha.config.ts.",
      );
    }
    for (const cmd of run ?? []) {
      const trimmed = cmd.trim();
      if (!trimmed || /[\r\n]/.test(trimmed)) {
        throw new AlephaError(
          "`image.run` entries must be non-empty single-line shell commands.",
        );
      }
    }
  }

  /**
   * Refuse, before anything is compiled or built, what the build would
   * refuse or silently drop after minutes of work.
   *
   * - `image.run` in `compile` mode on distroless, which has no shell.
   * - `sbom` with no `dist/sbom.cdx.json`: an SBOM attestation scanned from
   *   the image lists the base and none of the bundled packages.
   * - An attestation without `--push`, on a daemon whose image store cannot
   *   keep one. Only the containerd image store holds an image index with
   *   attestation manifests; the classic store refuses the build or drops
   *   them, and the error says nothing about why.
   *
   * ⚠️ Called by `alepha image` before it compiles: a check that ran after a
   * compile of several minutes would be a bad error.
   */
  public async preflight(ctx: {
    root: string;
    distDir: string;
    compile?: boolean;
    run?: string[];
    from?: string;
    sbom?: boolean;
    provenance?: boolean;
    push?: boolean;
    platforms?: string[];
  }): Promise<void> {
    this.assertRunAllowed(ctx.compile, ctx.run, ctx.from);
    if (
      ctx.sbom &&
      !(await this.fs.exists(
        this.fs.join(ctx.root, ctx.distDir, SbomBuilder.FILE),
      ))
    ) {
      throw new AlephaError(
        `\`image.sbom\` needs ${ctx.distDir}/${SbomBuilder.FILE}, and this build wrote none. ` +
          "Set `build.sbom: true` in alepha.config.ts and build again: an SBOM " +
          "attestation scanned from the image alone lists the base image and none " +
          "of the packages the app bundled.",
      );
    }
    const multiPlatform = (ctx.platforms?.length ?? 0) > 1;
    if (!(ctx.sbom || ctx.provenance || multiPlatform) || ctx.push) {
      return;
    }
    if (await this.daemonKeepsAttestations()) {
      return;
    }
    if (multiPlatform) {
      throw new AlephaError(
        `A multi-platform image (${ctx.platforms?.join(", ")}) is an image index, and this ` +
          "Docker daemon's image store cannot hold one, so it cannot be loaded locally. " +
          "Either push it as it is built (`alepha image --push`), or turn on the " +
          "containerd image store.",
      );
    }
    throw new AlephaError(
      "An SBOM or provenance attestation lives in the image index, and this " +
        "Docker daemon's image store cannot hold one. Either push the image as it " +
        "is built (`alepha image --push`), or turn on the containerd image store " +
        "(Docker Desktop: Settings, General, 'Use containerd for pulling and " +
        'storing images\'; Docker Engine: `"features": { "containerd-snapshotter": true }` ' +
        "in daemon.json).",
    );
  }

  /**
   * Whether the local daemon stores images with containerd, the one image
   * store that keeps an index and its attestation manifests.
   */
  protected async daemonKeepsAttestations(): Promise<boolean> {
    const info = await this.shell.capture([
      "docker",
      "info",
      "--format",
      "{{json .DriverStatus}}",
    ]);
    return (
      info.exitCode === 0 && info.stdout.includes("containerd.snapshotter")
    );
  }

  /**
   * Write the Dockerfile when the app owns none, then build the image.
   */
  public async run(ctx: ImageContext): Promise<void> {
    const distDir = ctx.distDir;
    const compile = this.resolveCompile(ctx);
    this.assertRunAllowed(!!compile, ctx.image.run, ctx.image.from);

    const dockerFrom =
      ctx.image.from ??
      (ctx.runtime === "bun" ? "oven/bun:alpine" : "node:26-alpine");
    const dockerCommand =
      ctx.image.command ??
      (ctx.runtime === "bun" ||
      (ctx.runtime === "static" && dockerFrom.includes("bun"))
        ? "bun"
        : "node");

    const dockerfile = this.fs.join(ctx.root, "Dockerfile");
    const owned = await this.fs.exists(dockerfile);

    if (compile) {
      // Created whether or not the Dockerfile is generated: a committed one
      // references it just the same.
      await this.fs.mkdir(
        this.fs.join(ctx.root, distDir, DockerImageBuilder.EMPTY_DIR),
        {
          recursive: true,
        },
      );
    }

    await ctx.run({
      name: owned ? "check the Dockerfile" : "generate the Dockerfile",
      handler: async () => {
        const migrationsCopied = await this.copyMigrations(ctx.root, distDir);
        if (owned) {
          /*
            ⚠️ **Reused untouched, and a mismatch WARNS rather than fails.**
            The file is the author's once it exists: that is the whole point
            of generating it into the app directory rather than into `dist/`,
            which the build wipes. Failing on a difference would make an
            intentional edit feel like a bug.

            The warning exists only so the drift is not silent: a committed
            Dockerfile stops tracking the build the moment its runtime or its
            entry moves, and nothing else would ever say so.
          */
          await this.warnOnDrift(dockerfile, ctx);
          return;
        }
        await this.writeDockerfile(ctx.root, distDir, {
          compile,
          standard: {
            image: dockerFrom,
            command: dockerCommand,
            entry: this.entryOf(ctx),
          },
          hasMigrations: migrationsCopied,
          hasSbom: await this.fs.exists(
            this.fs.join(ctx.root, distDir, SbomBuilder.FILE),
          ),
          hasDeps: await this.hasRuntimeDeps(ctx.root, distDir),
          run: ctx.image.run ?? [],
          install: ctx.image.install ?? [],
          env: ctx.image.env ?? {},
          volumes: ctx.image.volumes ?? [],
          user: this.resolveUser(ctx, compile),
          labels: {
            ...this.runtimeLabel(ctx),
            ...this.staticOciLabels(ctx),
          },
          facts: this.dockerfileHeaderFacts(ctx),
        });
      },
    });

    if (ctx.build) {
      await this.buildDockerImage(ctx, distDir);
      if (compile?.aot) {
        // A copy of the bundle, only of use to the build that just ran.
        // `--dockerfile` keeps it: a hand-run `docker build` needs it.
        await this.fs.rm(
          this.fs.join(ctx.root, distDir, DockerImageBuilder.COMPILE_STAGE),
          { recursive: true, force: true },
        );
      }
    }
  }

  /**
   * Warn when a committed Dockerfile disagrees with what this build declares.
   *
   * ⚠️ **Never throws.** Only the facts the generated header records are
   * compared, so an author who rewrote the file entirely gets one warning and
   * not a wall of them.
   */
  protected async warnOnDrift(
    dockerfile: string,
    ctx: ImageContext,
  ): Promise<void> {
    let body: string;
    try {
      body = await this.fs.readTextFile(dockerfile);
    } catch {
      return;
    }
    const declared = this.dockerfileHeaderFacts(ctx);
    const stale = Object.entries(declared).filter(
      ([, value]) => value && !body.includes(value),
    );
    if (ctx.compile && !ctx.aot && body.includes('"--aot"')) {
      stale.push(["binary", "compiled before the image, without `--aot`"]);
    }
    if (stale.length === 0) {
      return;
    }
    this.log.warn(
      `${dockerfile} was generated from an earlier build and no longer matches it: ` +
        `${stale.map(([key, value]) => `${key} is now ${value}`).join(", ")}. ` +
        "The file is yours: update it, or delete it to regenerate.",
    );
  }

  /**
   * The manifest facts the generated header records, so a later build can say
   * which of them moved.
   */
  protected dockerfileHeaderFacts(ctx: ImageContext): Record<string, string> {
    return {
      runtime: ctx.runtime,
      // The compiled entry is the path `ENTRYPOINT` runs, not the bare binary
      // name: `app`, the default, is in every `WORKDIR /app`, so a standard
      // Dockerfile would pass for a compiled one.
      entry: ctx.compile ? `/app/${ctx.compile}` : this.entryOf(ctx),
      // Only for an ahead-of-time image: a compiled Dockerfile committed
      // before `--aot` existed has no such line, and still matches.
      ...(ctx.aot && { binary: "compiled below, ahead of time (--aot)" }),
    };
  }

  /**
   * The file the image's `CMD` runs: the primary slice's entry, or for a
   * static site the static server `alepha image` bundled beside `public/`.
   */
  protected entryOf(ctx: ImageContext): string {
    return ctx.runtime === "static"
      ? StaticImageBundler.ENTRY
      : this.slices.entryFileName(ctx.runtime);
  }

  /**
   * The binary's name from `alepha image --compile`, and the base image:
   * distroless unless `image.from` names another. Returns null when compile
   * mode is disabled.
   *
   * The name was validated by the command; this only reads the result.
   */
  protected resolveCompile(ctx: ImageContext): ResolvedCompile | null {
    const name = ctx.compile;
    if (!name) {
      return null;
    }
    return {
      name,
      base: ctx.image.from ?? DockerImageBuilder.DEFAULT_COMPILE_BASE,
      // A build stage compiles once per platform, on that platform.
      multiArch: !ctx.aot && (ctx.platforms?.length ?? 0) > 1,
      aot: ctx.aot ?? false,
    };
  }

  /**
   * The user the container process runs as.
   *
   * The standard variant defaults to uid 1000, present in both official
   * bases (`node:x:1000:1000`, `bun:x:1000:1000`), so a public image does
   * not serve HTTP as root. Emitted numerically rather than by name because
   * `image.from` is a supported override and `USER node` fails the
   * build outright on a base without that user.
   *
   * Compile mode defaults to `65532:65532` (see
   * {@link DEFAULT_COMPILE_USER}); its volumes and `/app` are made writable
   * by copying an empty directory with `--chown` ({@link EMPTY_DIR}), since
   * distroless has no shell to `chown` with. `"root"` opts back.
   */
  protected resolveUser(
    ctx: ImageContext,
    compile: ResolvedCompile | null,
  ): string | null {
    const configured = ctx.image.user;
    if (configured) {
      return configured;
    }
    return compile ? DockerImageBuilder.DEFAULT_COMPILE_USER : "1000";
  }

  /**
   * Whether a resolved user is root, in which case the ownership dance
   * (`COPY --chown`, chowning volume directories) is pointless.
   */
  protected isRootUser(user: string | null): boolean {
    return user === null || user === "root" || user === "0";
  }

  /**
   * `--chown` / `chown` argument for a user. A value already carrying a
   * group (`1000:1000`, `node:node`) is taken verbatim; otherwise the user
   * doubles as the group, which is how both official bases are set up.
   */
  protected chownSpec(user: string): string {
    return user.includes(":") ? user : `${user}:${user}`;
  }

  /**
   * Escape a value for a Dockerfile `ENV key="value"` or `LABEL` line.
   *
   * An unescaped space, quote or backslash produces a Dockerfile that
   * builds fine and sets the wrong thing, which is worse than a build
   * failure. JSON string syntax is a subset of what the Dockerfile parser
   * accepts for a double-quoted word.
   *
   * ⚠️ A double-quoted word still gets `$VAR` and `${VAR}` substituted at
   * build time, so a `$` is escaped too: the container receives the value as
   * it was configured.
   */
  protected escapeEnvValue(value: string): string {
    return JSON.stringify(value).replaceAll("$", "\\$");
  }

  /**
   * `ENV` lines for the configured environment, one per key, in insertion
   * order. Emitted after the built-in `SERVER_HOST` so an app that sets it
   * wins.
   */
  protected renderEnv(env: Record<string, string>): string {
    return Object.entries(env)
      .map(([key, value]) => `ENV ${key}=${this.escapeEnvValue(value)}\n`)
      .join("");
  }

  /**
   * A single `VOLUME` instruction in exec form, which needs no escaping
   * rules of its own for paths carrying spaces.
   */
  protected renderVolumes(volumes: string[]): string {
    if (!volumes.length) {
      return "";
    }
    return `VOLUME ${JSON.stringify(volumes)}\n`;
  }

  /**
   * Create and chown every declared volume directory *before* its `VOLUME`
   * line: a named volume inherits ownership from the image directory at
   * that path, and anything done after the declaration is discarded.
   */
  protected renderVolumePrep(volumes: string[], user: string | null): string {
    if (!volumes.length || this.isRootUser(user)) {
      return "";
    }
    const paths = volumes.map((it) => JSON.stringify(it)).join(" ");
    return `RUN mkdir -p ${paths} && chown ${this.chownSpec(user as string)} ${paths}\n`;
  }

  /**
   * The `HEALTHCHECK` of the standard variant: `/health`, probed with the
   * runtime's own `fetch`.
   *
   * - **`/health`**, which every Alepha app serves and which answers 503
   *   until the app is ready. Docker's `healthy` is read as readiness by
   *   whatever consumes it (compose's `service_healthy`, Bay), so readiness
   *   is the right signal.
   * - **The runtime itself** (`node -e` or `bun -e`), never `wget` or `curl`:
   *   `image.from` is a supported override and a base may carry neither,
   *   which is the reason `USER` is a number too. Exec form, so no shell is
   *   needed either.
   * - **`SERVER_PORT` read at run time**, so `docker run -e SERVER_PORT=8080`
   *   keeps the probe on the right port.
   * - **A start period with a one-second start interval.** Docker's default
   *   first probe runs 30 seconds after start, and Bay waits for `healthy`
   *   before it routes to an image deploy that declares no health path: every
   *   such deploy would wait 30 seconds where it waits about one. Probes
   *   during the start period never count as failures. `--start-interval`
   *   needs Docker Engine 25 or later.
   *
   * Any other `image.command` gets none, and a comment saying why: there is
   * no runtime known to carry a `fetch` to probe with.
   *
   * The compiled variant has its own: {@link renderCompiledHealthcheck}.
   */
  protected renderHealthcheck(command: string): string {
    if (command !== "node" && command !== "bun") {
      return (
        `# No HEALTHCHECK: \`image.command\` is \`${command}\`, and the probe is written\n` +
        "# for node or bun (`<runtime> -e` with its own fetch). Add one by hand.\n"
      );
    }
    const probe =
      "fetch('http://127.0.0.1:'+(process.env.SERVER_PORT||3000)+'/health')" +
      ".then(r=>process.exit(r.ok?0:1),()=>process.exit(1))";
    return this.healthcheckLine([command, "-e", probe]);
  }

  /**
   * The `HEALTHCHECK` of the compiled variant: the binary probes `/health`
   * itself, given its one reserved argument, without starting the app. Exec
   * form, since distroless has no shell.
   */
  protected renderCompiledHealthcheck(name: string): string {
    return this.healthcheckLine([
      `/app/${name}`,
      WorkspaceCompiler.HEALTHCHECK_ARGUMENT,
    ]);
  }

  /**
   * One `HEALTHCHECK` instruction, with the timings both variants share.
   */
  protected healthcheckLine(argv: string[]): string {
    return (
      "HEALTHCHECK --interval=30s --timeout=5s --retries=3 " +
      "--start-period=60s --start-interval=1s \\\n" +
      // Spaced like the CMD line below it, which a reader compares it with.
      `  CMD ${this.execForm(argv)}\n\n`
    );
  }

  /**
   * An exec form array, spaced as Dockerfiles are written.
   */
  protected execForm(argv: string[]): string {
    return `[${argv.map((it) => JSON.stringify(it)).join(", ")}]`;
  }

  /**
   * The build stage of an ahead-of-time image. Bun cannot cross-compile ahead
   * of time, so the binary is compiled where it will run: on the platform
   * Docker builds for, with the libc of the final base.
   *
   * ⚠️ Pinned to one Bun version, since `--aot` is experimental. The Debian
   * image's glibc is newer than `cc-debian12`'s and the binary starts there:
   * Bun links against an old one.
   */
  protected renderCompileStage(name: string, base: string): string {
    const bun = `oven/bun:${WorkspaceCompiler.AOT_BUN_VERSION}`;
    const command = this.compiler.compileCommand({
      outfile: `/out/${name}`,
      minify: true,
      aot: true,
    });
    return `FROM ${this.usesMusl(base) ? `${bun}-alpine` : bun} AS compile
WORKDIR /src
COPY ${DockerImageBuilder.COMPILE_STAGE} .
RUN ${this.execForm(command)}

`;
  }

  /**
   * Bases that provide musl rather than glibc.
   */
  protected readonly muslBases = ["alpine", "musl"];

  /**
   * Whether this base image wants a musl-targeted binary.
   *
   * Substring rather than exact match, because a base carries a tag and often
   * a registry: `alpine:3.20`, `oven/bun:alpine`. Anything unrecognised is
   * treated as glibc, which is what `debian`, `ubuntu` and every distroless
   * image but the alpine-flavoured ones are.
   */
  public usesMusl(base: string): boolean {
    const lower = base.toLowerCase();
    return this.muslBases.some((known) => lower.includes(known));
  }

  protected async copyMigrations(
    root: string,
    distDir: string,
  ): Promise<boolean> {
    const migrationsDir = this.fs.join(root, "migrations");
    if (await this.fs.exists(migrationsDir)) {
      await this.fs.cp(
        migrationsDir,
        this.fs.join(root, distDir, "migrations"),
      );
      return true;
    }
    return false;
  }

  /**
   * Whether the produced `dist/package.json` declares any runtime
   * dependencies. Alepha apps normally bundle everything into the
   * server entry via Vite, leaving `dependencies: {}`, in which case
   * the generated Dockerfile's `RUN npm install` is wasted work
   * (and emits deprecation noise). Skip the line when empty.
   */
  protected async hasRuntimeDeps(
    root: string,
    distDir: string,
  ): Promise<boolean> {
    try {
      const pkg = await this.fs.readJsonFile<{
        dependencies?: Record<string, string>;
      }>(this.fs.join(root, distDir, "package.json"));
      return Object.keys(pkg.dependencies ?? {}).length > 0;
    } catch {
      // No package.json in dist/ → nothing to install.
      return false;
    }
  }

  protected async writeDockerfile(
    root: string,
    distDir: string,
    opts: {
      compile: ResolvedCompile | null;
      standard: { image: string; command: string; entry: string };
      hasMigrations: boolean;
      /**
       * `dist/sbom.cdx.json` exists. The standard variant copies it with
       * `COPY . .`; the compiled one copies the binary only, so it needs a
       * line of its own.
       */
      hasSbom: boolean;
      hasDeps: boolean;
      run: string[];
      install: string[];
      env: Record<string, string>;
      volumes: string[];
      user: string | null;
      labels: Record<string, string>;
      /**
       * The manifest facts this file was generated from, recorded in its
       * header so a later build can say which of them have moved.
       */
      facts: Record<string, string>;
    },
  ): Promise<void> {
    /*
      ⚠️ **Not "DO NOT MODIFY".** This file lands in the app directory to be
      committed and edited: generating it once and then getting out of the way
      is the whole point. The header says where it came from, and names the
      facts `alepha image` compares against on a later run so the drift it
      warns about is legible rather than mysterious.
    */
    const header =
      "# Generated by `alepha image`, from this build's manifest:\n" +
      Object.entries(opts.facts)
        .map(([key, value]) => `#   ${key}: ${value}\n`)
        .join("") +
      "# It is yours now. Edit it freely; `alepha image` reuses it untouched\n" +
      "# and only warns when the facts above stop matching a later build.\n";

    const envLines = this.renderEnv(opts.env);
    const volumeLines = this.renderVolumes(opts.volumes);
    const labelLines = this.renderLabels(opts.labels);

    let dockerfile: string;

    if (opts.compile) {
      const root = this.isRootUser(opts.user);
      const chownFlag = root
        ? ""
        : ` --chown=${this.chownSpec(opts.user as string)}`;
      // ⚠️ `/app` is created by the copy, before `WORKDIR`, so it is owned by
      // the user: the default data directory sits inside it. `WORKDIR` alone
      // would create it owned by root.
      const appLine = root
        ? ""
        : `COPY${chownFlag} ${DockerImageBuilder.EMPTY_DIR} /app\n`;
      const compileMigrations = opts.hasMigrations
        ? `COPY${chownFlag} migrations ./migrations\n`
        : "";
      // One binary per architecture: buildx sets `TARGETARCH` for each
      // platform it builds, so one stage picks the right one. One platform,
      // or none, keeps the file of today.
      const binaryLine = opts.compile.aot
        ? `COPY${chownFlag} --from=compile /out/${opts.compile.name} .\n`
        : opts.compile.multiArch
          ? `ARG TARGETARCH\nCOPY${chownFlag} ${opts.compile.name}-\${TARGETARCH} ${opts.compile.name}\n`
          : `COPY${chownFlag} ${opts.compile.name} .\n`;
      const stage = opts.compile.aot
        ? this.renderCompileStage(opts.compile.name, opts.compile.base)
        : "";
      // As root, before `USER`. Distroless never gets here with any.
      const runLines = [
        ...(this.isPlainAlpine(opts.compile.base)
          ? ["apk add --no-cache libstdc++ libgcc"]
          : []),
        ...opts.run,
      ]
        .map((cmd) => `RUN ${cmd.trim()}\n`)
        .join("");
      // At a fixed path, `/app/sbom.cdx.json`, as the standard variant has it.
      const sbomLine = opts.hasSbom
        ? `COPY${chownFlag} ${SbomBuilder.FILE} .\n`
        : "";
      // One copy per volume, before the `VOLUME` line: a named volume takes
      // the ownership of the image directory at its path.
      const volumePrep = root
        ? ""
        : opts.volumes
            .map(
              (path) =>
                // Exec form: a path with a space needs no escaping rules.
                `COPY${chownFlag} ${JSON.stringify([DockerImageBuilder.EMPTY_DIR, path])}\n`,
            )
            .join("");
      const userLine =
        opts.user && opts.user !== "root"
          ? `USER ${opts.user}\n\n`
          : "# Runs as root: `image.user` says so.\n";
      // `install` is ignored in compile mode: distroless has no npm.
      dockerfile = `${header}${stage}FROM ${opts.compile.base}
${runLines}${appLine}WORKDIR /app
${labelLines ? `\n${labelLines}` : ""}
${binaryLine}${sbomLine}${compileMigrations}
ENV SERVER_HOST=0.0.0.0
${envLines}${volumeLines ? `\n${volumePrep}${volumeLines}` : ""}
${userLine}${this.renderCompiledHealthcheck(opts.compile.name)}ENTRYPOINT ["/app/${opts.compile.name}"]
`;
    } else {
      const { image, command, entry } = opts.standard;
      const runLines = opts.run.map((cmd) => `RUN ${cmd.trim()}\n`).join("");
      // The default `DATA_DIR` sits inside `/app`, so a non-root process
      // needs to own what was copied there.
      const chownFlag = this.isRootUser(opts.user)
        ? ""
        : ` --chown=${this.chownSpec(opts.user as string)}`;
      // Skip `RUN <pm> install` when `dist/package.json` declares no
      // runtime deps: Alepha apps normally bundle everything via Vite,
      // making the install a no-op that just emits deprecation noise.
      const baseInstallLine = opts.hasDeps
        ? `RUN ${command === "bun" ? "bun" : "npm"} install\n`
        : "";
      // Install requested packages locally (no --global). They land in
      // `/app/node_modules/`, alongside the app's own deps. Use
      // `--no-save` so we don't mutate the bundled package.json. Node
      // module resolution walks up into `/app/node_modules/` when the
      // workspace lives under `/app/workspace/<deploy-id>/`.
      const extraInstallLine = opts.install.length
        ? `RUN ${command === "bun" ? "bun add --no-save" : "npm install --no-save --no-fund --no-audit"} ${opts.install.join(" ")}\n`
        : "";
      // Both install lines and the volume prep need root, so `USER` lands
      // last, just above the command.
      const volumePrepLine = this.renderVolumePrep(opts.volumes, opts.user);
      const userLine = opts.user ? `USER ${opts.user}\n\n` : "";
      dockerfile = `${header}FROM ${image}
WORKDIR /app
${runLines ? `\n${runLines}` : ""}${labelLines ? `\n${labelLines}` : ""}
COPY${chownFlag} . .

${baseInstallLine}${extraInstallLine}${volumePrepLine}
ENV SERVER_HOST=0.0.0.0
${envLines}${volumeLines ? `\n${volumeLines}` : ""}
${userLine}${this.renderHealthcheck(command)}CMD ["${command}", "${entry}"]
`;
    }

    /*
      ⚠️ **In the APP directory, beside `alepha.config.ts`**, not in `dist/`,
      which `alepha build` wipes on every run. A file that cannot survive a
      build cannot be committed or edited, and this one is meant to be both.

      A monorepo has several apps, so the repository root would be wrong for
      the same reason.
    */
    await this.fs.writeFile(this.fs.join(root, "Dockerfile"), dockerfile);
  }

  /**
   * `dev.alepha.runtime`, the runtime the image actually runs, written into
   * the Dockerfile as a `LABEL` line.
   *
   * An image's runtime appears nowhere in its OCI index, so a registry
   * cannot answer it and a pusher's word for it is not evidence. The image
   * carries its own claim instead, and a reader (Lore's artifact registry)
   * gets it out of the config blob with one small GET.
   *
   * ⚠️ Emitted UNCONDITIONALLY, and deliberately not through
   * {@link staticOciLabels}: that one returns nothing unless
   * `image.oci` is set, so routing this through it would mean
   * an app that never opted into OCI annotations ships an image whose push
   * is refused for a missing label, for a reason nothing in its config
   * explains. This label is Alepha's contract with its own registry, not an
   * annotation the user opts into.
   *
   * `node`, `bun` and `static` reach this. A `workerd` primary is refused by
   * `alepha image` before the builder runs.
   */
  protected runtimeLabel(ctx: ImageContext): Record<string, string> {
    // Same resolution BuildManifestTask uses, so the label and the
    // manifest cannot disagree about one build. A static site's image runs
    // the static server on node or bun: the label names that process.
    if (ctx.runtime === "static") {
      const command =
        ctx.image.command ?? (ctx.image.from?.includes("bun") ? "bun" : "node");
      return { "dev.alepha.runtime": command === "bun" ? "bun" : "node" };
    }
    return { "dev.alepha.runtime": ctx.runtime };
  }

  /**
   * The `org.opencontainers.image.*` annotations that do not depend on the
   * build invocation, written into the Dockerfile as `LABEL` lines.
   *
   * They belong in the file rather than on the `docker build` command,
   * because they describe the image the Dockerfile defines and must survive
   * a build the CLI did not run, such as a hand-written `docker buildx build`
   * on this file. `source` is what links the published package to its
   * repository on a registry like GHCR.
   *
   * A field left unset emits no label, never an empty one.
   */
  protected staticOciLabels(ctx: ImageContext): Record<string, string> {
    const imageConfig = ctx.image;
    if (!imageConfig?.oci) {
      return {};
    }

    const labels: Record<string, string | undefined> = {
      "org.opencontainers.image.source": imageConfig.labels?.source,
      "org.opencontainers.image.title": imageConfig.labels?.title,
      "org.opencontainers.image.description": imageConfig.labels?.description,
      "org.opencontainers.image.licenses": imageConfig.labels?.licenses,
    };

    return Object.fromEntries(
      Object.entries(labels).filter(
        ([, value]) => value !== undefined && value !== "",
      ),
    ) as Record<string, string>;
  }

  /**
   * `--label` arguments for the annotations that describe THIS build rather
   * than the source: the git revision, the build timestamp, and the version
   * taken from the resolved image tag. The config-driven ones are in the
   * Dockerfile: see {@link staticOciLabels}.
   */
  protected async buildOciLabelArgs(version: string): Promise<string[]> {
    const labels: Record<string, string | undefined> = {
      revision: await this.utils.getGitRevision(),
      created: this.dateTime.nowISOString(),
      version,
    };

    return Object.entries(labels)
      .filter(([, value]) => value !== undefined && value !== "")
      .flatMap(([name, value]) => [
        "--label",
        `org.opencontainers.image.${name}=${value}`,
      ]);
  }

  /**
   * `LABEL` lines in exec form, which needs no escaping rules of its own for
   * a description carrying a quote or a space.
   *
   * Names arrive FULLY QUALIFIED. This used to prepend
   * `org.opencontainers.image.` to every key it was handed, which made it
   * impossible to render a label from any other namespace, and
   * `dev.alepha.runtime` is one.
   */
  protected renderLabels(labels: Record<string, string>): string {
    return Object.entries(labels)
      .map(
        ([name, value]) =>
          `LABEL ${JSON.stringify(name)}=${this.escapeEnvValue(value)}\n`,
      )
      .join("");
  }

  /**
   * `docker build` the image.
   */
  public async buildDockerImage(
    ctx: ImageContext,
    distDir: string,
  ): Promise<void> {
    const imageConfig = ctx.image;
    const flagValue = typeof ctx.build === "string" ? ctx.build : null;

    let imageTag: string;
    let version: string;

    if (!flagValue) {
      if (!imageConfig?.tag) {
        throw new AlephaError("Flag '--tag' requires 'image.tag' in config");
      }
      version = "latest";
      imageTag = `${imageConfig.tag}:${version}`;
    } else if (flagValue.startsWith(":")) {
      if (!imageConfig?.tag) {
        throw new AlephaError(
          "Flag '--tag=:version' requires 'image.tag' in config",
        );
      }
      version = flagValue.slice(1);
      imageTag = `${imageConfig.tag}:${version}`;
    } else if (flagValue.includes(":")) {
      // A full `name:tag` is taken verbatim.
      imageTag = flagValue;
      // The last colon, and only past the last slash: `registry:5000/app:1.2`
      // carries one in the host, and `registry:5000/app` carries no tag.
      const colon = flagValue.lastIndexOf(":");
      version =
        colon > flagValue.lastIndexOf("/")
          ? flagValue.slice(colon + 1)
          : "latest";
    } else {
      // A bare value is a VERSION, as `--tag` documents. Taken as the image
      // *name*, `--tag=1.3.4` would silently build `1.3.4:latest`.
      if (!imageConfig?.tag) {
        throw new AlephaError(
          "Flag '--tag=<version>' requires 'image.tag' in config. Pass a full 'name:tag' to name the image explicitly.",
        );
      }
      version = flagValue;
      imageTag = `${imageConfig.tag}:${version}`;
    }

    const args: string[] = [];

    // Each configured argument is kept as one argv entry, including spaces.
    if (imageConfig?.args) {
      args.push(...imageConfig.args);
    }

    if (imageConfig?.oci) {
      args.push(...(await this.buildOciLabelArgs(version)));
    }

    /*
      ⚠️ **The Dockerfile is in the app directory, the CONTEXT is `dist/`.**
      Both halves matter. The file has to live where it can be committed and
      edited, and the context has to be `dist/` so the Dockerfile's `COPY . .`
      keeps meaning the built output: a context of the app directory would
      drag `src/` and `node_modules/` into every build.
    */
    const dockerfile = this.fs.join(ctx.root, "Dockerfile");

    /*
      ⚠️ **`docker buildx build` only when asked for.** An attestation and a
      push-as-you-build are buildx flags; without them the command stays the
      `docker build` it always was, so an app that opts into nothing sees no
      change. Attestations are command-line only: no Dockerfile line carries
      them, so a hand-run build of the same file has none.
    */
    const attest = !!(ctx.sbom || ctx.provenance);
    const platforms = ctx.platforms ?? [];
    const buildx = attest || !!ctx.push || platforms.length > 0;
    const buildxArgs = buildx
      ? [
          ...(platforms.length ? ["--platform", platforms.join(",")] : []),
          ...(ctx.sbom ? ["--sbom=true"] : []),
          ...(ctx.provenance ? ["--provenance=mode=max"] : []),
          // `--load` names the default explicitly: on a builder that is not
          // the daemon's own, the result would otherwise stay in its cache.
          ctx.push ? "--push" : "--load",
        ]
      : [];
    const argv = [
      "docker",
      ...(buildx ? ["buildx", "build"] : ["build"]),
      ...args,
      ...buildxArgs,
      "-f",
      dockerfile,
      "-t",
      imageTag,
      distDir,
    ];

    // An argv, through a function task: the runner reads an array as a list
    // of COMMANDS, and a string is split on spaces by the shell provider, so
    // a project path with a space, or a label with an apostrophe, broke the
    // command line.
    await ctx.run({
      name: `${buildx ? "docker buildx build" : "docker build"} ${imageTag}${ctx.push ? " (push)" : ""}`,
      handler: async () => {
        await this.shell.run(argv, { root: ctx.root });
      },
    });
  }
}
