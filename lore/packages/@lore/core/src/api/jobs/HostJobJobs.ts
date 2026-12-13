import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";

import { HostJobService } from "../services/HostJobService.ts";
import { MachineCommandService } from "../services/MachineCommandService.ts";

/**
 * The host job queue's quarter-hour pass (#Q3984): a host with a queued job
 * and nothing running is dispatched, so a lost ack never strands a queue.
 * On the cadence the command sweep already uses: a shared cron trigger is
 * free on Cloudflare, a new one is not. A daily pass, on the shared 3 a.m.
 * cron, clears old jobs' rendered prompts.
 */
export class HostJobJobs {
  protected readonly log = $logger();
  protected readonly jobs = $inject(HostJobService);
  protected readonly commands = $inject(MachineCommandService);

  public readonly sweepHostJobs = $job({
    name: "hosts.sweep-jobs",
    description:
      "Fails the machine commands past their time, then dispatches every machine's next queued job, so a lost ack never strands a queue.",
    cron: "*/15 * * * *",
    timeout: [60, "seconds"],
    handler: async () => {
      // Commands past their time first: a job whose ack was lost ends, and
      // frees its lane for the dispatch that follows.
      await this.commands.sweep();
      await this.jobs.sweep();
    },
  });

  /**
   * Daily, on a cron the Worker already has: clears the rendered prompt of
   * jobs that ended more than 14 days ago (#Q4930), which grew `host_jobs`
   * by 15 to 20 MB a month. Not in the quarter-hour sweep: `host_jobs` has no
   * `(status, endedAt)` index, and once a day is enough.
   */
  public readonly prunePrompts = $job({
    name: "hosts.prune-prompts",
    description:
      "Clears the rendered prompt of host jobs that ended more than 14 days ago; every other field stays.",
    cron: "0 3 * * *",
    timeout: [2, "minutes"],
    handler: async () => {
      const cleared = await this.jobs.prunePrompts();
      if (cleared > 0) {
        this.log.info("host job prompts cleared", { cleared });
      }
    },
  });
}
