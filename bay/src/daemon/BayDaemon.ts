import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BayInfo } from "../core/BayInfo.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import type { BayConfig } from "../schemas/configSchema.ts";

/**
 * One part of the running daemon: the control socket, the Lore link, a
 * module. Parts start in registration order and stop in reverse.
 */
export interface DaemonPart {
  name: string;
  /**
   * Starts while the Bay this one replaces still serves (a handoff): a
   * listener bound with `reusePort`, the config, the state (frozen until the
   * predecessor is gone). Every other part starts once it has left.
   */
  overlap?: boolean;
  start: (context: DaemonContext) => Promise<void> | void;
  stop: () => Promise<void> | void;
  /**
   * True when a config change needs this part stopped and started again:
   * a part that reads the config once, at start (`apps:enabled` set by Lore
   * on a running Bay). Parts restart in registration order, in process.
   */
  restartOn?: (next: BayConfig, previous: BayConfig) => boolean;
}

export interface DaemonContext {
  paths: BayPathSet;
  /** Set while the Bay this one replaces still serves: an `overlap` part's start. */
  takingOver?: boolean;
}

export interface RunOptions {
  /**
   * Set when this Bay replaces a running one: called once the `overlap`
   * parts serve, it tells the predecessor and resolves when it has left.
   */
  takeOver?: (paths: BayPathSet) => Promise<void>;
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
  protected readonly alepha = $inject(Alepha);
  protected readonly info = $inject(BayInfo);
  protected readonly config = $inject(ConfigStore);
  protected readonly parts: DaemonPart[] = [];
  protected readonly started: DaemonPart[] = [];
  protected stopping?: Promise<void>;
  protected release?: () => void;
  protected paths?: BayPathSet;

  /**
   * The paths this daemon runs with, from the start of `run`: before any
   * part has started. A command the Lore link hands over while later parts
   * are still starting reads them here.
   */
  public get pathSet(): BayPathSet | undefined {
    return this.paths;
  }
  protected restarting: Promise<void> = Promise.resolve();

  protected readonly onConfigure = $hook({
    on: "configure",
    priority: "first",
    handler: () => {
      this.config.onChange((next, previous) => {
        if (!previous || !this.paths || this.stopping) return;
        const due = this.parts.filter((part) =>
          part.restartOn?.(next, previous),
        );
        if (due.length) return this.restart(due);
      });
    },
  });

  public register(part: DaemonPart): void {
    this.parts.push(part);
  }

  public get running(): boolean {
    return this.release !== undefined;
  }

  /** Whether this daemon was told to stop, and is on its way out. */
  public get isStopping(): boolean {
    return this.stopping !== undefined;
  }

  /**
   * Run until stopped. Resolves once every part has stopped.
   */
  public async run(paths: BayPathSet, options: RunOptions = {}): Promise<void> {
    if (!this.alepha.isStarted()) {
      await this.alepha.start();
    }
    const done = new Promise<void>((resolve) => {
      this.release = resolve;
    });
    this.paths = paths;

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
      const { takeOver } = options;
      const first = takeOver
        ? this.parts.filter((part) => part.overlap)
        : this.parts;
      await this.startParts(paths, first, Boolean(takeOver));
      if (takeOver) {
        // Written first: systemd reads it when the predecessor exits, and
        // follows this process from then on.
        await this.writePid(paths);
        try {
          await takeOver(paths);
        } catch (error) {
          this.log.error("The Bay being replaced did not hand over", error);
          await this.stop();
          throw error;
        }
        await this.startParts(
          paths,
          this.parts.filter((part) => !part.overlap),
        );
      } else {
        // In user mode it is beside `state.json`, on the same full disk. Its
        // supervisor started this process, and needs the file only to follow
        // a handoff, which writes its own (#Q6927).
        await this.writePid(paths).catch((error) =>
          this.log.error("The PID file could not be written", {
            pidFile: paths.pidFile,
            error,
          }),
        );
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

  protected async startParts(
    paths: BayPathSet,
    parts: DaemonPart[],
    takingOver = false,
  ): Promise<void> {
    for (const part of parts) {
      try {
        await part.start({ paths, takingOver });
        this.started.push(part);
      } catch (error) {
        this.log.error(`${part.name} failed to start`, error);
        await this.stop();
        throw error;
      }
    }
  }

  /**
   * Stop then start `parts` again, after a config change they cannot follow
   * live. Only parts already started restart; one that fails to start again
   * is logged and left stopped, the rest of the Bay serving on.
   */
  public restart(parts: DaemonPart[]): Promise<void> {
    this.restarting = this.restarting.then(() => this.restartNow(parts));
    return this.restarting;
  }

  protected async restartNow(parts: DaemonPart[]): Promise<void> {
    const paths = this.paths;
    if (!paths || this.stopping) return;
    const due = this.parts.filter(
      (part) => parts.includes(part) && this.started.includes(part),
    );
    for (const part of due.toReversed()) {
      this.started.splice(this.started.indexOf(part), 1);
      try {
        await part.stop();
      } catch (error) {
        this.log.error(`${part.name} failed to stop`, error);
      }
    }
    for (const part of due) {
      try {
        await part.start({ paths });
        this.started.push(part);
        this.log.info(`${part.name} restarted for the new config`);
      } catch (error) {
        this.log.error(`${part.name} failed to restart`, error);
      }
    }
    // Stop order stays the reverse of registration.
    this.started.sort((a, b) => this.parts.indexOf(a) - this.parts.indexOf(b));
  }

  /**
   * This process's PID where the supervisor looks for it. Never removed on
   * stop: after a handoff the file is the successor's.
   */
  public async writePid(paths: BayPathSet, pid = process.pid): Promise<void> {
    await mkdir(dirname(paths.pidFile), { recursive: true });
    await writeFile(paths.pidFile, `${pid}\n`);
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
