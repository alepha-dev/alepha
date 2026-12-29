import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CommandError } from "alepha/command";

/**
 * The ports of `alepha e2e` (#Q6513): 7200 to 7899, where no dev server
 * listens, and clear of the band `createE2ePortAllocator` probes without
 * holding anything (4300 to 4999).
 *
 * The first candidate is derived from the app's path, so an app keeps its port
 * from one run to the next. A port is taken when it can be bound and no other
 * run holds it: a server binds seconds after its port is chosen, so two runs
 * started together would both find the same one free. The hold is a file
 * naming the run's process, and a dead process holds nothing.
 *
 * `E2E_PORT` names the first port instead.
 */
export class E2ePorts {
  public static readonly START = 7200;
  public static readonly END = 7899;

  protected readonly held: string[] = [];

  /**
   * Take `count` ports for the app in `root`.
   */
  public async take(root: string, count: number): Promise<number[]> {
    const taken: number[] = [];
    for (const port of this.candidates(root)) {
      if (taken.length === count) {
        break;
      }
      if (!this.hold(port)) {
        continue;
      }
      if (await this.isFree(port)) {
        taken.push(port);
      } else {
        this.drop(this.fileOf(port));
      }
    }
    if (taken.length < count) {
      this.release();
      throw new CommandError(
        `alepha e2e needs ${count} free port(s) between ${E2ePorts.START} and ${E2ePorts.END}, and found ${taken.length}. E2E_PORT names another first port.`,
      );
    }
    return taken;
  }

  /**
   * Let other runs have the ports.
   */
  public release(): void {
    while (this.held.length > 0) {
      this.drop(this.held[0]);
    }
  }

  protected candidates(root: string): number[] {
    if (process.env.E2E_PORT) {
      const first = Number(process.env.E2E_PORT);
      return Array.from({ length: 100 }, (_, index) => first + index);
    }
    const size = E2ePorts.END - E2ePorts.START + 1;
    const first = createHash("sha256").update(root).digest().readUInt32BE(0);
    return Array.from(
      { length: size },
      (_, index) => E2ePorts.START + ((first + index) % size),
    );
  }

  protected directory(): string {
    // One per account: `/tmp` may be shared, and a folder there is not.
    return join(tmpdir(), `alepha-e2e-ports-${process.getuid?.() ?? ""}`);
  }

  protected fileOf(port: number): string {
    return join(this.directory(), String(port));
  }

  protected hold(port: number): boolean {
    const file = this.fileOf(port);
    mkdirSync(this.directory(), { recursive: true });
    for (const last of [false, true]) {
      try {
        writeFileSync(file, String(process.pid), { flag: "wx" });
        this.held.push(file);
        return true;
      } catch {
        if (last || this.isHeld(file)) {
          return false;
        }
        rmSync(file, { force: true });
      }
    }
    return false;
  }

  protected isHeld(file: string): boolean {
    try {
      process.kill(Number(readFileSync(file, "utf8")), 0);
      return true;
    } catch (error) {
      // Another user's process: alive, and not ours to signal.
      return (error as { code?: string }).code === "EPERM";
    }
  }

  protected drop(file: string): void {
    this.held.splice(this.held.indexOf(file), 1);
    try {
      unlinkSync(file);
    } catch {
      // already gone
    }
  }

  /**
   * On the wildcard and both loopbacks: macOS binds the wildcard while
   * something else holds `127.0.0.1`. A family the machine lacks is free.
   */
  protected async isFree(port: number): Promise<boolean> {
    for (const host of [undefined, "127.0.0.1", "::1"]) {
      const bound = await new Promise<boolean>((resolve) => {
        const server = createServer();
        server.once("error", (error: { code?: string }) =>
          resolve(
            error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT",
          ),
        );
        server.listen(port, host, () => server.close(() => resolve(true)));
      });
      if (!bound) {
        return false;
      }
    }
    return true;
  }
}
