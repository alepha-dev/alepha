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
  public npmrc: Array<string | undefined> = [];
  public missing: string[] = [];
  public failure?: string;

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
      writePackage(root, name, version as string);
    }
    return "";
  }
}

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
