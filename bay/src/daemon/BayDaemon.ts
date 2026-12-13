import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { BayInfo } from "../core/BayInfo.ts";
import type { BayPathSet } from "../core/BayPaths.ts";

/**
 * One part of the running daemon: the control socket, the Lore link, a
 * module. Parts start in registration order and stop in reverse.
 */
export interface DaemonPart {
  name: string;
  start: (context: DaemonContext) => Promise<void> | void;
  stop: () => Promise<void> | void;
}

export interface DaemonContext {
  paths: BayPathSet;
}

/**
 * The long-running Bay: what `bay start --foreground` runs, and what the
 * service unit's `ExecStart` runs.
 *
 * It starts every registered part, then waits for SIGTERM or SIGINT (or a
 * `stop` over the control socket) and stops them in reverse order. A part
 * that fails to start stops the ones already started and fails the daemon:
 * a half-started Bay is worse than one the supervisor restarts.
 */
export class BayDaemon {
  protected readonly log = $logger();
  protected readonly info = $inject(BayInfo);
  protected readonly parts: DaemonPart[] = [];
  protected readonly started: DaemonPart[] = [];
  protected stopping?: Promise<void>;
  protected release?: () => void;

  public register(part: DaemonPart): void {
    this.parts.push(part);
  }

  public get running(): boolean {
    return this.release !== undefined;
  }

  /**
   * Run until stopped. Resolves once every part has stopped.
   */
  public async run(paths: BayPathSet): Promise<void> {
    const done = new Promise<void>((resolve) => {
      this.release = resolve;
    });

    // A pending promise holds no handle: without this, a daemon whose parts
    // are all idle would let Bun exit at once.
    const keepAlive = setInterval(() => {}, 1 << 30);

    const onSignal = (signal: string) => {
      this.log.info(`${signal}: stopping`);
      void this.stop();
    };
    const onTerm = () => onSignal("SIGTERM");
    const onInt = () => onSignal("SIGINT");
    process.on("SIGTERM", onTerm);
    process.on("SIGINT", onInt);

    try {
      for (const part of this.parts) {
        try {
          await part.start({ paths });
          this.started.push(part);
        } catch (error) {
          this.log.error(`${part.name} failed to start`, error);
          await this.stop();
          throw error;
        }
      }
      this.log.info(
        `Bay ${this.info.version} running (${paths.mode} mode, Bun ${this.info.bunVersion})`,
      );
      await done;
    } finally {
      clearInterval(keepAlive);
      process.off("SIGTERM", onTerm);
      process.off("SIGINT", onInt);
    }
  }

  /**
   * Stop every started part, last first. Idempotent.
   */
  public stop(): Promise<void> {
    this.stopping ??= (async () => {
      while (this.started.length > 0) {
        const part = this.started.pop() as DaemonPart;
        try {
          await part.stop();
        } catch (error) {
          this.log.error(`${part.name} failed to stop`, error);
        }
      }
      this.release?.();
      this.release = undefined;
    })();
    return this.stopping;
  }
}
