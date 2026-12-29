import { $inject, Alepha } from "alepha";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import {
  WorkspaceCompiler,
  type WorkspaceCompileOptions,
} from "../services/WorkspaceCompiler.ts";

/**
 * `bun build --compile`, as far as the file system can tell: it writes the
 * `--outfile` into the directory it runs in, with `.exe` appended for a
 * Windows target, as Bun does (#Q3729).
 */
class CompilingShell extends MemoryShellProvider {
  protected readonly memory = $inject(MemoryFileSystemProvider);

  public override async run(
    command: string | string[],
    options: Parameters<MemoryShellProvider["run"]>[1] = {},
  ): Promise<string> {
    const out = await super.run(command, options);
    const line = Array.isArray(command) ? command.join(" ") : command;
    const outfile = /^bun build .*--outfile=(\S+)/.exec(line)?.[1];
    const windows = /--target=bun-windows-/.test(line);
    if (outfile && options.root) {
      await this.memory.writeFile(
        `${options.root}/${outfile}${windows && !outfile.endsWith(".exe") ? ".exe" : ""}`,
        "binary",
      );
    }
    return out;
  }
}

/**
 * A compiler on the machine a spec names.
 */
class HostedCompiler extends WorkspaceCompiler {
  public host = "bun-linux-x64";

  public override defaultBunTarget(): string {
    return this.host;
  }
}

/**
 * `alepha compile`, as a service (epic #E63).
 *
 * It used to be `alepha build --compile`, a build option that reached back to
 * constrain `target`. Standalone it is three sentences: take the bun slice,
 * embed `public/`, emit a binary. These cases are the same ones that
 * covered the task, moved across.
 */
