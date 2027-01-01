/*
 * Browser-loadable: the job pages list these, and a web file may not load
 * the service that declares the port (#Q3984).
 */

/**
 * The kinds of one-shot job a host runs. `agent` is an agent CLI on a
 * prompt in a workspace; `ci` is a Lore CI pipeline job (#Q5505). The
 * capability check (`check`) went with #Q4636: an Agent host's status comes
 * from its inventory, and the migration deleted the check jobs that ran.
 */
export const HOST_JOB_KINDS = ["agent", "ci"] as const;

export type HostJobKind = (typeof HOST_JOB_KINDS)[number];

/**
 * `queued` (waiting for the host's one slot), `running`, then a terminal
 * status. `paused` is a job a provider's usage limit stopped, re-queued
 * after the limit's window.
 */
export const HOST_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
] as const;

export type HostJobStatus = (typeof HOST_JOB_STATUSES)[number];

/**
 * The `kind` of a job's status frame on the member feed (#Q4760): its data
 * is `{ projectId, hostId, jobId, status }`.
 */
export const HOST_JOB_CHANGED = "job.changed";

/**
 * The poll a job list keeps beside the member feed (#Q4760), for a frame
 * lost while the socket was up: every five minutes, never in a hidden tab.
 */
export const HOST_JOB_SAFETY_POLL_MS = 5 * 60_000;

export const HOST_JOB_TERMINAL: readonly HostJobStatus[] = [
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
];

/**
 * What the reason of a job its machine lost starts with (#Q5211).
 */
export const HOST_JOB_LOST_PREFIX = "lost:";

/**
 * Poke's preset, Wake up (#Q4456): what a member most often has to tell a
 * job that sits waiting on a watcher of its own. Sent in English whatever
 * the page's language: it is read by the agent, not by a person.
 */
export const HOST_JOB_WAKE_UP =
  "Check that your background watchers are still alive. Read the state you are waiting on directly instead of waiting for it, then carry on or finish.";
