import { Alepha } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import type { ImageOptions } from "../atoms/imageOptions.ts";
import { BuildPipeline } from "../services/BuildPipeline.ts";
import {
  DockerImageBuilder,
  type ImageContext,
} from "../services/DockerImageBuilder.ts";

/**
 * Exposes the pipeline's order, which is the whole of the next spec.
 */
class TestBuildPipeline extends BuildPipeline {
  public order(): string[] {
    return this.tasks.map((task) => task.constructor.name);
  }
}

describe("DockerImageBuilder", () => {
  /**
   * ⚠️ Neither the docker step nor the compile step is in the build pipeline
   * any more. Both are commands reading `./dist`: `alepha image` and `alepha
   * compile`.
   *
   * The order that used to matter here, the image being built after every
   * task that writes into `dist/public`, found by the live proof of epic #E49
   * when an image shipped with no `_headers` and no `.br` sidecar, is now
   * guaranteed by construction, because the build is over before either
   * command runs.
   */
  it("runs after a build that holds every task writing into dist/public", ({
    expect,
  }) => {
    const order = Alepha.create().inject(TestBuildPipeline).order();
    for (const writer of [
      "BuildClientTask",
      "BuildPrerenderTask",
      "BuildStaticTask",
      "BuildHeadersTask",
      "BuildCompressTask",
    ]) {
      expect(order, writer).toContain(writer);
    }
  });

  const createTestEnv = () => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });

    const fs = alepha.inject(MemoryFileSystemProvider);
    const shell = alepha.inject(MemoryShellProvider);
    const task = alepha.inject(DockerImageBuilder);

    return { alepha, fs, shell, task };
  };

  /**
   * The generated Dockerfile, for the assertions about instruction ORDER
   * that a per-line regex cannot express.
   */
  const readDockerfile = (fs: MemoryFileSystemProvider): string =>
    // ⚠️ The APP directory, not `dist/`: the build wipes `dist/` on every run,
    // so a file living there could never be committed or edited by hand.
    fs.getFileContent("/project/Dockerfile") ?? "";

  /**
   * Minimal RunnerMethod stand-in. Strings are forwarded to the shell so
   * MemoryShellProvider records them; task objects have their handler invoked.
   */
  const createRun = (shell: MemoryShellProvider): ImageContext["run"] => {
    const run = (async (cmd: any, options?: any) => {
      if (typeof cmd === "string") {
        await shell.run(cmd, { root: options?.root });
        return "";
      }
      if (Array.isArray(cmd)) {
        for (const item of cmd) {
          if (typeof item === "string") {
            await shell.run(item);
          } else {
            await item.handler();
          }
        }
        return "";
      }
      const result = await cmd.handler();
      return String(result ?? "");
    }) as ImageContext["run"];
    run.rm = async () => "";
    run.cp = async () => "";
    run.end = () => {};
    return run;
  };

  /**
   * The context `alepha image` hands the builder: what was built, where, and
   * how the author wants it packaged. No build options: Docker left
   * `alepha build --target=docker`, and its config left `build` with it.
   */
  const createCtx = (
    _fs: MemoryFileSystemProvider,
    shell: MemoryShellProvider,
    image: ImageOptions = {},
    overrides: Partial<ImageContext> = {},
  ): ImageContext => ({
    root: "/project",
    distDir: "dist",
    runtime: "node",
    image,
    run: createRun(shell),
    ...overrides,
  });

  describe("standard mode", () => {
    it("writes a node Dockerfile by default", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await fs.writeFile(
        "/project/dist/package.json",
        JSON.stringify({ dependencies: {} }),
      );

      await task.run(createCtx(fs, shell, {}));

      expect(fs.wasWritten("/project/Dockerfile")).toBe(true);
      expect(
        fs.wasWrittenMatching("/project/Dockerfile", /FROM node:26-alpine/),
      ).toBe(true);
      // Empty deps → no install line (Vite bundled everything).
      expect(
        fs.wasWrittenMatching("/project/Dockerfile", /RUN npm install/),
      ).toBe(false);
      expect(
        fs.wasWrittenMatching(
          "/project/Dockerfile",
          // The primary slice's entry wrapper: an image runs one process from
          // one entry point, and the first declared runtime is what the
          // manifest names, so the two agree by construction.
          /CMD \["node", "index\.node\.js"\]/,
        ),
      ).toBe(true);
    });

    it("includes `RUN npm install` when dist/package.json has runtime deps", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await fs.writeFile(
        "/project/dist/package.json",
        JSON.stringify({ dependencies: { lodash: "^4.0.0" } }),
      );

      await task.run(createCtx(fs, shell, {}));

      expect(
        fs.wasWrittenMatching("/project/Dockerfile", /RUN npm install/),
      ).toBe(true);
    });

    it("emits a local install line when build.docker.install is set", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await fs.writeFile(
        "/project/dist/package.json",
        JSON.stringify({ dependencies: {} }),
      );

      await task.run(createCtx(fs, shell, { install: ["wrangler", "tsx"] }));

      expect(
        fs.wasWrittenMatching(
          "/project/Dockerfile",
          /RUN npm install --no-save --no-fund --no-audit wrangler tsx/,
        ),
      ).toBe(true);
    });

    it("installs image.install with bun on the bun base, which ships no npm", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.bun.js", "// bundle");

      await task.run(
        createCtx(fs, shell, { install: ["sharp"] }, { runtime: "bun" }),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain("FROM oven/bun:alpine");
      expect(dockerfile).toContain("RUN bun add --no-save sharp\n");
      expect(dockerfile).not.toContain("npm install");
    });

    it("writes a bun Dockerfile when runtime=bun", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile(
        "/project/dist/package.json",
        JSON.stringify({ dependencies: { lodash: "^4.0.0" } }),
      );
      await task.run(createCtx(fs, shell, {}, { runtime: "bun" }));

      expect(
        fs.wasWrittenMatching("/project/Dockerfile", /FROM oven\/bun:alpine/),
      ).toBe(true);
      expect(
        fs.wasWrittenMatching("/project/Dockerfile", /RUN bun install/),
      ).toBe(true);
    });

    it("runs as uid 1000 and copies with a matching --chown", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(createCtx(fs, shell, {}));

      expect(
        fs.wasWrittenMatching(
          "/project/Dockerfile",
          /^COPY --chown=1000:1000 \. \.$/m,
        ),
      ).toBe(true);
      expect(fs.wasWrittenMatching("/project/Dockerfile", /^USER 1000$/m)).toBe(
        true,
      );
      // `USER` lands after the install lines, which need root.
      const dockerfile = readDockerfile(fs);
      expect(dockerfile.indexOf("USER 1000")).toBeLessThan(
        dockerfile.indexOf("CMD ["),
      );
    });

    it("honors an explicit user, and drops --chown when it is root", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(createCtx(fs, shell, { user: "root" }));

      expect(fs.wasWrittenMatching("/project/Dockerfile", /^USER root$/m)).toBe(
        true,
      );
      expect(fs.wasWrittenMatching("/project/Dockerfile", /--chown/)).toBe(
        false,
      );
    });

    it("emits ENV lines after SERVER_HOST so an app override wins", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(fs, shell, {
          env: { DATA_DIR: "/data", SERVER_HOST: "127.0.0.1" },
        }),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain('ENV DATA_DIR="/data"');
      expect(dockerfile.indexOf("ENV SERVER_HOST=0.0.0.0")).toBeLessThan(
        dockerfile.indexOf('ENV SERVER_HOST="127.0.0.1"'),
      );
    });

    it("escapes ENV values so a space or quote cannot change the meaning", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(fs, shell, {
          env: {
            WITH_SPACE: "a b",
            WITH_QUOTE: 'a"b',
            WITH_BACKSLASH: "a\\b",
          },
        }),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain('ENV WITH_SPACE="a b"');
      expect(dockerfile).toContain('ENV WITH_QUOTE="a\\"b"');
      expect(dockerfile).toContain('ENV WITH_BACKSLASH="a\\\\b"');
    });

    it("escapes a dollar in an ENV value, which Docker would substitute at build time", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(fs, shell, {
          env: {
            PRICE: "$5",
            HOME_DIR: "${X}/x",
            MIXED: 'a\\$b"c',
          },
        }),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain('ENV PRICE="\\$5"\n');
      expect(dockerfile).toContain('ENV HOME_DIR="\\${X}/x"\n');
      expect(dockerfile).toContain('ENV MIXED="a\\\\\\$b\\"c"\n');
    });

    it("creates and chowns a declared volume before its VOLUME line", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(createCtx(fs, shell, { volumes: ["/data"] }));

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain(
        'RUN mkdir -p "/data" && chown 1000:1000 "/data"',
      );
      expect(dockerfile).toContain('VOLUME ["/data"]');
      // A named volume inherits ownership from the image at the VOLUME
      // line, so anything done after it is discarded.
      expect(dockerfile.indexOf("RUN mkdir -p")).toBeLessThan(
        dockerfile.indexOf("VOLUME ["),
      );
    });

    it("skips the volume chown when running as root", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(fs, shell, { volumes: ["/data"], user: "root" }),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain('VOLUME ["/data"]');
      expect(dockerfile).not.toContain("chown");
    });

    it("emits RUN lines from image.run as root after WORKDIR and before LABEL/COPY/USER", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.bun.js", "// bundle");

      await task.run(
        createCtx(
          fs,
          shell,
          {
            run: [
              "apk add --no-cache git",
              "apk add --no-cache ca-certificates",
            ],
          },
          { runtime: "bun" },
        ),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain(
        "WORKDIR /app\n\nRUN apk add --no-cache git\nRUN apk add --no-cache ca-certificates\n\nLABEL ",
      );
      const workdir = dockerfile.indexOf("WORKDIR /app");
      const firstRun = dockerfile.indexOf("RUN apk add --no-cache git");
      const secondRun = dockerfile.indexOf(
        "RUN apk add --no-cache ca-certificates",
      );
      const label = dockerfile.indexOf("LABEL ");
      const copy = dockerfile.indexOf("COPY --chown=1000:1000 . .");
      const user = dockerfile.indexOf("USER 1000");
      expect(workdir).toBeLessThan(firstRun);
      expect(firstRun).toBeLessThan(secondRun);
      expect(secondRun).toBeLessThan(label);
      expect(label).toBeLessThan(copy);
      expect(copy).toBeLessThan(user);
    });

    it("emits no extra RUN lines when image.run is omitted or empty", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(createCtx(fs, shell, { run: [] }));

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain("WORKDIR /app\n\nLABEL ");
      expect(dockerfile).not.toMatch(/^RUN /m);
    });

    it("copies migrations directory when present", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.mkdir("/project/migrations");
      await fs.writeFile("/project/migrations/001.sql", "CREATE TABLE x;");
      await task.run(createCtx(fs, shell, {}));
      expect(await fs.exists("/project/dist/migrations/001.sql")).toBe(true);
    });
  });

  describe("a static site (#Q3324)", () => {
    it("runs the bundled static server on node, as uid 1000 with the standard healthcheck", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/static-server.mjs", "// server");
      await fs.writeFile("/project/dist/public/index.html", "<html></html>");

      await task.run(createCtx(fs, shell, {}, { runtime: "static" }));

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain("FROM node:26-alpine");
      expect(dockerfile).toContain('CMD ["node", "static-server.mjs"]');
      expect(dockerfile).toContain("COPY --chown=1000:1000 . .");
      expect(dockerfile).toContain("USER 1000");
      expect(dockerfile).toContain("HEALTHCHECK");
      expect(dockerfile).toContain('LABEL "dev.alepha.runtime"="node"');
      expect(dockerfile).toContain("#   runtime: static");
      expect(dockerfile).not.toContain("npm install");
    });

    it("takes image.from, image.user and image.env as a node slice does, and labels a bun base bun", async () => {
      const { fs, shell, task } = createTestEnv();

      await task.run(
        createCtx(
          fs,
          shell,
          {
            from: "oven/bun:1-alpine",
            user: "2000",
            env: { API_URL: "https://api.example.com" },
          },
          { runtime: "static" },
        ),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain("FROM oven/bun:1-alpine");
      expect(dockerfile).toContain('CMD ["bun", "static-server.mjs"]');
      expect(dockerfile).toContain("USER 2000");
      expect(dockerfile).toContain('ENV API_URL="https://api.example.com"');
      expect(dockerfile).toContain('LABEL "dev.alepha.runtime"="bun"');
    });
  });

  describe("attestations and --push", () => {
    const build = async (
      overrides: Partial<ImageContext>,
      setup?: (fs: MemoryFileSystemProvider) => Promise<void>,
    ) => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await setup?.(fs);
      await task.run(
        createCtx(
          fs,
          shell,
          { tag: "ghcr.io/o/app" },
          { build: true, ...overrides },
        ),
      );
      const call = shell.calls.find((it) => it.argv?.[0] === "docker");
      return { argv: call?.argv ?? [], fs };
    };

    it("stays the plain docker build of today when nothing is asked for", async () => {
      const { argv } = await build({});
      expect(argv.slice(0, 2)).toEqual(["docker", "build"]);
      expect(argv.join(" ")).not.toMatch(/--sbom|--provenance|--push|--load/);
    });

    it("runs docker buildx build with both attestations, loaded locally", async () => {
      const { argv } = await build({ sbom: true, provenance: true });
      expect(argv.slice(0, 3)).toEqual(["docker", "buildx", "build"]);
      expect(argv).toContain("--sbom=true");
      expect(argv).toContain("--provenance=mode=max");
      expect(argv).toContain("--load");
      expect(argv).not.toContain("--push");
      expect(argv.at(-1)).toBe("dist");
    });

    it("builds and pushes in one step with push, attestations or not", async () => {
      const { argv } = await build({ push: true });
      expect(argv.slice(0, 3)).toEqual(["docker", "buildx", "build"]);
      expect(argv).toContain("--push");
      expect(argv).not.toContain("--load");
      expect(argv).not.toContain("--sbom=true");
    });

    it("copies the SBOM into the compiled image, which copies the binary only", async () => {
      const { fs } = await build(
        { runtime: "bun", compile: "app", sbom: true, push: true },
        async (memory) => {
          await memory.writeFile("/project/dist/sbom.cdx.json", "{}");
        },
      );
      expect(readDockerfile(fs)).toMatch(
        /^COPY --chown=65532:65532 sbom\.cdx\.json \.$/m,
      );
    });

    it("writes no SBOM line when the build wrote none", async () => {
      const { fs } = await build({ runtime: "bun", compile: "app" });
      expect(readDockerfile(fs)).not.toContain("sbom.cdx.json");
    });

    it("builds for the platforms asked for with docker buildx build --platform", async () => {
      const { argv } = await build({
        platforms: ["linux/amd64", "linux/arm64"],
        push: true,
      });
      expect(argv.slice(0, 3)).toEqual(["docker", "buildx", "build"]);
      const at = argv.indexOf("--platform");
      expect(argv[at + 1]).toBe("linux/amd64,linux/arm64");
    });

    it("keeps the compiled Dockerfile of today with one platform", async () => {
      const { fs } = await build({
        runtime: "bun",
        compile: "app",
        platforms: ["linux/amd64"],
      });
      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toMatch(/^COPY --chown=65532:65532 app \.$/m);
      expect(dockerfile).not.toContain("TARGETARCH");
    });

    it("picks the binary with TARGETARCH in one stage with several", async () => {
      const { fs } = await build({
        runtime: "bun",
        compile: "app",
        platforms: ["linux/amd64", "linux/arm64"],
        push: true,
      });
      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain(
        "ARG TARGETARCH\nCOPY --chown=65532:65532 app-${TARGETARCH} app\n",
      );
      expect(dockerfile.match(/^FROM /gm)).toHaveLength(1);
      expect(dockerfile).toContain('ENTRYPOINT ["/app/app"]');
    });

    describe("preflight", () => {
      const classic = '[["Backing Filesystem","extfs"]]';
      const containerd = '[["driver-type","io.containerd.snapshotter.v1"]]';
      const info = "docker info --format {{json .DriverStatus}}";

      it("refuses image.sbom with no dist/sbom.cdx.json, naming build.sbom", async () => {
        const { task } = createTestEnv();
        await expect(
          task.preflight({
            root: "/project",
            distDir: "dist",
            sbom: true,
            push: true,
          }),
        ).rejects.toThrow(/build\.sbom/);
      });

      it("refuses an attestation the classic image store cannot keep, naming --push", async () => {
        const { fs, shell, task } = createTestEnv();
        await fs.writeFile("/project/dist/sbom.cdx.json", "{}");
        shell.outputs.set(info, classic);
        await expect(
          task.preflight({ root: "/project", distDir: "dist", sbom: true }),
        ).rejects.toThrow(/--push.*containerd image store/s);
      });

      it("lets it through on the containerd image store", async () => {
        const { shell, task } = createTestEnv();
        shell.outputs.set(info, containerd);
        await task.preflight({
          root: "/project",
          distDir: "dist",
          provenance: true,
        });
      });

      it("refuses a multi-platform result the classic store cannot load, naming --push", async () => {
        const { shell, task } = createTestEnv();
        shell.outputs.set(info, classic);
        await expect(
          task.preflight({
            root: "/project",
            distDir: "dist",
            platforms: ["linux/amd64", "linux/arm64"],
          }),
        ).rejects.toThrow(/multi-platform.*--push/s);
        // One platform loads like any image.
        await task.preflight({
          root: "/project",
          distDir: "dist",
          platforms: ["linux/amd64"],
        });
      });

      it("refuses image.run in compile mode during preflight", async () => {
        const { task } = createTestEnv();
        await expect(
          task.preflight({
            root: "/project",
            distDir: "dist",
            compile: true,
            run: ["apk add --no-cache git"],
          }),
        ).rejects.toThrow(/image\.run.*--compile.*distroless.*image\.from/s);
        // A base with a shell passes.
        await task.preflight({
          root: "/project",
          distDir: "dist",
          compile: true,
          run: ["apk add --no-cache git"],
          from: "alpine:3.24",
        });
        // Empty run array or non-compile mode passes.
        await task.preflight({
          root: "/project",
          distDir: "dist",
          compile: true,
          run: [],
        });
        await task.preflight({
          root: "/project",
          distDir: "dist",
          compile: false,
          run: ["apk add --no-cache git"],
        });
      });

      it("asks the daemon nothing when the image is pushed", async () => {
        const { shell, task } = createTestEnv();
        await task.preflight({
          root: "/project",
          distDir: "dist",
          provenance: true,
          push: true,
        });
        expect(shell.wasCalledMatching(/docker info/)).toBe(false);
      });
    });
  });

  describe("HEALTHCHECK", () => {
    const write = async (
      image: ImageOptions = {},
      overrides: Partial<ImageContext> = {},
    ) => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await task.run(createCtx(fs, shell, image, overrides));
      return readDockerfile(fs);
    };

    it("probes /health with node's own fetch, on SERVER_PORT read at run time", async () => {
      const dockerfile = await write();
      const line = dockerfile.match(/^HEALTHCHECK .*\n  CMD (.*)$/m);
      expect(line).not.toBeNull();
      const argv = JSON.parse(line![1]);
      expect(argv[0]).toBe("node");
      expect(argv[1]).toBe("-e");
      expect(argv[2]).toContain("fetch('http://127.0.0.1:'");
      expect(argv[2]).toContain("process.env.SERVER_PORT||3000");
      expect(argv[2]).toContain("/health");
      // No binary the base might lack.
      expect(dockerfile).not.toMatch(/wget|curl/);
    });

    it("probes with bun on the bun variant", async () => {
      const dockerfile = await write({}, { runtime: "bun" });
      expect(dockerfile).toMatch(/^ {2}CMD \["bun", "-e", "fetch\(/m);
    });

    it("sets every timing, with a start period and a one-second start interval", async () => {
      const dockerfile = await write();
      const flags = dockerfile.match(/^HEALTHCHECK (.*) \\$/m)?.[1] ?? "";
      expect(flags).toContain("--interval=30s");
      expect(flags).toContain("--timeout=5s");
      expect(flags).toContain("--retries=3");
      expect(flags).toContain("--start-period=60s");
      expect(flags).toContain("--start-interval=1s");
    });

    it("sits right above CMD, after USER", async () => {
      const dockerfile = await write();
      const user = dockerfile.indexOf("USER 1000");
      const health = dockerfile.indexOf("HEALTHCHECK");
      const cmd = dockerfile.indexOf('CMD ["node", "index.node.js"]');
      expect(user).toBeLessThan(health);
      expect(health).toBeLessThan(cmd);
    });

    it("writes none for a custom image.command, and says why", async () => {
      const dockerfile = await write({ command: "deno" });
      expect(dockerfile).not.toMatch(/^HEALTHCHECK/m);
      expect(dockerfile).toContain(
        "# No HEALTHCHECK: `image.command` is `deno`",
      );
    });

    it("probes with the binary itself in the compiled variant, with the same timings", async () => {
      const standard = await write();
      const dockerfile = await write(
        {},
        { runtime: "bun", compile: "notepad" },
      );
      expect(dockerfile).toMatch(
        /^ {2}CMD \["\/app\/notepad", "--alepha-healthcheck"\]\n\nENTRYPOINT/m,
      );
      expect(dockerfile.match(/^HEALTHCHECK .*$/m)?.[0]).toBe(
        standard.match(/^HEALTHCHECK .*$/m)?.[0],
      );
    });
  });

  describe("compile mode", () => {
    // ⚠️ The binary's NAME, on the flags, not a `compile` build option.
    // `--compile` left `buildOptions` for `alepha compile`; all the Dockerfile
    // writer still needs to know is whether a binary exists and what it is
    // called.
    const compileOptions: ImageOptions = {};
    const compiled = (name = "app"): Partial<ImageContext> => ({
      runtime: "bun",
      compile: name,
    });

    it("names the COPY and the ENTRYPOINT after compile.name", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(createCtx(fs, shell, compileOptions, compiled("notepad")));

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toMatch(/^COPY --chown=65532:65532 notepad \.$/m);
      expect(dockerfile).toContain('ENTRYPOINT ["/app/notepad"]');
    });

    /**
     * The binary already exists when `alepha image` runs: compiling is a
     * separate command over the same `./dist`. This used to be the opposite
     * assertion: the docker task ran mid-build, before the compile step, so
     * it had to NOT build the image and leave that to the compile task.
     */
    it("builds the image, since the binary is already there", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(
          fs,
          shell,
          { ...compileOptions, tag: "ghcr.io/o/app" },
          { build: true, compile: "app", runtime: "bun" },
        ),
      );

      expect(shell.wasCalledMatching(/^docker build .*ghcr\.io\/o\/app/)).toBe(
        true,
      );
    });

    it("writes a distroless Dockerfile without bun install", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await fs.writeFile(
        "/project/dist/package.json",
        JSON.stringify({ dependencies: {} }),
      );

      await task.run(createCtx(fs, shell, compileOptions, compiled()));

      expect(
        fs.wasWrittenMatching(
          "/project/Dockerfile",
          // ⚠️ `cc-debian12`, not `static-debian12`. Measured: a Bun
          // `--compile` binary is dynamically linked under every triple and
          // needs an interpreter, `libstdc++` and `libgcc`. On a base with no
          // libc it produced `exec /app/app: no such file or directory`: an
          // error naming a file that is right there.
          new RegExp(`FROM ${DockerImageBuilder.DEFAULT_COMPILE_BASE}`),
        ),
      ).toBe(true);
      expect(fs.wasWrittenMatching("/project/Dockerfile", /bun install/)).toBe(
        false,
      );
      expect(
        fs.wasWrittenMatching(
          "/project/Dockerfile",
          /^COPY --chown=65532:65532 app \.$/m,
        ),
      ).toBe(true);
      expect(
        fs.wasWrittenMatching(
          "/project/Dockerfile",
          /ENTRYPOINT \["\/app\/app"\]/,
        ),
      ).toBe(true);
    });

    it("takes a custom base image from docker.from", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(
          fs,
          shell,
          { ...compileOptions, from: "alpine:3.20" },
          compiled(),
        ),
      );

      expect(
        fs.wasWrittenMatching("/project/Dockerfile", /FROM alpine:3\.20/),
      ).toBe(true);
    });

    it("runs image.run as root before anything is copied, on a base with a shell", async () => {
      const { fs, shell, task } = createTestEnv();
      await task.run(
        createCtx(
          fs,
          shell,
          { from: "oven/bun:1.5.0-alpine", run: ["apk add --no-cache git"] },
          compiled(),
        ),
      );
      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain(
        "FROM oven/bun:1.5.0-alpine\nRUN apk add --no-cache git\nCOPY ",
      );
      expect(dockerfile.indexOf("RUN ")).toBeLessThan(
        dockerfile.indexOf("USER 65532"),
      );
      // That base carries the libraries already.
      expect(dockerfile).not.toContain("libstdc++");
    });

    it("installs libstdc++ and libgcc on plain Alpine, which has neither", async () => {
      for (const from of [
        "alpine",
        "alpine:3.24",
        "docker.io/library/alpine@sha256:0",
      ]) {
        const { fs, shell, task } = createTestEnv();
        await task.run(createCtx(fs, shell, { from }, compiled()));
        expect(readDockerfile(fs)).toContain(
          `FROM ${from}\nRUN apk add --no-cache libstdc++ libgcc\n`,
        );
      }
    });

    describe("ahead of time (--aot)", () => {
      const aot = (name = "app"): Partial<ImageContext> => ({
        ...compiled(name),
        aot: true,
      });
      const write = async (
        image: ImageOptions,
        overrides: Partial<ImageContext> = {},
      ) => {
        const { fs, shell, task } = createTestEnv();
        await fs.writeFile(
          "/project/dist/.alepha-compile/index.compile.js",
          "",
        );
        await task.run(createCtx(fs, shell, image, { ...aot(), ...overrides }));
        return { fs, shell, dockerfile: readDockerfile(fs) };
      };

      it("compiles in a build stage and copies the binary only", async () => {
        const { dockerfile } = await write({});
        expect(dockerfile).toContain(
          "FROM oven/bun:1.5.0 AS compile\nWORKDIR /src\nCOPY .alepha-compile .\n",
        );
        const run = JSON.parse(dockerfile.match(/^RUN (.*)$/m)![1]);
        expect(run.slice(0, 5)).toEqual([
          "bun",
          "build",
          "--compile",
          "--aot",
          "--keep-names",
        ]);
        expect(run).toContain("--outfile=/out/app");
        // The stage already runs on the platform of the image.
        expect(run.join(" ")).not.toContain("--target");
        const final = dockerfile.slice(dockerfile.lastIndexOf("FROM "));
        expect(final).toContain(DockerImageBuilder.DEFAULT_COMPILE_BASE);
        expect(final).toContain(
          "COPY --chown=65532:65532 --from=compile /out/app .\n",
        );
        expect(final).not.toContain(".alepha-compile");
      });

      it("compiles on musl for a musl base", async () => {
        const { dockerfile } = await write({ from: "alpine:3.24" });
        expect(dockerfile).toContain("FROM oven/bun:1.5.0-alpine AS compile\n");
      });

      it("needs no TARGETARCH for several platforms: each compiles its own", async () => {
        const { dockerfile } = await write(
          {},
          { platforms: ["linux/amd64", "linux/arm64"] },
        );
        expect(dockerfile).not.toContain("TARGETARCH");
      });

      it("removes the prepared copy once the image is built, and keeps it with --dockerfile", async () => {
        const stage = "/project/dist/.alepha-compile/index.compile.js";
        const built = await write({ tag: "app" }, { build: true });
        expect(await built.fs.exists(stage)).toBe(false);
        const file = await write({});
        expect(await file.fs.exists(stage)).toBe(true);
      });
    });

    it("omits the migrations COPY line when no migrations directory exists", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(createCtx(fs, shell, compileOptions, compiled()));

      expect(
        fs.wasWrittenMatching("/project/Dockerfile", /^COPY .*migrations/m),
      ).toBe(false);
      expect(readDockerfile(fs)).toContain('ENTRYPOINT ["/app/app"]');
    });

    it("runs as 65532:65532 by default, and owns /app and the binary", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(createCtx(fs, shell, compileOptions, compiled()));

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toMatch(/^USER 65532:65532$/m);
      // `/app` comes from the empty directory, BEFORE `WORKDIR`, which would
      // otherwise create it owned by root.
      const app = dockerfile.indexOf(
        "COPY --chown=65532:65532 .alepha-empty /app",
      );
      expect(app).toBeGreaterThan(-1);
      expect(app).toBeLessThan(dockerfile.indexOf("WORKDIR /app"));
      expect(dockerfile).toMatch(/^COPY --chown=65532:65532 app \.$/m);
      // Still no shell needed anywhere.
      expect(dockerfile).not.toMatch(/^RUN /m);
    });

    it("creates the empty directory in dist/, generated file or not", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await fs.writeFile("/project/Dockerfile", "FROM scratch\n");

      await task.run(createCtx(fs, shell, compileOptions, compiled()));

      expect(await fs.exists("/project/dist/.alepha-empty")).toBe(true);
    });

    it("opts back into root with image.user, and copies with no --chown", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(
          fs,
          shell,
          { ...compileOptions, user: "root", volumes: ["/data"] },
          compiled(),
        ),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).not.toMatch(/^USER /m);
      expect(dockerfile).not.toContain("--chown");
      expect(dockerfile).not.toContain(".alepha-empty");
      expect(dockerfile).toContain("# Runs as root:");
    });

    it("prepares each declared volume with a chowned copy, before VOLUME and with no RUN", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(
          fs,
          shell,
          {
            ...compileOptions,
            env: { DATA_DIR: "/data" },
            volumes: ["/data"],
          },
          compiled(),
        ),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toContain('ENV DATA_DIR="/data"');
      const prep = dockerfile.indexOf(
        'COPY --chown=65532:65532 [".alepha-empty","/data"]',
      );
      expect(prep).toBeGreaterThan(-1);
      expect(prep).toBeLessThan(dockerfile.indexOf('VOLUME ["/data"]'));
      // No shell in distroless, and nothing to emulate on a foreign platform.
      expect(dockerfile).not.toMatch(/^RUN /m);
    });

    it("emits USER in compile mode when one is set explicitly", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(fs, shell, { ...compileOptions, user: "4242" }, compiled()),
      );

      const dockerfile = readDockerfile(fs);
      expect(dockerfile).toMatch(/^USER 4242$/m);
      expect(dockerfile).toContain('ENTRYPOINT ["/app/app"]');
    });

    it("includes the migrations COPY line when migrations exist", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await fs.mkdir("/project/migrations");
      await fs.writeFile("/project/migrations/001.sql", "CREATE TABLE x;");

      await task.run(createCtx(fs, shell, compileOptions, compiled()));

      expect(
        fs.wasWrittenMatching(
          "/project/Dockerfile",
          /COPY --chown=65532:65532 migrations \.\/migrations/,
        ),
      ).toBe(true);
    });
  });

  describe("a Dockerfile that is already there", () => {
    const createLoggedEnv = () => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "warn" } })
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
        .with({ provide: ShellProvider, use: MemoryShellProvider })
        .with({
          provide: LogDestinationProvider,
          use: MemoryDestinationProvider,
        });
      return {
        fs: alepha.inject(MemoryFileSystemProvider),
        shell: alepha.inject(MemoryShellProvider),
        task: alepha.inject(DockerImageBuilder),
        warnings: () =>
          alepha
            .inject(MemoryDestinationProvider)
            .logs.filter((log) => log.level === "WARN")
            .map((log) => log.message),
      };
    };

    it("is reused untouched and without a word when the build has not moved", async () => {
      const { fs, shell, task, warnings } = createLoggedEnv();
      await fs.writeFile("/project/dist/index.bun.js", "// bundle");
      const ctx = createCtx(fs, shell, {}, { runtime: "bun", compile: "app" });

      await task.run(ctx);
      const first = readDockerfile(fs);
      await task.run(ctx);

      expect(readDockerfile(fs)).toBe(first);
      expect(warnings()).toEqual([]);
    });

    it("warns when a standard Dockerfile meets a compiled build", async () => {
      const { fs, shell, task, warnings } = createLoggedEnv();
      await fs.writeFile("/project/dist/index.bun.js", "// bundle");

      await task.run(createCtx(fs, shell, {}, { runtime: "bun" }));
      const standard = readDockerfile(fs);
      expect(standard).toContain('CMD ["bun", "index.bun.js"]');

      await task.run(
        createCtx(fs, shell, {}, { runtime: "bun", compile: "app" }),
      );

      expect(readDockerfile(fs)).toBe(standard);
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain("entry is now /app/app");
    });

    it("tells an ahead-of-time Dockerfile from a plain compiled one, both ways", async () => {
      const plain = { runtime: "bun", compile: "app" } as const;
      for (const [first, second, says] of [
        [{ ...plain, aot: true }, plain, "without `--aot`"],
        [plain, { ...plain, aot: true }, "ahead of time (--aot)"],
      ] as const) {
        const { fs, shell, task, warnings } = createLoggedEnv();
        await task.run(createCtx(fs, shell, {}, first));
        await task.run(createCtx(fs, shell, {}, first));
        expect(warnings()).toEqual([]);
        await task.run(createCtx(fs, shell, {}, second));
        expect(warnings()).toHaveLength(1);
        expect(warnings()[0]).toContain(says);
      }
    });
  });

  describe("--tag flag", () => {
    // A bare --tag value is the version of the configured image.
    const dockerOptions: ImageOptions = {
      tag: "registry.example.com/app",
    } as ImageOptions;

    const buildWith = async (image: boolean | string) => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(createCtx(fs, shell, dockerOptions, { build: image }));

      return shell.calls.map((it) => it.command).join("\n");
    };

    it("treats a bare value as the version", async () => {
      expect(await buildWith("1.3.4")).toContain(
        "registry.example.com/app:1.3.4",
      );
    });

    it("still accepts the explicit :version form", async () => {
      expect(await buildWith(":2.0.0")).toContain(
        "registry.example.com/app:2.0.0",
      );
    });

    it("still accepts a full name:tag value", async () => {
      expect(await buildWith("other/img:9.9.9")).toContain("other/img:9.9.9");
    });

    it("does not read a registry port as the version", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(
          fs,
          shell,
          { tag: "registry.example.com/app", oci: true },
          { build: "localhost:5000/app" },
        ),
      );

      const argv = shell.calls.find((it) => it.argv?.[0] === "docker")?.argv;
      expect(argv).toContain("org.opencontainers.image.version=latest");
      expect(argv?.slice(-3)).toEqual(["-t", "localhost:5000/app", "dist"]);
    });

    it("reads the version behind a registry port", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(
          fs,
          shell,
          { tag: "registry.example.com/app", oci: true },
          { build: "localhost:5000/app:1.2" },
        ),
      );

      const argv = shell.calls.find((it) => it.argv?.[0] === "docker")?.argv;
      expect(argv).toContain("org.opencontainers.image.version=1.2");
    });

    it("defaults to latest with no value", async () => {
      expect(await buildWith(true)).toContain(
        "registry.example.com/app:latest",
      );
    });
  });

  it("preserves spaces inside configured docker arguments", async ({
    expect,
  }) => {
    const { fs, shell, task } = createTestEnv();
    await fs.writeFile("/project/dist/index.node.js", "// bundle");
    await task.run(
      createCtx(
        fs,
        shell,
        { tag: "my/app", args: ["--build-arg", "TITLE=My app"] },
        { build: true },
      ),
    );
    expect(
      shell.calls.find((call) => call.argv?.[0] === "docker")?.argv,
    ).toContain("TITLE=My app");
  });

  describe("OCI labels", () => {
    const buildWithImage = async (image: ImageOptions) => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      shell.outputs.set("git rev-parse --short HEAD", "abc1234\n");

      await task.run(createCtx(fs, shell, image, { build: "1.2.3" }));

      return {
        cmd: shell.calls.map((it) => it.command).join("\n"),
        dockerfile: readDockerfile(fs),
      };
    };

    it("passes the build-describing labels on the docker build", async () => {
      const { cmd } = await buildWithImage({
        tag: "ghcr.io/myorg/app",
        oci: true,
      });

      expect(cmd).toContain(
        "--label org.opencontainers.image.revision=abc1234",
      );
      expect(cmd).toContain("--label org.opencontainers.image.created=");
      expect(cmd).toContain("--label org.opencontainers.image.version=1.2.3");
    });

    /**
     * The command used to be one string, split on spaces by the shell
     * provider, with labels quoted in a POSIX idiom that parser does not
     * understand. As an argv, each value is one argument whatever it holds.
     */
    it("hands docker a project path with a space and a label with an apostrophe intact", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/my project/dist/index.node.js", "// bundle");
      shell.outputs.set("git rev-parse --short HEAD", "abc1234\n");

      await task.run(
        createCtx(
          fs,
          shell,
          { tag: "ghcr.io/myorg/app", oci: true },
          {
            root: "/my project",
            distDir: "/my project/dist",
            build: "1.2.3-o'k",
          },
        ),
      );

      const docker = shell.calls.find((it) => it.argv?.[0] === "docker");
      expect(docker?.argv).toContain("/my project/Dockerfile");
      expect(docker?.argv).toContain("/my project/dist");
      expect(docker?.argv).toContain(
        "org.opencontainers.image.version=1.2.3-o'k",
      );
      expect(docker?.argv?.at(-1)).toBe("/my project/dist");
    });

    it("writes source, title, description and licenses into the Dockerfile", async () => {
      const { cmd, dockerfile } = await buildWithImage({
        tag: "ghcr.io/myorg/app",
        oci: true,
        labels: {
          source: "https://github.com/myorg/app",
          title: "App",
          description: "Self-hosted app",
          licenses: "Apache-2.0",
        },
      });

      // In the FILE, not on the command: a build the CLI did not run - the
      // release workflow drives `docker buildx build` on this file - must
      // still carry them, and `source` is what links the published package
      // to its repository on GHCR.
      expect(dockerfile).toContain(
        'LABEL "org.opencontainers.image.source"="https://github.com/myorg/app"',
      );
      expect(dockerfile).toContain(
        'LABEL "org.opencontainers.image.title"="App"',
      );
      expect(dockerfile).toContain(
        'LABEL "org.opencontainers.image.description"="Self-hosted app"',
      );
      expect(dockerfile).toContain(
        'LABEL "org.opencontainers.image.licenses"="Apache-2.0"',
      );
      // Not duplicated onto the command line.
      expect(cmd).not.toContain("org.opencontainers.image.source");
    });

    it("omits a label entirely rather than emitting an empty one", async () => {
      const { dockerfile } = await buildWithImage({
        tag: "ghcr.io/myorg/app",
        oci: true,
        labels: { title: "App" },
      });

      expect(dockerfile).toContain(
        'LABEL "org.opencontainers.image.title"="App"',
      );
      expect(dockerfile).not.toContain("org.opencontainers.image.source");
      expect(dockerfile).not.toContain("org.opencontainers.image.description");
      expect(dockerfile).not.toContain("org.opencontainers.image.licenses");
    });

    it("escapes a label value carrying a quote", async () => {
      const { dockerfile } = await buildWithImage({
        tag: "ghcr.io/myorg/app",
        oci: true,
        labels: { description: 'It\'s a "self-hosted" app' },
      });

      expect(dockerfile).toContain(
        'LABEL "org.opencontainers.image.description"="It\'s a \\"self-hosted\\" app"',
      );
    });

    it("escapes a dollar in a label value", async () => {
      const { dockerfile } = await buildWithImage({
        tag: "ghcr.io/myorg/app",
        oci: true,
        labels: { description: "costs $5, or ${X}" },
      });

      expect(dockerfile).toContain(
        'LABEL "org.opencontainers.image.description"="costs \\$5, or \\${X}"\n',
      );
    });

    it("emits no OCI labels at all when oci is off", async () => {
      const { cmd, dockerfile } = await buildWithImage({
        tag: "ghcr.io/myorg/app",
        labels: { source: "https://github.com/myorg/app" },
      });

      expect(cmd).not.toContain("--label");
      expect(dockerfile).not.toContain("org.opencontainers.image.");
      // The runtime label is not part of the `oci` opt-in.
      expect(dockerfile).toContain('LABEL "dev.alepha.runtime"="node"');
    });

    it("writes the labels into the compile variant too", async () => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");

      await task.run(
        createCtx(
          fs,
          shell,
          {
            tag: "ghcr.io/myorg/app",
            oci: true,
            labels: { source: "https://github.com/myorg/app" },
          },
          { compile: "app", runtime: "bun" },
        ),
      );

      expect(readDockerfile(fs)).toContain(
        'LABEL "org.opencontainers.image.source"="https://github.com/myorg/app"',
      );
    });
  });

  /**
   * `dev.alepha.runtime` is what lets a registry reader answer "what runs
   * inside this image" without taking the pusher's word for it. It is
   * Alepha's own contract rather than an OCI annotation, so it is emitted
   * whether or not the app opted into `oci`.
   *
   * Only `node` and `bun` are reachable: `alepha image` refuses a `static`
   * artifact (nothing to start) and a `workerd` one (only Cloudflare runs it)
   * by name, before the builder is reached.
   */
  describe("the dev.alepha.runtime label", () => {
    const writeDockerfileFor = async (
      options: ImageOptions,
      overrides: Partial<ImageContext> = {},
    ) => {
      const { fs, shell, task } = createTestEnv();
      await fs.writeFile("/project/dist/index.node.js", "// bundle");
      await task.run(createCtx(fs, shell, options, overrides));
      return readDockerfile(fs);
    };

    it("declares node in the standard variant, with no oci config at all", async () => {
      const dockerfile = await writeDockerfileFor({});

      expect(dockerfile).toContain('LABEL "dev.alepha.runtime"="node"');
    });

    it("declares bun in the standard variant", async () => {
      const dockerfile = await writeDockerfileFor({}, { runtime: "bun" });

      expect(dockerfile).toContain('LABEL "dev.alepha.runtime"="bun"');
    });

    it("declares bun in the compile variant, which is bun by construction", async () => {
      const dockerfile = await writeDockerfileFor(
        {},
        { runtime: "bun", compile: "app" },
      );

      expect(dockerfile).toContain(
        `FROM ${DockerImageBuilder.DEFAULT_COMPILE_BASE}`,
      );
      expect(dockerfile).toContain('LABEL "dev.alepha.runtime"="bun"');
    });

    it("declares node in the compile variant's sibling, the node standard build", async () => {
      // The compile branch is bun by construction (`bun build --compile` is
      // what exists), so the node assertion for that code path is the standard
      // one above. This pins that the two branches do not disagree about the
      // label's shape.
      const compile = await writeDockerfileFor(
        {},
        { runtime: "bun", compile: "app" },
      );
      const standard = await writeDockerfileFor({});

      expect(compile).toMatch(/^LABEL "dev\.alepha\.runtime"="bun"$/m);
      expect(standard).toMatch(/^LABEL "dev\.alepha\.runtime"="node"$/m);
    });

    it("sits beside the OCI labels rather than replacing them", async () => {
      const dockerfile = await writeDockerfileFor({
        tag: "ghcr.io/myorg/app",
        oci: true,
        labels: { title: "App" },
      });

      expect(dockerfile).toContain('LABEL "dev.alepha.runtime"="node"');
      expect(dockerfile).toContain(
        'LABEL "org.opencontainers.image.title"="App"',
      );
    });
  });
});
