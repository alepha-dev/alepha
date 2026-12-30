import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

import { $env, $inject, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { ControlClient } from "../control/ControlClient.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { InstallLayout } from "./InstallLayout.ts";

/** An install's version and its Bun. */
export interface VersionPair {
  version: string;
  bun: string;
}

export type WatchOutcome = "serves" | "rolled-back" | "superseded";

/**
 * The rollback of an upgrade by restart, macOS's (#Q6585).
 *
 * Under launchd nothing overlaps: the links move and the agent restarts, so
 * no old Bay is left to see that the new one never came up, and `KeepAlive`
 * starts a version that crashes again and again. This is what sees it: a
 * process of its own, which the outgoing Bay starts just before the restart
 * ({@link start}), on its own version and Bun by their full paths, never
 * through the links the upgrade moves. It leads a session of its own, since
 * launchd kills the agent's process group.
 *
 * It waits ({@link run}) for the new version to answer on the control socket
 * from one process for {@link steadyMillis}: a Bay whose later parts fail to
 * start answers for a moment too. Otherwise it moves both links back and
 * restarts the agent. The Bay that comes back finds the upgrade in
 * `state.json` and reports it failed.
 */
export class RestartWatch {
  /** The hidden command {@link start} runs. */
  public static readonly COMMAND = "upgrade-watch";

  /** How long the new version has to serve, once the old one has left. */
  public static readonly READY_TIMEOUT_MILLIS = 60_000;
  /** How long the old one has to leave: launchd kills it after 20 s. */
  public static readonly LEAVE_TIMEOUT_MILLIS = 60_000;

  /** How long one process has to answer before it counts as serving. */
  public steadyMillis = 5_000;
  public pollMillis = 500;

  protected readonly log = $logger();
  protected readonly layout = $inject(InstallLayout);
  protected readonly control = $inject(ControlClient);
  protected readonly services = $inject(ServiceManager);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly env = $env(
    z.object({
      BAY_HANDOFF_TIMEOUT_MS: z.text().optional(),
    }),
  );

  /**
   * Start the watch, detached. Answers how to call it off, for a restart
   * that did not happen; undefined when it could not start, and then the
   * upgrade must not go on.
   */
  public start(
    paths: BayPathSet,
    from: VersionPair,
    to: VersionPair,
  ): (() => void) | undefined {
    const install = this.layout.resolve(paths.mode);
    const bun = this.layout.bunBinary(install, from.bun);
    const entry = this.layout.entry(
      this.layout.versionDir(install, from.version),
    );
    if (!existsSync(bun) || !existsSync(entry)) return undefined;
    const child = spawn(
      bun,
      [
        entry,
        RestartWatch.COMMAND,
        ...(paths.mode === "user" ? ["--user"] : []),
        "--from",
        from.version,
        "--from-bun",
        from.bun,
        "--to",
        to.version,
      ],
      { detached: true, stdio: "inherit", env: process.env },
    );
    child.on("error", (error) =>
      this.log.warn("The upgrade's watch could not be started", { error }),
    );
    child.unref();
    if (child.pid === undefined) return undefined;
    return () => void child.kill("SIGKILL");
  }

  public async run(
    paths: BayPathSet,
    from: VersionPair,
    to: string,
  ): Promise<WatchOutcome> {
    if (await this.serves(paths, to)) {
      this.log.info(`Bay ${to} serves`);
      return "serves";
    }
    const install = this.layout.resolve(paths.mode);
    // Another upgrade, or a person, moved on meanwhile: not this one's to undo.
    if ((await this.layout.active(install)) !== to) return "superseded";

    this.log.error(
      `Bay ${to} does not serve after its restart: going back to ${from.version}`,
    );
    await this.layout.activate(install, from.version, from.bun);
    const restart = this.services.command("restart", paths.mode);
    for (let attempt = 1; restart && attempt <= 3; attempt += 1) {
      try {
        await this.services.run(restart);
        break;
      } catch (error) {
        // KeepAlive starts the version the links name anyway, later.
        this.log.warn("Could not restart Bay after going back", { error });
        await Bun.sleep(1_000);
      }
    }
    return "rolled-back";
  }

  protected async serves(paths: BayPathSet, to: string): Promise<boolean> {
    const timeout = this.timeout();
    const started = this.dateTime.nowMillis();
    let deadline = started + timeout;
    let steady: { pid: number; since: number } | undefined;
    while (this.dateTime.nowMillis() < deadline) {
      const answer = await this.status(paths.socket);
      const now = this.dateTime.nowMillis();
      if (answer?.version === to) {
        if (steady?.pid !== answer.pid) {
          steady = { pid: answer.pid, since: now };
        }
        if (now - steady.since >= this.steadyMillis) return true;
      } else {
        steady = undefined;
        if (answer) {
          // The old one, still stopping: the new one's time has not begun.
          deadline = Math.min(
            now + timeout,
            started + RestartWatch.LEAVE_TIMEOUT_MILLIS + timeout,
          );
        }
      }
      await Bun.sleep(this.pollMillis);
    }
    return false;
  }

  protected timeout(): number {
    const raw = Number(this.env.BAY_HANDOFF_TIMEOUT_MS);
    return Number.isFinite(raw) && raw > 0
      ? raw
      : RestartWatch.READY_TIMEOUT_MILLIS;
  }

  protected async status(
    socket: string,
  ): Promise<{ version: string; pid: number } | undefined> {
    try {
      return await this.control.request<{ version: string; pid: number }>(
        socket,
        "GET",
        "/v1/status",
        undefined,
        2_000,
      );
    } catch {
      return undefined;
    }
  }
}
