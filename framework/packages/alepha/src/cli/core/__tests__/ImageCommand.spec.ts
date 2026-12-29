import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { buildOptions } from "../atoms/buildOptions.ts";
import { imageOptions } from "../atoms/imageOptions.ts";
import { ImageCommand } from "../commands/image.ts";
import { DockerImageBuilder } from "../services/DockerImageBuilder.ts";

/**
 * ⚠️ **The libc decision, which is where a compiled image goes wrong.**
 *
 * A Bun `--compile` binary is NOT fully static: the target triple picks the
 * libc. Put a glibc binary on `scratch` or on `distroless/static` (which
 * carries no libc at all) and the result is not a build failure: it is an
 * image whose binary exits immediately, with an error saying nothing about
 * why.
 *
 * So `alepha image` derives the triple from the BASE rather than inheriting
 * whatever `alepha compile` would default to, which is the host's libc and is
 * right for almost none of these.
 */
describe("alepha image, choosing a Bun triple for a base", () => {
  class TestImageCommand extends ImageCommand {
    public testUsesMusl = (base: string) => this.builder.usesMusl(base);
    public testPrimaryRuntime = (manifest: unknown) =>
      this.primaryRuntime(manifest as any);
    public testAssertBase = (base: string) =>
      this.assertBaseCanRunABinary(base);
    public testPlatforms = (flag: string | undefined, compile: boolean) =>
      this.resolvePlatforms(flag, compile);
    public testBunTarget = (platform: string, musl: boolean) =>
      this.bunTargetFor(platform, musl);
  }

  it("reads and packages build.output.dist", async ({ expect }) => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    alepha.set(buildOptions, { output: { dist: "release" } });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile(
      "/app/release/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "fixture",
        runtimes: [{ runtime: "node", entry: "index.node.js" }],
        resources: {
          hasDatabase: false,
          hasBucket: false,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
        crons: [],
        secrets: [],
        variables: [],
      }),
    );
    await fs.writeFile("/app/release/index.node.js", "// app");
    await alepha.inject(CliProvider).run(alepha.inject(ImageCommand).image, {
      root: "/app",
      argv: "--tag=my/app:v1",
    });
    expect(fs.wasWritten("/app/Dockerfile")).toBe(true);
    const docker = alepha
      .inject(MemoryShellProvider)
      .calls.find((call) => call.argv?.[0] === "docker");
    expect(docker?.argv?.at(-1)).toBe("release");
    expect(docker?.options.root).toBe("/app");
  });

  it("refuses --sbom without the build's SBOM before compiling anything", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile(
      "/app/dist/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "fixture",
        runtimes: [{ runtime: "bun", entry: "index.bun.js" }],
        resources: {
          hasDatabase: false,
          hasBucket: false,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
        crons: [],
        secrets: [],
        variables: [],
      }),
    );
    await fs.writeFile("/app/dist/index.bun.js", "// app");
    await expect(
      alepha.inject(CliProvider).run(alepha.inject(ImageCommand).image, {
        root: "/app",
        argv: "--compile --sbom --push --tag=my/app:v1",
      }),
    ).rejects.toThrow(/build\.sbom/);
    // Nothing compiled, nothing built.
    expect(alepha.inject(MemoryShellProvider).calls).toEqual([]);
    expect(await fs.exists("/app/dist/index.bun.js")).toBe(true);
  });

  it("refuses --compile with image.run even when --dockerfile is passed, before compiling anything", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    alepha.set(imageOptions, { run: ["apk add --no-cache git"] });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile(
      "/app/dist/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "fixture",
        runtimes: [{ runtime: "bun", entry: "index.bun.js" }],
        resources: {
          hasDatabase: false,
          hasBucket: false,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
        crons: [],
        secrets: [],
        variables: [],
      }),
    );
    await fs.writeFile("/app/dist/index.bun.js", "// app");

    await expect(
      alepha.inject(CliProvider).run(alepha.inject(ImageCommand).image, {
        root: "/app",
        argv: "--compile --dockerfile",
      }),
    ).rejects.toThrow(/image\.run.*--compile/s);

    expect(alepha.inject(MemoryShellProvider).calls).toEqual([]);
    expect(fs.wasWritten("/app/Dockerfile")).toBe(false);
  });

  it("refuses --aot without --compile", async ({ expect }) => {
    const { alepha } = await aotApp();
    await expect(
      alepha.inject(CliProvider).run(alepha.inject(ImageCommand).image, {
        root: "/app",
        argv: "--aot --tag=my/app:v1",
      }),
    ).rejects.toThrow(/--aot.*--compile/);
  });

  it("compiles ahead of time in Docker, never on this machine", async ({
    expect,
  }) => {
    const { alepha, fs } = await aotApp();
    await alepha.inject(CliProvider).run(alepha.inject(ImageCommand).image, {
      root: "/app",
      argv: "--compile --aot --platform=linux/amd64,linux/arm64 --push --tag=my/app:v1",
    });
    const { calls } = alepha.inject(MemoryShellProvider);
    expect(calls.map((it) => it.argv?.[0])).toEqual(["docker"]);
    expect(calls[0].argv).toContain("linux/amd64,linux/arm64");
    expect(fs.getFileContent("/app/Dockerfile")).toContain('"--aot"');
    // Docker compiled: dist/ can be built from again.
    expect(await fs.exists("/app/dist/index.bun.js")).toBe(true);
  });

  const aotApp = async () => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile(
      "/app/dist/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "fixture",
        runtimes: [{ runtime: "bun", entry: "index.bun.js" }],
        resources: {
          hasDatabase: false,
          hasBucket: false,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
        crons: [],
        secrets: [],
        variables: [],
      }),
    );
    await fs.writeFile("/app/dist/index.bun.js", "// app");
    return { alepha, fs };
  };

  const command = () => Alepha.create().inject(TestImageCommand);

  describe("platforms", () => {
    it("takes the architecture from the platform, the libc from the base", ({
      expect,
    }) => {
      const cmd = command();
      expect(cmd.testBunTarget("linux/amd64", false)).toBe("bun-linux-x64");
      expect(cmd.testBunTarget("linux/arm64", false)).toBe("bun-linux-arm64");
      expect(cmd.testBunTarget("linux/amd64", true)).toBe("bun-linux-x64-musl");
    });

    it("reads --platform as a comma list, and image.platforms without it", ({
      expect,
    }) => {
      const alepha = Alepha.create();
      alepha.set(imageOptions, { platforms: ["linux/arm64"] });
      const cmd = alepha.inject(TestImageCommand);
      expect(cmd.testPlatforms("linux/amd64, linux/arm64", true)).toEqual([
        "linux/amd64",
        "linux/arm64",
      ]);
      expect(cmd.testPlatforms(undefined, true)).toEqual(["linux/arm64"]);
    });

    it("refuses --platform inside image.args, naming image.platforms", ({
      expect,
    }) => {
      const alepha = Alepha.create();
      alepha.set(imageOptions, { args: ["--platform", "linux/amd64"] });
      const cmd = alepha.inject(TestImageCommand);
      expect(() => cmd.testPlatforms(undefined, false)).toThrow(
        /image\.platforms/,
      );
    });

    it("refuses a platform Bun cannot compile for", ({ expect }) => {
      expect(() => command().testPlatforms("linux/386", true)).toThrow(
        /linux\/amd64 or linux\/arm64/,
      );
      // An uncompiled image takes any os/arch.
      expect(command().testPlatforms("linux/386", false)).toEqual([
        "linux/386",
      ]);
    });
  });

  it("wants a glibc binary for the default compiled base", ({ expect }) => {
    // `cc-debian12` carries glibc, `libstdc++` and `libgcc`, which is exactly
    // the set a Bun binary turns out to need. Named once on the builder, which
    // also writes it into the Dockerfile: two copies would eventually
    // disagree.
    expect(
      command().testUsesMusl(DockerImageBuilder.DEFAULT_COMPILE_BASE),
    ).toBe(false);
  });

  it("wants a musl binary for an alpine base", ({ expect }) => {
    const cmd = command();
    expect(cmd.testUsesMusl("alpine:3.20")).toBe(true);
    expect(cmd.testUsesMusl("oven/bun:alpine")).toBe(true);
  });

  /**
   * An unrecognised base is treated as glibc, which is what `debian`,
   * `ubuntu` and every distroless image but the alpine-flavoured ones are.
   */
  it("assumes glibc for a base it does not recognise", ({ expect }) => {
    const cmd = command();
    expect(cmd.testUsesMusl("gcr.io/distroless/base-debian12")).toBe(false);
    expect(cmd.testUsesMusl("debian:bookworm-slim")).toBe(false);
    expect(cmd.testUsesMusl("ubuntu:24.04")).toBe(false);
    expect(cmd.testUsesMusl("node:26-slim")).toBe(false);
  });

  // The registry and the tag travel with a base image, so the match cannot be
  // an exact one.
  it("matches through a registry prefix and a tag", ({ expect }) => {
    expect(command().testUsesMusl("Alpine:3.20")).toBe(true);
  });

  /**
   * ⚠️ The bug this quest's proof step actually found. `distroless/static`
   * WAS the default base, and a Bun binary could never have run on it: the
   * binary is dynamically linked under every triple, needing an interpreter,
   * `libstdc++` and `libgcc`. What that produced was
   * `exec /app/app: no such file or directory`: an error naming a file that
   * is right there, from a container that simply stops.
   *
   * No triple fixes a base with no libc, so it is refused rather than
   * silently built.
   */
  describe("a base with no libc", () => {
    it("is refused by name, and names the working alternative", ({
      expect,
    }) => {
      const cmd = command();
      for (const base of ["scratch", "gcr.io/distroless/static-debian12"]) {
        expect(() => cmd.testAssertBase(base)).toThrow(/carries no libc/);
        expect(() => cmd.testAssertBase(base)).toThrow(
          /distroless\/cc-debian12/,
        );
      }
    });

    it("lets a base that has one through", ({ expect }) => {
      const cmd = command();
      expect(() =>
        cmd.testAssertBase(DockerImageBuilder.DEFAULT_COMPILE_BASE),
      ).not.toThrow();
      expect(() => cmd.testAssertBase("alpine:3.20")).not.toThrow();
    });
  });

  describe("which slice the image runs", () => {
    it("takes the first declared runtime", ({ expect }) => {
      expect(
        command().testPrimaryRuntime({
          runtimes: [
            { runtime: "node", entry: "index.node.js" },
            { runtime: "workerd", entry: "index.workerd.js" },
          ],
        }),
      ).toBe("node");
    });

    // Never a preference of its own: the same two slices the other way round
    // give the other answer.
    it("never reorders", ({ expect }) => {
      expect(
        command().testPrimaryRuntime({
          runtimes: [
            { runtime: "bun", entry: "index.bun.js" },
            { runtime: "node", entry: "index.node.js" },
          ],
        }),
      ).toBe("bun");
    });
  });
});
