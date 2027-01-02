import { spawn } from "node:child_process";

import { AlephaError, $env, $hook, $inject, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { StateStore } from "../config/StateStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { ControlRefusal, ControlServer } from "../control/ControlServer.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { Ledger } from "../daemon/Ledger.ts";

/**
 * The no-drop handoff from a running Bay to its successor, both sides.
 *
 * **Old side** ({@link handOver}): freeze the ledger (nothing new may start)
 * and `state.json` (the successor reads it at boot; nothing written after
 * that may be lost), then start the successor detached, with
 * `BAY_HANDOFF_FROM=<this pid>`. Wait for it to say it is ready, at most
 * {@link READY_TIMEOUT_MILLIS}. Ready: the caller moves the symlinks and
 * stops this daemon, whose parts drain. Not ready (it exited, or the time ran
 * out): it is killed, the PID file is this process's again, the freezes are
 * lifted, and this Bay carries on as if nothing was asked. That is the whole
 * rollback: a Bay that never got ready never served.
 *
 * **New side** ({@link takeOver}, run by the daemon once its `overlap` parts
 * serve, a `reusePort` listener among them): write the PID file, tell the
 * predecessor over its control socket, and wait for it to exit. Then the
 * state thaws and the other parts (the control socket, the Lore link) start.
 *
 * Under systemd the service unit carries `PIDFile=` (the installer writes
 * it), so when the old main process exits systemd reads the successor's PID
 * from the file instead of restarting the service.
 */
export class Handoff {
  public static readonly READY_TIMEOUT_MILLIS = 60_000;

  /** How long the predecessor may take to drain and exit. */
  public static readonly EXIT_TIMEOUT_MILLIS = 90_000;

  public static readonly FROM_ENV = "BAY_HANDOFF_FROM";

  protected readonly log = $logger();
  protected readonly daemon = $inject(BayDaemon);
  protected readonly state = $inject(StateStore);
  protected readonly ledger = $inject(Ledger);
  protected readonly control = $inject(ControlServer);
  protected readonly client = $inject(ControlClient);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly env = $env(
    z.object({
      BAY_HANDOFF_FROM: z.text().optional(),
      BAY_HANDOFF_TIMEOUT_MS: z.text().optional(),
    }),
  );
  protected waiting?: { pid: number; ready: () => void };

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.control.route("POST", "/v1/handoff/ready", ({ body }) => {
        const pid = (body as { pid?: unknown } | undefined)?.pid;
        if (!this.waiting || this.waiting.pid !== pid) {
          throw new ControlRefusal(
            { status: 409 },
            { message: "no handoff to this process is under way" },
          );
        }
        this.waiting.ready();
        return { ok: true };
      });
    },
  });

  /**
   * The predecessor's PID when this process was started by a handoff.
   */
  public predecessor(): number | undefined {
    const raw = this.env.BAY_HANDOFF_FROM;
    const pid = raw ? Number(raw) : Number.NaN;
    return Number.isInteger(pid) && pid > 1 ? pid : undefined;
  }

  public timeout(): number {
    const raw = Number(this.env.BAY_HANDOFF_TIMEOUT_MS);
    return Number.isFinite(raw) && raw > 0 ? raw : Handoff.READY_TIMEOUT_MILLIS;
  }

  /**
   * Start `command` as this Bay's successor and wait until it serves.
   * Resolves once it is ready; throws (having rolled back) otherwise.
   */
  public async handOver(paths: BayPathSet, command: string[]): Promise<void> {
    // The Upgrader froze it already, right after its check.
    if (!this.ledger.isFrozen) this.ledger.freeze();
    this.state.freeze();
    const [file, ...args] = command as [string, ...string[]];
    this.log.info(`Handing over to ${command.join(" ")}`);
    const child = spawn(file, args, {
      detached: true,
      stdio: "inherit",
      env: { ...process.env, [Handoff.FROM_ENV]: String(process.pid) },
    });
    child.unref();
    // A file that does not run has no pid, and its error comes as an event
    // after that is refused below: unheard, it would stop this Bay.
    child.on("error", (error) =>
      this.log.warn("The new Bay could not be started", { error }),
    );
    const pid = child.pid;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (pid === undefined) {
        throw new AlephaError("the new Bay did not start");
      }
      await new Promise<void>((resolve, reject) => {
        this.waiting = { pid, ready: resolve };
        child.once("exit", (code, signal) =>
          reject(
            new AlephaError(
              `the new Bay exited (${signal ?? `code ${code}`}) before it was ready`,
            ),
          ),
        );
        child.once("error", reject);
        timer = setTimeout(
          () =>
            reject(
              new AlephaError(
                `the new Bay was not ready within ${Math.round(this.timeout() / 1000)} s`,
              ),
            ),
          this.timeout(),
        );
      });
      this.log.info(`The new Bay (pid ${pid}) is ready: this one drains`);
    } catch (error) {
      if (pid !== undefined) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      // What the disk refuses here is logged: the caller is owed why the new
      // Bay did not start, and the stores have to open again (#Q6927).
      await this.daemon.writePid(paths).catch((cause) =>
        this.log.error("The PID file could not be written back", {
          pidFile: paths.pidFile,
          error: cause,
        }),
      );
      await this.state.thaw();
      this.ledger.unfreeze();
      throw error;
    } finally {
      clearTimeout(timer);
      this.waiting = undefined;
    }
  }

  /**
   * The successor's side: say ready, then wait for the predecessor to exit.
   */
  public async takeOver(paths: BayPathSet, from: number): Promise<void> {
    await this.client.request(paths.socket, "POST", "/v1/handoff/ready", {
      pid: process.pid,
    });
    const deadline = this.dateTime.nowMillis() + Handoff.EXIT_TIMEOUT_MILLIS;
    while (this.alive(from)) {
      if (this.dateTime.nowMillis() > deadline) {
        this.log.warn(
          `The previous Bay (pid ${from}) did not exit after draining: stopping it`,
        );
        try {
          process.kill(from, "SIGKILL");
        } catch {
          // Gone in between.
        }
        break;
      }
      await Bun.sleep(100);
    }
    await this.state.thaw();
  }

  protected alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM: it exists, under another user.
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  }
}
