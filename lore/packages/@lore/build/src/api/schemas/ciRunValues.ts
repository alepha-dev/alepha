/**
 * Enumerated event and status values for Lore CI runs and jobs (#E231, #Q5507).
 */
export const CI_RUN_EVENTS = [
  "pull_request",
  "push",
  "tag",
  "dispatch",
  "child",
] as const;

export type CiRunEvent = (typeof CI_RUN_EVENTS)[number];

export const CI_RUN_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const;

export type CiRunStatus = (typeof CI_RUN_STATUSES)[number];

export const CI_RUN_TERMINAL: readonly CiRunStatus[] = [
  "succeeded",
  "failed",
  "cancelled",
];

export const CI_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "timed_out",
  "cancelled",
  "skipped",
] as const;

export type CiJobStatus = (typeof CI_JOB_STATUSES)[number];

export const CI_JOB_TERMINAL: readonly CiJobStatus[] = [
  "succeeded",
  "failed",
  "timed_out",
  "cancelled",
  "skipped",
];
