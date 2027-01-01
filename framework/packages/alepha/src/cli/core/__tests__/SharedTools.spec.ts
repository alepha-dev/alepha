import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { MemoryShellProvider, ShellProvider } from "alepha/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SharedTools } from "../services/SharedTools.ts";

const assets = join(import.meta.dirname, "../../../../assets");
const manifest = JSON.parse(readFileSync(join(assets, "tools.json"), "utf8"));
const bunManifest = JSON.parse(
  readFileSync(join(assets, "tools-bun.json"), "utf8"),
);

const writePackage = (dir: string, name: string, version: string) => {
  mkdirSync(join(dir, "node_modules", name), { recursive: true });
  writeFileSync(
    join(dir, "node_modules", name, "package.json"),
    JSON.stringify({ name, version }),
  );
};

/**
 * Installs what `package.json` names, as empty packages.
 */
class InstallerShell extends MemoryShellProvider {
  public installs: string[] = [];
  public starts: string[] = [];
  public npmrc: Array<string | undefined> = [];
  public missing: string[] = [];
  public failure?: string;
  public bunVersion: string = bunManifest.dependencies.bun;

  public override async isInstalled(command: string): Promise<boolean> {
    return !this.missing.includes(command);
  }

  public override async run(
    command: string,
    options: { root?: string } = {},
  ): Promise<string> {
    const root = options.root!;
    this.installs.push(command);
    const npmrc = join(root, ".npmrc");
    this.npmrc.push(
      existsSync(npmrc) ? readFileSync(npmrc, "utf8") : undefined,
    );
    // Lets a second install start before this one ends.
    await new Promise((resolve) => setImmediate(resolve));
    if (this.failure) {
      throw new Error(this.failure);
    }
    const { dependencies } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );
    for (const [name, version] of Object.entries(dependencies)) {
      if (name === "bun") {
        writeBun(root, version as string);
      } else {
        writePackage(root, name, version as string);
      }
    }
    return "";
  }

  public override async capture(command: string | string[]) {
    this.starts.push([command].flat().join(" "));
    return this.bunVersion
      ? { exitCode: 0, stdout: `${this.bunVersion}\n`, stderr: "" }
      : { exitCode: 132, stdout: "", stderr: "Illegal instruction" };
  }
}

/**
 * The `bun` package as npm installs it with scripts off, and the package of the
 * platform that holds its executable.
 */
const writeBun = (dir: string, version: string) => {
  writePackage(dir, "bun", version);
  const os = process.platform === "win32" ? "windows" : process.platform;
  const cpu = process.arch === "arm64" ? "aarch64" : process.arch;
  for (const libc of ["", "-musl"]) {
    const name = `@oven/bun-${os}-${cpu}${libc}`;
    writePackage(dir, name, version);
    mkdirSync(join(dir, "node_modules", name, "bin"));
    writeFileSync(
      join(
        dir,
        "node_modules",
        name,
        "bin",
        os === "windows" ? "bun.exe" : "bun",
      ),
      "",
    );
  }
};

/**
 * An `alepha` with none of the tools beside it, as an app installs it.
 */
class AppSharedTools extends SharedTools {
  protected override findInstalled(name: string, root: string) {
    const found = super.findInstalled(name, root);
    return found?.dir.startsWith(realpathSync(root)) ? found : undefined;
  }
}

