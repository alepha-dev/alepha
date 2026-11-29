/**
 * A job status `--status` filters on, in `lore host jobs` and `lore job list`.
 */
export type LoreJobStatusFilter =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed_out";

/**
 * The words of a job list's statuses.
 */
export class LoreJobStatus {
  /**
   * What an empty job list says (#Q4591). With a status filter it names the
   * status: "no job has run" is false of a machine with hundreds of past
   * jobs and none running. `where` is `on this host` or `in this project`.
   */
  public empty(status: LoreJobStatusFilter | undefined, where: string): string {
    switch (status) {
      case undefined:
        return `No job has run ${where}.`;
      case "queued":
        return `No job is queued ${where}.`;
      case "running":
        return `No job is running ${where}.`;
      case "succeeded":
        return `No job has succeeded ${where}.`;
      case "failed":
        return `No job has failed ${where}.`;
      case "cancelled":
        return `No job was cancelled ${where}.`;
      case "timed_out":
        return `No job has timed out ${where}.`;
    }
  }
}
