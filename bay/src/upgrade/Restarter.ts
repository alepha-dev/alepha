import { AlephaError, $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { StateStore } from "../config/StateStore.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { Ledger } from "../daemon/Ledger.ts";
import { MachineLink } from "../link/MachineLink.ts";
import { Runners } from "../runners/Runners.ts";

/** The step a restart's `running` ack names. */
export const STEP_RESTARTING = "restarting";

/** Why a `job-run` sent while this Bay restarts is refused (#Q5290). */
export const RESTARTING_REASON =
  "this bay is restarting: it takes no new job until it is back";

/**
 * `bay-restart` (#Q5284): Bay restarts itself through its supervisor, so a
 * tool installed since, or a config edited by hand, is read again.
 *
 * Refused while a job, a deploy or a backup runs: a stop kills every job
 * (`Runners.stop`), and from the ack on no new job is taken (#Q5290).
 * Refused too where no supervisor runs this process, since nothing would
 * start it again. Otherwise it acknowledges `running`,
 * writes the restart down and asks the supervisor; the Bay that comes up in
 * the new process acknowledges `done` (`MachineLink.settleRestart`).
 */
export class Restarter {
  protected readonly log = $logger();
  protected readonly link = $inject(MachineLink);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly state = $inject(StateStore);
  protected readonly ledger = $inject(Ledger);
  protected readonly runners = $inject(Runners);
  protected readonly services = $inject(ServiceManager);
  protected readonly dateTime = $inject(DateTimeProvider);

  /** How long the ack has to leave before the supervisor stops this Bay. */
  public delayMillis = 200;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.link.handle("bay-restart", async (command, { ack }) => {
        const paths = this.daemon.pathSet;
        if (!paths) throw new AlephaError("Bay is not running");
        const jobs = this.runners.activeIds();
        if (jobs.length > 0) {
          throw new AlephaError(
            `Bay does not restart while ${jobs.length} job(s) run (${jobs.join(", ")}): a restart would kill them. Try again once they end`,
          );
        }
        const restart = this.services.supervised(paths.mode)
          ? this.services.selfRestart(paths.mode)
          : undefined;
        if (!restart) {
          throw new AlephaError(
            "No supervisor runs this Bay (no systemd unit or LaunchAgent started it), so nothing would start it again: restart it on the machine",
          );
        }
        // Freeze the ledger before acknowledging so no deploy, backup or write
        // job can start while the restart is in flight.
        this.ledger.freeze("restart");
        // From the check above to the stop, no job is taken (#Q5290): one
        // sent meanwhile is refused busy, and Lore queues it again.
        this.runners.close(RESTARTING_REASON);
        ack("running", { step: STEP_RESTARTING });
        try {
          await this.state.update((state) => {
            state.restart = {
              commandId: command.id,
              at: this.dateTime.nowISOString(),
              pid: process.pid,
            };
          });
        } catch (error) {
          this.runners.reopen(RESTARTING_REASON);
          this.ledger.unfreeze();
          throw error;
        }
        setTimeout(() => {
          void this.services.run(restart).catch(async (error) => {
            this.log.warn("The supervisor did not restart Bay", { error });
            this.runners.reopen(RESTARTING_REASON);
            this.ledger.unfreeze();
            await this.state.update((state) => {
              state.restart = undefined;
            });
            ack("failed", {
              reason:
                `${restart.cmd.join(" ")} failed: ${(error as Error).message}`.slice(
                  0,
                  2000,
                ),
            });
          });
        }, this.delayMillis);
        return "deferred";
      });
    },
  });
}
