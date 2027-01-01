import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  NodeFileSystemProvider,
  NodeShellProvider,
  ShellProvider,
} from "alepha/system";
import { afterEach, beforeEach, describe, it } from "vitest";

import { vendorOptions } from "../atoms/vendorOptions.ts";
import { VendorCommand } from "../commands/VendorCommand.ts";
import { VendorService } from "../services/VendorService.ts";

/**
 * `vendor({ tag })` with the real git, against a repository created in a temp
 * directory. Each commit writes its own name in the package `plain`.
 */
describe("alepha vendor sync, following a tag", () => {
  let dir: string;
  let remote: string;
  let project: string;

  const gitEnv = () =>
    Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=spec", "-c", "user.email=spec@example.app", ...args],
      { cwd: join(dir, "remote"), stdio: "pipe", env: gitEnv() },
    )
      .toString()
      .trim();

  const write = (file: string, content: string) => {
    const path = join(dir, "remote", "packages", file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  };

  const commit = (name: string, ...tags: string[]) => {
    write("plain/index.ts", `export const name = "${name}";\n`);
    git("add", ".");
    git("commit", "--quiet", "--message", name);
    for (const tag of tags) git("tag", tag);
    return git("rev-parse", "HEAD");
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alepha-vendor-tag-spec-"));
    project = join(dir, "project");
    mkdirSync(project);
    mkdirSync(join(dir, "remote"));
    git("init", "--quiet", "--initial-branch", "main");
    // What github.com serves: clones that leave the trees out.
    git("config", "uploadpack.allowFilter", "true");
    write("plain/package.json", '{ "name": "plain" }\n');
    remote = pathToFileURL(join(dir, "remote")).href;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const create = () =>
    Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .with({ provide: ShellProvider, use: NodeShellProvider });

  const sync = (
    options: {
      tag?: string;
      branch?: string;
      force?: boolean;
      packages?: string[];
    } = {},
  ) =>
    create()
      .inject(VendorService)
      .sync({
        root: project,
        remote,
        branch: "main",
        dir: ".vendor",
        packages: ["plain"],
        ...options,
      });

  const lockFile = () => join(project, ".vendor", "vendor.json");
  const lock = () => JSON.parse(readFileSync(lockFile(), "utf-8"));
  const synced = () =>
    readFileSync(join(project, ".vendor", "plain", "index.ts"), "utf-8").match(
      /"(.*)"/,
    )?.[1];

  it("follows the branch without a tag, and records it", async ({ expect }) => {
    commit("one", "1.0.0");
    const tip = commit("two");

    await sync();

    expect(synced()).toBe("two");
    expect(lock()).toEqual({
      remote,
      branch: "main",
      tag: "latest",
      commit: tip,
    });
  });

  it("records the release a latest sync lands on, a tag given as the branch too", async ({
    expect,
  }) => {
    const first = commit("one", "1.0.0");
    commit("two", "1.1.0");

    await sync();
    expect(lock()).toMatchObject({ tag: "latest", version: "1.1.0" });

    await sync({ branch: "1.0.0" });
    expect(synced()).toBe("one");
    expect(lock()).toEqual({
      remote,
      branch: "1.0.0",
      tag: "latest",
      version: "1.0.0",
      commit: first,
    });
  });

  it("syncs to the highest stable release, compared as versions, off the branch too", async ({
    expect,
  }) => {
    commit("nine", "1.9.0");
    git("checkout", "--quiet", "-b", "fix");
    const ten = commit("ten");
    // An annotated tag names its own object, not the commit.
    git("tag", "--annotate", "--message", "ten", "1.10.0");
    git("checkout", "--quiet", "main");
    commit("next", "2.0.0-beta.1", "v3.0.0", "nightly");

    const result = await sync({ tag: "release" });

    expect(synced()).toBe("ten");
    expect(result.release).toBe("1.10.0");
    expect(lock()).toEqual({
      remote,
      branch: "main",
      tag: "release",
      version: "1.10.0",
      commit: ten,
    });
  });

  it("syncs to an exact version, older than the current commit too", async ({
    expect,
  }) => {
    const first = commit("one", "1.0.0");
    commit("two", "1.1.0");
    await sync();

    await sync({ tag: "1.0.0" });

    expect(synced()).toBe("one");
    expect(lock()).toMatchObject({
      tag: "1.0.0",
      version: "1.0.0",
      commit: first,
    });
  });

  it.for(["1.x", "v1.9.0", "1.9.0-beta.1", "1.9", "main", "01.9.0", ""])(
    "refuses %j, naming the three forms",
    async (tag, { expect }) => {
      commit("one", "1.9.0");

      await expect(sync({ tag })).rejects.toThrow(
        /"latest".*"release".*"1\.9\.0"/,
      );
      expect(existsSync(join(project, ".vendor"))).toBe(false);
    },
  );

  it("refuses a release the remote does not have", async ({ expect }) => {
    commit("one", "2.0.0-rc.1");

    await expect(sync({ tag: "9.9.9" })).rejects.toThrow(/"9\.9\.9" not found/);
    await expect(sync({ tag: "release" })).rejects.toThrow(/No release/);
    expect(existsSync(join(project, ".vendor"))).toBe(false);
  });

  it("moves to a release that contains the current commit", async ({
    expect,
  }) => {
    commit("one", "1.0.0");
    commit("two");
    await sync();
    commit("three", "1.1.0");
    commit("four");

    const result = await sync({ tag: "release" });

    expect(result.stayed).toBeUndefined();
    expect(synced()).toBe("three");
  });

  it("stays when the newest release does not contain the current commit, with force too", async ({
    expect,
  }) => {
    commit("one", "1.0.0");
    const ahead = commit("two");
    await sync();

    for (const force of [false, true]) {
      const result = await sync({ tag: "release", force });
      expect(result.stayed).toEqual({ commit: ahead, release: "1.0.0" });
      expect(result.release).toBeUndefined();
      expect(synced()).toBe("two");
      // What it follows is recorded even though nothing moved.
      expect(lock()).toEqual({
        remote,
        branch: "main",
        tag: "release",
        commit: ahead,
      });
    }
  });

  it("adds a newly listed package from the commit it stays at", async ({
    expect,
  }) => {
    commit("one", "1.0.0");
    write("extra/index.ts", "then\n");
    commit("two");
    await sync();
    write("extra/index.ts", "now\n");
    commit("three");

    const result = await sync({
      tag: "release",
      packages: ["plain", "extra"],
    });

    expect(result.synced).toEqual(["plain", "extra"]);
    expect(
      readFileSync(join(project, ".vendor", "extra", "index.ts"), "utf-8"),
    ).toBe("then\n");
  });

  it("moves on from a lower release that no later one contains", async ({
    expect,
  }) => {
    commit("one", "1.0.0");
    git("checkout", "--quiet", "-b", "fix");
    commit("fix", "1.0.1");
    git("checkout", "--quiet", "main");
    commit("two", "1.1.0");
    await sync({ tag: "1.0.1" });
    expect(synced()).toBe("fix");

    await sync({ tag: "release" });

    expect(synced()).toBe("two");
  });

  it("refuses release when the current commit is unknown to the remote, and suggests a version", async ({
    expect,
  }) => {
    commit("one", "1.0.0");
    await sync();
    const before = JSON.stringify({ remote, commit: "a".repeat(40) });
    writeFileSync(lockFile(), before);

    await expect(sync({ tag: "release" })).rejects.toThrow(
      /not in the history.*tag: "1\.0\.0"/,
    );
    expect(readFileSync(lockFile(), "utf-8")).toBe(before);
  });

  it("reads a vendor.json written before tag existed", async ({ expect }) => {
    const first = commit("one", "1.0.0");
    await sync();
    writeFileSync(lockFile(), JSON.stringify({ remote, commit: first }));
    commit("two", "1.1.0");

    await sync({ tag: "release" });

    expect(synced()).toBe("two");
    expect(lock()).toMatchObject({ tag: "release", version: "1.1.0" });
  });

  it("refuses a release whose vendored CLI has no tag option, and names the way out", async ({
    expect,
  }) => {
    const atom = "alepha/src/cli/vendor/atoms/vendorOptions.ts";
    write(atom, "  branch: z.text().optional(),\n");
    commit("one", "1.8.0");
    write(
      atom,
      "  branch: z.text().optional(),\n  tag: z.text().optional(),\n",
    );
    commit("two");
    const packages = ["alepha", "plain"];

    for (const tag of ["1.8.0", "release"]) {
      await expect(sync({ tag, packages })).rejects.toThrow(
        /Use branch: "1\.8\.0"/,
      );
      expect(existsSync(join(project, ".vendor"))).toBe(false);
    }
    // Only the CLI matters: a project without `alepha` syncs it.
    await sync({ tag: "1.8.0" });
    expect(synced()).toBe("one");

    // Ahead of it, `release` stays, so its CLI keeps the option.
    await sync({ packages, force: true });
    expect((await sync({ tag: "release", packages })).stayed?.release).toBe(
      "1.8.0",
    );

    commit("three", "1.9.0");
    await sync({ tag: "release", packages });
    expect(synced()).toBe("three");
  });

  it("says what was synced, and that it stayed", async ({ expect }) => {
    class TestVendorCommand extends VendorCommand {
      public testSync = this.sync;
    }

    /**
     * The install a sync ends with has nothing to do with a tag.
     */
    class NoInstallShell extends NodeShellProvider {
      public override async run(
        ...args: Parameters<NodeShellProvider["run"]>
      ): Promise<string> {
        return String(args[0]).includes("install") ? "" : super.run(...args);
      }
    }

    const output = async (tag?: string) => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
        .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
        .with({ provide: ShellProvider, use: NoInstallShell });
      alepha.store.set(vendorOptions, { remote, tag, packages: ["plain"] });
      const chunks: string[] = [];
      const original = process.stdout.write;
      process.stdout.write = ((chunk: string) => {
        chunks.push(String(chunk));
        return true;
      }) as typeof process.stdout.write;
      try {
        await alepha
          .inject(CliProvider)
          .run(alepha.inject(TestVendorCommand).testSync, {
            root: project,
            argv: "",
          });
      } finally {
        process.stdout.write = original;
      }
      return stripVTControlCharacters(chunks.join(""));
    };

    writeFileSync(join(project, "yarn.lock"), "");
    commit("one", "1.0.0");
    expect(await output("release")).toContain(
      "Synced 1 package from release 1.0.0",
    );
    const ahead = commit("two").slice(0, 7);
    expect(await output()).toContain("Synced 1 package from main");

    const stayed = await output("release");
    expect(stayed).toContain(`Synced 1 package from ${ahead}`);
    expect(stayed).toContain(
      `Stayed at ${ahead}: the newest release, 1.0.0, does not contain it`,
    );
  });
});
