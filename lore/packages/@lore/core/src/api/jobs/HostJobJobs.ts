import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";

import { HostJobService } from "../services/HostJobService.ts";
import { MachineCommandService } from "../services/MachineCommandService.ts";

/**
 * The host job queue's quarter-hour pass (#Q3984): a host with a queued job
 * and nothing running is dispatched, so a lost ack never strands a queue.
 * A daily pass at 3 a.m. clears old jobs' rendered prompts.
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
   * The shared queue's minute (#E274): a job a machine took from it and has
   * not picked up while its link has been closed a minute goes back to it,
   * and every waiting job is offered, so an Auto machine gone offline
   * leaves room to a Spare one.
   */
  public readonly tendSharedQueue = $job({
    name: "hosts.shared-queue",
    description:
      "Sends back to the shared queue the jobs a machine took and never picked up while offline for a minute, then offers every waiting job to the machines that may take it.",
    cron: "* * * * *",
    timeout: [60, "seconds"],
    handler: async () => {
      const returned = await this.jobs.tendShared();
      if (returned > 0) {
        this.log.info("Jobs returned to the shared queue", { returned });
      }
    },
  });

  /**
   * Daily pass: clears the rendered prompt of jobs that ended more than
   * 90 days ago (#Q4930, #Q5329). Not in the quarter-hour sweep: `host_jobs`
   * has no `(status, endedAt)` index, and once a day is enough.
   */
  public readonly prunePrompts = $job({
    name: "hosts.prune-prompts",
    description:
      "Clears the rendered prompt of host jobs that ended more than 90 days ago; every other field stays.",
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