describe("SharedTools", () => {
  let dir: string;
  let app: string;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "alepha-tools-spec-")));
    app = join(dir, "app");
    mkdirSync(app);
    vi.stubEnv("ALEPHA_TOOLS_DIR", join(dir, "tools"));
    vi.stubEnv("ALEPHA_TOOLCHAIN", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const create = () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with({
      provide: ShellProvider,
      use: InstallerShell,
    });
    return {
      tools: alepha.inject(AppSharedTools),
      shell: alepha.inject(InstallerShell),
    };
  };

  const linked = (name: string) => join(app, "node_modules", name);

  it("installs the tools once, then finds them", async () => {
    const first = create();
    const { dir: found } = await first.tools.locate("oxlint", app);
    await first.tools.locate("tsrs", app);

    expect(found).toBe(join(first.tools.folder(), "node_modules/oxlint"));
    expect(first.shell.installs).toHaveLength(1);

    const second = create();
    const other = join(dir, "other");
    mkdirSync(other);
    expect((await second.tools.locate("oxlint", other)).dir).toBe(found);
    expect(second.shell.installs).toHaveLength(0);
  });

  it("links what an app imports, and nothing else", async () => {
    const { tools } = create();
    await tools.locate("tsrs", app);

    expect(readdirSync(join(app, "node_modules")).sort()).toEqual([
      "@playwright",
      "oxfmt",
      "oxlint",
      "vite",
      "vitest",
    ]);
    expect(realpathSync(linked("vitest"))).toBe(
      join(tools.folder(), "node_modules/vitest"),
    );
  });

  it("puts a removed link back", async () => {
    const { tools } = create();
    await tools.locate("vitest", app);
    rmSync(join(app, "node_modules"), { recursive: true });

    await tools.locate("vitest", app);

    expect(existsSync(linked("vitest"))).toBe(true);
    expect(existsSync(join(tools.folder(), "node_modules/vitest"))).toBe(true);
  });

  it("moves the link of another set of tools, dangling or not", async () => {
    const older = join(dir, "tools/older");
    writePackage(older, "vite", manifest.dependencies.vite);
    writeFileSync(join(older, "alepha-tools.json"), "{}");
    mkdirSync(join(app, "node_modules"));
    symlinkSync(join(older, "node_modules/vite"), linked("vite"), "junction");
    symlinkSync(join(dir, "gone"), linked("vitest"), "junction");

    const { tools } = create();
    const { dir: found } = await tools.locate("vite", app);

    expect(found).toBe(join(tools.folder(), "node_modules/vite"));
    expect(realpathSync(linked("vite"))).toBe(found);
    expect(existsSync(linked("vitest"))).toBe(true);
  });

  it("keeps using the app's own copy, and does not link over it", async () => {
    writePackage(app, "vite", manifest.dependencies.vite);

    const { tools, shell } = create();
    expect((await tools.locate("vite", app)).dir).toBe(linked("vite"));
    expect(shell.installs).toHaveLength(0);

    await tools.locate("vitest", app);
    expect(lstatSync(linked("vite")).isSymbolicLink()).toBe(false);
    expect(lstatSync(linked("vitest")).isSymbolicLink()).toBe(true);
  });

  it("leaves a copy of another major to the app", async () => {
    writePackage(app, "vite", "5.0.0");

    const { tools } = create();

    expect((await tools.locate("vite", app)).dir).toBe(
      join(tools.folder(), "node_modules/vite"),
    );
    expect(lstatSync(linked("vite")).isSymbolicLink()).toBe(false);
  });

  it("survives two installs started together", async () => {
    const [one, two] = [create(), create()];

    const found = await Promise.all([
      one.tools.locate("vite", app),
      two.tools.locate("vite", app),
    ]);

    expect(one.shell.installs.length + two.shell.installs.length).toBe(2);
    expect(found[0]).toEqual(found[1]);
    expect(readdirSync(join(dir, "tools"))).toHaveLength(1);
  });

  it("installs again over a folder that lost a tool", async () => {
    const { tools, shell } = create();
    await tools.locate("vite", app);
    rmSync(join(tools.folder(), "node_modules/oxfmt"), { recursive: true });

    await tools.locate("vite", app);

    expect(shell.installs).toHaveLength(2);
    expect(existsSync(join(tools.folder(), "node_modules/oxfmt"))).toBe(true);
  });

  it("installs through the app's registry, whose credentials it does not keep", async () => {
    writeFileSync(join(app, ".npmrc"), "registry=https://npm.example.app/");

    const { tools, shell } = create();
    await tools.locate("vite", app);

    expect(shell.npmrc).toEqual(["registry=https://npm.example.app/"]);
    expect(existsSync(join(tools.folder(), ".npmrc"))).toBe(false);
  });

  it("installs with Bun where there is no npm", async () => {
    const { tools, shell } = create();
    shell.missing = ["npm"];
    await tools.locate("vite", app);

    expect(shell.installs[0]).toMatch(/^bun install/);
  });

  it("says where and why an install failed, and leaves nothing behind", async () => {
    const { tools, shell } = create();
    shell.failure = "ENOTFOUND registry.npmjs.org";

    await expect(tools.locate("vite", app)).rejects.toThrow(
      /ALEPHA_TOOLS_DIR.*ENOTFOUND/,
    );
    expect(readdirSync(join(dir, "tools"))).toEqual([]);
  });

  describe('on toolchain "bun"', () => {
    beforeEach(() => {
      vi.stubEnv("ALEPHA_TOOLCHAIN", "bun");
    });

    it("installs Bun and none of the tools it replaces, in a folder of its own", async () => {
      const { tools, shell } = create();
      await tools.locate("vite", app);

      expect(readdirSync(join(dir, "tools"))).toHaveLength(1);
      expect(tools.folder("bun")).not.toBe(tools.folder("node"));
      expect(Object.keys(bunManifest.dependencies)).toEqual([
        "@playwright/test",
        "@tailwindcss/vite",
        "@vitejs/plugin-react",
        "bun",
        "bun-types",
        "oxc-parser",
        "vite",
      ]);

      await expect(tools.locate("vitest", app)).rejects.toThrow(
        'vitest is not one of the tools of toolchain "bun"',
      );
      expect(shell.installs).toHaveLength(1);
    });

    it("links the types of what Bun replaces, with no code", async () => {
      const { tools } = create();
      await tools.locate("vite", app);

      expect(readdirSync(join(app, "node_modules")).sort()).toEqual([
        "@playwright",
        "oxfmt",
        "oxlint",
        "vite",
        "vitest",
      ]);
      expect(readdirSync(linked("vitest")).sort()).toEqual([
        "config.d.ts",
        "index.d.ts",
        "package.json",
      ]);
      expect(
        JSON.parse(readFileSync(join(linked("vitest"), "package.json"), "utf8"))
          .exports,
      ).toEqual({
        ".": { types: "./index.d.ts" },
        "./config": { types: "./config.d.ts" },
      });
    });

    it("links them for an app that has the pinned Bun itself", async () => {
      writeBun(app, bunManifest.dependencies.bun);
      const { tools } = create();
      expect(await tools.bun(app)).toContain(join(app, "node_modules"));

      expect(realpathSync(linked("vitest"))).toBe(
        join(tools.folder("bun"), "node_modules/vitest"),
      );
    });

    it("replaces the links when the toolchain changes, either way", async () => {
      const on = async (toolchain: "node" | "bun") => {
        vi.stubEnv("ALEPHA_TOOLCHAIN", toolchain);
        const { tools } = create();
        await tools.locate("vite", app);
        for (const name of ["vite", "vitest", "oxlint", "oxfmt"]) {
          expect(realpathSync(linked(name))).toBe(
            join(tools.folder(toolchain), "node_modules", name),
          );
        }
      };
      await on("node");
      await on("bun");
      await on("node");
    });

    it("leaves a vitest the app installed alone", async () => {
      writePackage(app, "vitest", "4.0.0");
      const { tools } = create();
      await tools.locate("vite", app);

      expect(lstatSync(linked("vitest")).isSymbolicLink()).toBe(false);
      expect(lstatSync(linked("oxlint")).isSymbolicLink()).toBe(true);
    });

    it("names another folder when one of the type packages changes", () => {
      class EditedTypes extends AppSharedTools {
        protected override readTypes(dir: string, name: string) {
          return { ...super.readTypes(dir, name), "index.d.ts": "export {};" };
        }
      }
      const edited = Alepha.create().inject(EditedTypes);
      const { tools } = create();
      expect(edited.folder("bun")).not.toBe(tools.folder("bun"));
      expect(edited.folder("node")).toBe(tools.folder("node"));
    });

    it("runs the executable of this platform, checked once", async () => {
      const { tools, shell } = create();
      const executable = await tools.bun(app);
      await tools.bun(app);

      expect(executable).toMatch(/@oven\/bun-[^/]+\/bin\/bun(\.exe)?$/);
      expect(executable.startsWith(tools.folder("bun"))).toBe(true);
      expect(shell.starts).toEqual([`${executable} --version`]);
    });

    it("uses the app's own Bun at the very version pinned, and no other", async () => {
      const wanted = bunManifest.dependencies.bun;
      writeBun(app, wanted);
      const { tools, shell } = create();
      expect(await tools.bun(app)).toContain(join(app, "node_modules"));
      expect(shell.starts).toHaveLength(1);

      const other = join(dir, "other");
      mkdirSync(other);
      writeBun(other, wanted.replace(/\d+$/, "999"));
      expect(await tools.bun(other)).toContain(tools.folder("bun"));
    });

    it("finds the executable an install script moved into the bun package", async () => {
      writePackage(app, "bun", bunManifest.dependencies.bun);
      const { tools } = create();
      expect(await tools.bun(app)).toBe(join(linked("bun"), "bin/bun.exe"));
    });

    it("names the executable and what it needs when it does not start", async () => {
      const { tools, shell } = create();
      shell.bunVersion = "";
      await expect(tools.bun(app)).rejects.toThrow(
        /@oven\/bun-.*SSE4\.2.*Illegal instruction/,
      );
    });
  });

  it("never installs Bun on the default toolchain", async () => {
    const { tools } = create();
    await tools.locate("vite", app);

    expect(existsSync(join(tools.folder(), "node_modules/bun"))).toBe(false);
    await expect(tools.bun(app)).rejects.toThrow(
      'bun is not one of the tools of toolchain "node"',
    );
  });

  it("pins the same versions on both toolchains, and an exact Bun", () => {
    const lock = JSON.parse(
      readFileSync(join(assets, "tools-bun-lock.json"), "utf8"),
    );
    const {
      bun,
      "bun-types": bunTypes,
      // What Bun's bundler has no answer to: a syntax tree.
      "oxc-parser": parser,
      ...shared
    } = bunManifest.dependencies;
    expect(parser).toMatch(/^\d+\.\d+\.\d+$/);
    expect(bunTypes).toBe(bun);
    expect(lock.packages[""].dependencies).toEqual(bunManifest.dependencies);
    expect(manifest.dependencies).toMatchObject(shared);
    expect(bun).toMatch(/^1\.([5-9]|\d{2,})\.\d+$/);
  });

  it("ships the types of the versions it is tested with, as published", () => {
    for (const name of ["oxlint", "oxfmt"]) {
      const dir = join(createRequire(import.meta.url).resolve(name), "../..");
      for (const [copy, original] of [
        ["index.d.ts", "dist/index.d.ts"],
        ["LICENSE", "LICENSE"],
      ]) {
        expect(
          readFileSync(join(assets, "types", name, copy), "utf8") ===
            readFileSync(join(dir, original), "utf8"),
          `${name}/${copy}`,
        ).toBe(true);
      }
    }
  });

  it("runs the versions the framework is tested with (`node scripts/lock-tools.ts`)", () => {
    const lock = JSON.parse(
      readFileSync(join(assets, "tools-lock.json"), "utf8"),
    );
    expect(lock.packages[""].dependencies).toEqual(manifest.dependencies);

    for (const [name, version] of Object.entries(manifest.dependencies)) {
      const path = (createRequire(import.meta.url).resolve.paths(name) ?? [])
        .map((it) => join(it, name, "package.json"))
        .find((it) => existsSync(it))!;
      expect([name, JSON.parse(readFileSync(path, "utf8")).version]).toEqual([
        name,
        version,
      ]);
    }
  });
});