describe("WorkspaceCompiler", () => {
  const createTestEnv = async () => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: CompilingShell });

    const fs = alepha.inject(MemoryFileSystemProvider);
    const shell = alepha.inject(ShellProvider) as CompilingShell;
    const task = alepha.inject(WorkspaceCompiler);

    // A built app: the bun slice's entry wrapper, one server chunk in that
    // slice's own directory, a client bundle with its brotli sibling, a nested
    // public file, and the manifest.
    await fs.writeFile(
      "/project/dist/index.bun.js",
      `import './server/bun/abc.js';\n__alepha.set("alepha.react.ssr.manifest", {});\n`,
    );
    await fs.writeFile("/project/dist/server/bun/abc.js", "// chunk");
    await fs.writeFile(
      "/project/dist/package.json",
      JSON.stringify({ dependencies: {} }),
    );
    await fs.writeFile("/project/dist/public/entry.X1.js", "// client");
    await fs.writeFile("/project/dist/public/entry.X1.js.br", "br");
    await fs.writeFile("/project/dist/public/assets/logo.svg", "<svg/>");
    await fs.writeFile("/project/dist/sbom.cdx.json", "{}");
    await fs.writeFile(
      "/project/dist/manifest.json",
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

    return { fs, shell, task };
  };

  /**
   * The options `alepha compile --output notepad` resolves to. `builtAt` is
   * pinned so the embedded map's timestamp is assertable: 2026-01-02T03:04:05Z
   * is 1767323045000 ms.
   */
  const bare: WorkspaceCompileOptions = {
    root: "/project",
    name: "notepad",
    minify: true,
    builtAt: 1767323045000,
  };

  it("embeds every public file in the bun slice and publishes the map with the build time", async () => {
    const { fs, task } = await createTestEnv();

    await task.compile(bare);

    // Into the STAGED copy: `dist/` itself is never edited (see the retry
    // case below).
    const written = (pattern: RegExp) =>
      fs.wasWrittenMatching(
        "/project/node_modules/.alepha/compile-stage/dist/index.bun.js",
        pattern,
      );
    expect(
      written(
        /import a0 from "\.\/public\/assets\/logo\.svg" with \{ type: "file" \};/,
      ),
    ).toBe(true);
    expect(
      written(
        /import a1 from "\.\/public\/entry\.X1\.js" with \{ type: "file" \};/,
      ),
    ).toBe(true);
    expect(
      written(
        /import a2 from "\.\/public\/entry\.X1\.js\.br" with \{ type: "file" \};/,
      ),
    ).toBe(true);
    expect(
      written(
        /__alepha\.set\("alepha\.server\.static\.embedded", \{ builtAt: 1767323045000, files: \{ "\/assets\/logo\.svg": a0, "\/entry\.X1\.js": a1, "\/entry\.X1\.js\.br": a2 \} \}\);/,
      ),
    ).toBe(true);
    // The generated entry keeps what it had: its own slice's chunk first.
    expect(written(/^import '\.\/server\/bun\/abc\.js';/)).toBe(true);
  });

  /**
   * ⚠️ The one failure this task must never handle gracefully.
   *
   * The node slice runs under Bun, so compiling it would succeed and produce a
   * working binary, built from the generic bundle, with every Bun-native API
   * and every dependency the bun conditions exist to drop still inside it. A
   * binary that works is the worst outcome available, because nothing ever
   * says the wrong slice was taken.
   */
  describe("when the build produced no bun slice", () => {
    const withoutTheBunSlice = async () => {
      const env = await createTestEnv();
      await env.fs.rm("/project/dist/index.bun.js");
      return env;
    };

    it("fails, naming the slice and the flag that produces it", async ({
      expect,
    }) => {
      const { task } = await withoutTheBunSlice();
      await expect(task.compile(bare)).rejects.toThrow(
        /index\.bun\.js.*--runtime bun/s,
      );
    });

    it("never falls back to a node slice that happens to be there", async ({
      expect,
    }) => {
      const { fs, shell, task } = await withoutTheBunSlice();
      await fs.writeFile("/project/dist/index.node.js", "// the wrong slice");

      await expect(task.compile(bare)).rejects.toThrow();
      // Nothing was compiled, and the node slice is untouched.
      expect(shell.wasCalledMatching(/^bun build/)).toBe(false);
      expect(await fs.exists("/project/dist/index.node.js")).toBe(true);
    });
  });

  it("compiles for this machine on bare, never for linux-musl", async () => {
    const { shell, task } = await createTestEnv();

    await task.compile(bare);

    const calls = shell.getCallsMatching(/^bun build/);
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toMatch(
      /^bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target=bun-(darwin|linux|windows)-(x64|arm64) --minify --outfile=notepad index\.compile\.js$/,
    );
    expect(calls[0].command).not.toContain("musl");
    expect(calls[0].options.root).toBe(
      "/project/node_modules/.alepha/compile-stage/dist",
    );
  });

  /**
   * ⚠️ A Bun `--compile` binary is not fully static: the triple picks the
   * libc. `alepha image` asks for the musl one so the binary it puts on a
   * minimal base actually starts, rather than exiting immediately with an
   * error about nothing.
   */
  it("compiles for linux-musl when asked for it", async () => {
    const { shell, task } = await createTestEnv();

    await task.compile({
      ...bare,
      target: task.defaultBunTarget({ musl: true }),
    });

    expect(
      shell.wasCalledMatching(
        /^bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target=bun-linux-(x64|arm64)-musl --minify --outfile=notepad index\.compile\.js$/,
      ),
    ).toBe(true);
  });

  it("honours an explicit target and minify=false", async () => {
    const { shell, task } = await createTestEnv();

    await task.compile({ ...bare, target: "bun-linux-x64", minify: false });

    expect(
      shell.wasCalled(
        "bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target=bun-linux-x64 --outfile=notepad index.compile.js",
      ),
    ).toBe(true);
  });

  it("finds, copies and returns the .exe Bun writes for a Windows target (#Q3729)", async () => {
    const { fs, task } = await createTestEnv();

    const binary = await task.compile({
      ...bare,
      binaries: [
        { name: "app-linux", target: "bun-linux-x64" },
        { name: "app-windows", target: "bun-windows-x64" },
        { name: "already.exe", target: "bun-windows-x64" },
      ],
    });

    expect(binary).toBe("/project/dist/app-linux");
    expect(await fs.exists("/project/dist/app-linux")).toBe(true);
    expect(await fs.exists("/project/dist/app-windows.exe")).toBe(true);
    expect(await fs.exists("/project/dist/app-windows")).toBe(false);
    expect(await fs.exists("/project/dist/already.exe")).toBe(true);

    const windowsOnly = await (
      await createTestEnv()
    ).task.compile({ ...bare, target: "bun-windows-arm64" });
    expect(windowsOnly).toBe("/project/dist/notepad.exe");
  });

  it("compiles one binary per target from ONE staged copy, before the cleanup", async () => {
    const { fs, shell, task } = await createTestEnv();

    await task.compile({
      ...bare,
      binaries: [
        { name: "app-amd64", target: "bun-linux-x64" },
        { name: "app-arm64", target: "bun-linux-arm64" },
      ],
    });

    expect(
      shell.calls
        .filter((it) => it.command.startsWith("bun build"))
        .map((it) => it.command),
    ).toEqual([
      "bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target=bun-linux-x64 --minify --outfile=app-amd64 index.compile.js",
      "bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target=bun-linux-arm64 --minify --outfile=app-arm64 index.compile.js",
    ]);
    expect(await fs.exists("/project/dist/app-amd64")).toBe(true);
    expect(await fs.exists("/project/dist/app-arm64")).toBe(true);
    // The bun slice is gone only once both exist.
    expect(await fs.exists("/project/dist/index.bun.js")).toBe(false);
  });

  it("removes what the binary now carries, and keeps manifest.json and the SBOM", async () => {
    const { fs, task } = await createTestEnv();

    await task.compile(bare);

    expect(await fs.exists("/project/dist/index.bun.js")).toBe(false);
    expect(await fs.exists("/project/dist/server")).toBe(false);
    expect(await fs.exists("/project/dist/package.json")).toBe(false);
    expect(await fs.exists("/project/dist/public")).toBe(false);
    expect(await fs.exists("/project/dist/manifest.json")).toBe(true);
    // It lists what the binary bundled, and the image copies it in.
    expect(await fs.exists("/project/dist/sbom.cdx.json")).toBe(true);
  });

  /**
   * ⚠️ Compiling CONSUMES `dist/`. `server/` and `public/` both go, because
   * the binary carries them, so a sibling `index.node.js` left behind would
   * import a `server/node/` that is no longer there: a file that looks
   * runnable, is not, and fails with a resolution error naming nothing about
   * the compile that removed its chunks.
   *
   * The slices come from the manifest, which is the discovery mechanism for
   * them.
   */
  it("removes every slice's wrapper, not just the compiled one", async ({
    expect,
  }) => {
    const { fs, task } = await createTestEnv();
    await fs.writeFile(
      "/project/dist/index.node.js",
      "import './server/node/a.js';",
    );
    await fs.writeFile("/project/dist/server/node/a.js", "// chunk");
    await fs.writeFile(
      "/project/dist/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "fixture",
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
        runtime: "bun",
        runtimes: [
          { runtime: "bun", entry: "index.bun.js" },
          { runtime: "node", entry: "index.node.js" },
        ],
      }),
    );

    await task.compile(bare);

    expect(await fs.exists("/project/dist/index.bun.js")).toBe(false);
    expect(await fs.exists("/project/dist/index.node.js")).toBe(false);
    expect(await fs.exists("/project/dist/server")).toBe(false);
    expect(await fs.exists("/project/dist/manifest.json")).toBe(true);
  });

  it("copies migrations beside the binary", async () => {
    const { fs, task } = await createTestEnv();
    await fs.writeFile("/project/migrations/001.sql", "CREATE TABLE x;");

    await task.compile(bare);

    expect(await fs.exists("/project/dist/migrations/001.sql")).toBe(true);
  });

  /**
   * The embed used to append to `dist/index.bun.js` in place before
   * `bun build`. A failed compile left the imports there, and the retry
   * appended `import a0` a second time: a SyntaxError only a rebuild cured.
   */
  it("leaves dist untouched when the compile fails, so a retry succeeds", async () => {
    const { fs, shell, task } = await createTestEnv();
    const entry = "/project/dist/index.bun.js";
    const before = fs.getFileContent(entry);
    shell.errors.set(
      `bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target=${task.defaultBunTarget()} --minify --outfile=notepad index.compile.js`,
      "bun build failed",
    );

    await expect(task.compile(bare)).rejects.toThrow(/bun build failed/);

    expect(fs.getFileContent(entry)).toBe(before);
    expect(await fs.exists("/project/node_modules/.alepha/compile-stage")).toBe(
      false,
    );

    shell.errors.clear();
    await task.compile(bare);

    const staged = fs.writeFileCalls.findLast((it) =>
      it.path.endsWith("compile-stage/dist/index.bun.js"),
    );
    expect(staged?.data.match(/^import a0 /gm)).toHaveLength(1);
    expect(await fs.exists("/project/dist/notepad")).toBe(true);
  });

  describe("the entry", () => {
    it("answers the one health argument before the app is loaded, and starts it otherwise", async () => {
      const { fs, task } = await createTestEnv();

      await task.compile(bare);

      const entry = fs.writeFileCalls.findLast((it) =>
        it.path.endsWith("compile-stage/dist/index.compile.js"),
      )?.data;
      expect(entry).toContain(
        'process.argv.length === 3 && process.argv[2] === "--alepha-healthcheck"',
      );
      expect(entry).toContain("process.env.SERVER_PORT || 3000}/health");
      // Never a static import: that would load the app to answer the probe.
      expect(entry).not.toMatch(/^import /m);
      expect(entry).toMatch(/await import\("\.\/index\.bun\.js"\);\n$/);
    });
  });

  describe("ahead of time (--aot)", () => {
    const aotEnv = async (host = "bun-linux-x64", bun = "1.5.0") => {
      const alepha = Alepha.create()
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
        .with({ provide: ShellProvider, use: CompilingShell })
        .with({ provide: WorkspaceCompiler, use: HostedCompiler });
      const env = {
        fs: alepha.inject(MemoryFileSystemProvider),
        shell: alepha.inject(ShellProvider) as CompilingShell,
        task: alepha.inject(WorkspaceCompiler) as HostedCompiler,
      };
      env.task.host = host;
      env.shell.outputs.set("bun --version", `${bun}\n`);
      await env.fs.writeFile("/project/dist/index.bun.js", "// entry");
      await env.fs.writeFile("/project/dist/server/bun/abc.js", "// chunk");
      await env.fs.writeFile("/project/dist/server/bun/abc.js.map", "{}");
      await env.fs.writeFile("/project/dist/public/logo.svg", "<svg/>");
      return env;
    };
    const aot: WorkspaceCompileOptions = {
      ...bare,
      aot: true,
      runtimes: ["bun"],
    };

    it("compiles with --aot and keeps the names", async () => {
      const { shell, task } = await aotEnv();

      await task.compile(aot);

      expect(
        shell.wasCalled(
          "bun build --compile --aot --keep-names --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target=bun-linux-x64 --minify --outfile=notepad index.compile.js",
        ),
      ).toBe(true);
    });

    it("compiles outside the project, where no node_modules can be found, and cleans up", async () => {
      const { fs, shell, task } = await aotEnv();

      await task.compile(aot);

      const [{ options }] = shell.getCallsMatching(/^bun build/);
      expect(options.root).toMatch(/alepha-compile-[^/]+\/dist$/);
      expect(options.root).not.toContain("/project/");
      expect(await fs.exists(String(options.root))).toBe(false);
      expect(await fs.exists("/project/dist/notepad")).toBe(true);
    });

    it("never adds either flag to an ordinary compile, nor asks for a Bun version", async () => {
      const { shell, task } = await aotEnv("bun-linux-x64", "1.4.5");

      await task.compile({ ...aot, aot: false });

      expect(shell.wasCalledMatching(/--aot|--keep-names/)).toBe(false);
      expect(shell.wasCalled("bun --version")).toBe(false);
    });

    it("refuses a Bun older than 1.5, naming the version it found", async () => {
      // 1.4 accepts the flag and ignores it: nothing would ever say so.
      const { shell, task } = await aotEnv("bun-linux-x64", "1.4.5");

      await expect(task.compile(aot)).rejects.toThrow(
        /Bun 1\.5\.0 or later.*1\.4\.5/,
      );
      expect(shell.wasCalledMatching(/^bun build/)).toBe(false);
    });

    it("takes a later Bun, a canary included", async () => {
      for (const version of ["1.5.3", "1.10.0", "2.0.0", "1.6.0-canary.4"]) {
        const { task } = await aotEnv("bun-linux-x64", version);
        await expect(task.compile(aot)).resolves.toBe("/project/dist/notepad");
      }
    });

    it("refuses another platform, architecture or libc by name, before compiling", async () => {
      for (const target of [
        "bun-darwin-x64",
        "bun-linux-arm64",
        "bun-linux-x64-musl",
      ]) {
        const { shell, task } = await aotEnv();
        await expect(task.compile({ ...aot, target })).rejects.toThrow(
          new RegExp(`'bun-linux-x64'.*'${target}'.*alepha image`),
        );
        expect(shell.calls).toEqual([]);
      }
    });

    it("takes this machine named with its processor generation", async () => {
      const { shell, task } = await aotEnv();
      await task.compile({ ...aot, target: "bun-linux-x64-baseline" });
      expect(shell.wasCalledMatching(/--target=bun-linux-x64-baseline /)).toBe(
        true,
      );
    });

    it("keeps the server's source maps in dist/sourcemaps, at the path a frame names", async () => {
      const { fs, task } = await aotEnv();

      await task.compile(aot);

      expect(
        await fs.exists("/project/dist/sourcemaps/server/bun/abc.js.map"),
      ).toBe(true);
      expect(await fs.exists("/project/dist/server")).toBe(false);
    });

    it("prepares the build stage of an image without its maps, and leaves dist as it was", async () => {
      const { fs, shell, task } = await aotEnv("bun-darwin-arm64", "1.4.5");

      await task.prepareImageStage({ root: "/project", stage: ".stage" });

      const stage = "/project/dist/.stage";
      expect(await fs.exists(`${stage}/index.compile.js`)).toBe(true);
      expect(await fs.exists(`${stage}/server/bun/abc.js`)).toBe(true);
      expect(await fs.exists(`${stage}/server/bun/abc.js.map`)).toBe(false);
      expect(fs.getFileContent(`${stage}/index.bun.js`)).toContain(
        'import a0 from "./public/logo.svg"',
      );
      expect(fs.getFileContent("/project/dist/index.bun.js")).toBe("// entry");
      expect(
        await fs.exists("/project/dist/sourcemaps/server/bun/abc.js.map"),
      ).toBe(true);
      // Docker compiles: this machine needs no Bun, whatever its platform.
      expect(shell.calls).toEqual([]);
    });
  });

  it("refuses dependencies Vite left external", async () => {
    const { fs, shell, task } = await createTestEnv();
    await fs.writeFile(
      "/project/dist/package.json",
      JSON.stringify({ dependencies: { sharp: "^0.33.0" } }),
    );

    await expect(task.compile(bare)).rejects.toThrow(
      /not bundled by Vite.*sharp/,
    );
    expect(shell.wasCalledMatching(/^bun build/)).toBe(false);
  });
});
