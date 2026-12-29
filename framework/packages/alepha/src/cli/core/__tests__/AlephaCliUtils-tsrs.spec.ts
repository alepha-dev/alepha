import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AlephaCliUtils } from "../services/AlephaCliUtils.ts";

class WindowsCliUtils extends AlephaCliUtils {
  protected override readonly platform = "win32";
}

class PosixCliUtils extends AlephaCliUtils {
  protected override readonly platform = "linux";
}

class NoTsrsCliUtils extends AlephaCliUtils {
  public override async resolveToolBin(): Promise<string> {
    throw new Error("not installed");
  }
}

describe("AlephaCliUtils.useEmbeddedTsrs", () => {
  beforeEach(() => {
    vi.stubEnv("OXLINT_TSGOLINT_PATH", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const create = <T extends AlephaCliUtils>(type: new () => T) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    return {
      utils: alepha.inject(type),
      fs: alepha.inject(MemoryFileSystemProvider),
    };
  };

  it("points oxlint at the embedded tsrs-lint, which runs", async () => {
    const { utils } = create(PosixCliUtils);

    await utils.useEmbeddedTsrs("/project");

    const path = process.env.OXLINT_TSGOLINT_PATH!;
    expect(existsSync(path)).toBe(true);
    const { stdout } = await promisify(execFile)(process.execPath, [
      path.replace(/tsrs-lint$/, "tsrs"),
      "--version",
    ]);
    expect(stdout).toMatch(/\d+\.\d+\.\d+/);
  });

  it("goes through a .cmd file on Windows, which cannot start a script", async () => {
    const { utils, fs } = create(WindowsCliUtils);

    await utils.useEmbeddedTsrs("/project");

    const path = process.env.OXLINT_TSGOLINT_PATH!;
    expect(path).toBe("/project/node_modules/.alepha/tsrs-lint.cmd");
    expect(await fs.readTextFile(path)).toBe(
      `@node "${await utils.resolveToolBin("tsrs", "tsrs-lint")}" %*\r\n`,
    );
  });

  it("leaves a path the user set alone", async () => {
    vi.stubEnv("OXLINT_TSGOLINT_PATH", "/my/tsgolint");
    const { utils } = create(PosixCliUtils);

    await utils.useEmbeddedTsrs("/project");

    expect(process.env.OXLINT_TSGOLINT_PATH).toBe("/my/tsgolint");
  });

  it("leaves oxlint to its own lookup when tsrs is not installed", async () => {
    const { utils } = create(NoTsrsCliUtils);

    await utils.useEmbeddedTsrs("/project");

    expect(process.env.OXLINT_TSGOLINT_PATH).toBeUndefined();
  });
});
