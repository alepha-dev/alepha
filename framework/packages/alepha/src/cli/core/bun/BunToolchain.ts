import { spawn } from "node:child_process";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { SharedTools } from "../services/SharedTools.ts";
import { ToolchainResolver } from "../services/ToolchainResolver.ts";

/**
 * Runs a command on Bun when the app's toolchain is `bun`.
 *
 * `alepha` starts on whatever runs its bin, which is Node for most package
 * managers, and `Bun.build` exists on Bun only. So the command starts itself
 * again on the Bun the toolchain pins, and the second process is the one that
 * works: there, `AlephaCliServices` puts the Bun classes in place of the Vite
 * ones.
 */
export class BunToolchain {
  /**
   * Set on the process {@link handOver} starts, and on nothing else: a CLI
   * that merely runs on Bun keeps the Vite classes.
   */
  protected static readonly VARIABLE = "ALEPHA_BUN_BUNDLER";

  /**
   * Whether this process is the one that bundles with Bun.
   */
  public static isActive(): boolean {
    return (
      !!process.versions.bun && process.env[BunToolchain.VARIABLE] === "true"
    );
  }

  protected readonly log = $logger();
  protected readonly tools = $inject(SharedTools);
  protected readonly toolchain = $inject(ToolchainResolver);

  /**
   * Run this very command on Bun, and answer whether it did. `false` means the
   * caller goes on itself: the toolchain is `node`, or this is the Bun process.
   *
   * `mode` becomes `NODE_ENV` from the start: Bun picks React's JSX runtime
   * from it once, before any code could set it.
   */
  public async handOver(
    root: string,
    mode: "production" | "development",
  ): Promise<boolean> {
    if (
      BunToolchain.isActive() ||
      (await this.toolchain.resolve(root)) !== "bun"
    ) {
      return false;
    }

    const bun = await this.tools.bun(root);
    this.log.debug("Running on Bun", { bun, mode });

    const child = spawn(
      bun,
      // The CLI reads the `.env` files itself, in the order of the mode.
      ["--no-env-file", process.argv[1], ...process.argv.slice(2)],
      {
        cwd: process.cwd(),
        stdio: "inherit",
        env: {
          ...process.env,
          [BunToolchain.VARIABLE]: "true",
          ALEPHA_TOOLCHAIN: "bun",
          NODE_ENV: mode,
        },
      },
    );

    // Ctrl-C reaches both processes: the child stops, then this one follows.
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    process.once("SIGTERM", forward);
    process.once("SIGHUP", forward);

    const code = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (exitCode) => resolve(exitCode ?? 1));
    });
    process.exitCode = code;
    return true;
  }
}
