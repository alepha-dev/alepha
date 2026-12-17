import { chmod, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import { AlephaError, $env, $inject, z } from "alepha";
import { $logger } from "alepha/logger";
import { ShellProvider } from "alepha/system";

import { InstallLayout, type InstallPaths } from "./InstallLayout.ts";

/**
 * Installs the exact Bun a Bay version pins (`bay.bun` in its package.json)
 * beside the ones already there, from Bun's GitHub release: the zip of this
 * platform, checked against that release's `SHASUMS256.txt` before it is
 * unpacked. A Bun is never upgraded on its own: it moves with the Bay version
 * that names it.
 *
 * Unpacking needs `unzip` on the host (Bun has no zip reader of its own).
 * `BAY_BUN_RELEASES` points at a mirror of `github.com/oven-sh/bun/releases/
 * download` (the specs serve a fake one).
 */
export class BunInstaller {
  public static readonly RELEASES =
    "https://github.com/oven-sh/bun/releases/download";

  protected readonly log = $logger();
  protected readonly layout = $inject(InstallLayout);
  protected readonly shell = $inject(ShellProvider);
  protected readonly env = $env(
    z.object({
      BAY_BUN_RELEASES: z.text().optional(),
    }),
  );

  /**
   * The release asset for this platform, without `.zip`.
   */
  public asset(
    platform: string = process.platform,
    arch: string = process.arch,
  ): string {
    return BunInstaller.bunAsset(platform, arch);
  }

  public releases(): string {
    return (this.env.BAY_BUN_RELEASES ?? BunInstaller.RELEASES).replace(
      /\/$/,
      "",
    );
  }

  /**
   * Make sure `<root>/bun/<version>/bun` exists, downloading it if not.
   * Returns its path.
   */
  public async ensure(paths: InstallPaths, version: string): Promise<string> {
    const binary = this.layout.bunBinary(paths, version);
    if (await BunInstaller.exists(binary)) {
      return binary;
    }
    const asset = this.asset();
    const base = `${this.releases()}/bun-v${version}`;
    this.log.info(`Installing Bun ${version} (${asset})`);

    const sums = await this.download(`${base}/SHASUMS256.txt`);
    const expected = new TextDecoder()
      .decode(sums)
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .find(([, name]) => name === `${asset}.zip`)?.[0];
    if (!expected) {
      throw new AlephaError(
        `Bun ${version}'s SHASUMS256.txt has no line for ${asset}.zip`,
      );
    }
    const zip = await this.download(`${base}/${asset}.zip`);
    const actual = new Bun.CryptoHasher("sha256").update(zip).digest("hex");
    if (actual !== expected.toLowerCase()) {
      throw new AlephaError(
        `Bun ${version}'s ${asset}.zip does not match its SHASUMS256.txt (got ${actual}, expected ${expected}): refusing it`,
      );
    }

    // Unpacked beside its destination: a rename never crosses a filesystem.
    await mkdir(paths.bunRoot, { recursive: true });
    const work = await mkdtemp(join(paths.bunRoot, ".download-"));
    try {
      const file = join(work, `${asset}.zip`);
      await Bun.write(file, zip);
      const unzip = await this.shell.capture([
        "unzip",
        "-q",
        "-o",
        file,
        "-d",
        work,
      ]);
      if (unzip.exitCode !== 0) {
        throw new AlephaError(`unzip failed on ${asset}.zip: ${unzip.stderr}`);
      }
      const unpacked = join(work, asset, "bun");
      await chmod(unpacked, 0o755);
      const reported = (
        await this.shell.capture([unpacked, "--version"])
      ).stdout.trim();
      if (reported !== version) {
        throw new AlephaError(
          `the Bun in ${asset}.zip says ${reported}, not ${version}: refusing it`,
        );
      }
      await mkdir(dirname(binary), { recursive: true });
      await rename(unpacked, binary);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    return binary;
  }

  /**
   * Bun's release asset for a platform, without `.zip`. Refuses what Bun does
   * not build for, a 32-bit ARM board first.
   */
  public static bunAsset(platform: string, arch: string): string {
    if (platform === "linux" && arch === "x64") return "bun-linux-x64-baseline";
    if (platform === "linux" && arch === "arm64") return "bun-linux-aarch64";
    if (platform === "darwin" && arch === "arm64") return "bun-darwin-aarch64";
    if (platform === "darwin" && arch === "x64") return "bun-darwin-x64";
    throw new AlephaError(
      `Bun has no build for ${platform}-${arch}${arch === "arm" ? " (32-bit ARM)" : ""}: Bay runs on linux x64, linux arm64 and macOS only`,
    );
  }

  public static async bunVersionOf(binary: string): Promise<string> {
    const proc = Bun.spawn([binary, "--version"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    return out.trim();
  }

  protected async download(url: string): Promise<Uint8Array> {
    const response = await fetch(url, { redirect: "follow" });
    if (!response.ok) {
      throw new AlephaError(`GET ${url} answered ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  public static async exists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  }
}
