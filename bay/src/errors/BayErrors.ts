import { $error, z } from "alepha";
import { CommandError } from "alepha/command";

/**
 * A refusal a control route answers with its status and message, rather
 * than a 500.
 */
export const ControlRefusal = $error({
  name: "BAY_CONTROL_REFUSAL",
  schema: z.object({ status: z.number() }),
  default: { status: 400 },
  message: "Control request refused",
});
export type ControlRefusal = InstanceType<typeof ControlRefusal>;

/** A backup or restore refused with HTTP 412 Precondition Failed. */
export const BackupRefused = ControlRefusal.extend({
  name: "BAY_BACKUP_REFUSED",
  default: { status: 412 },
  message: "Backup refused",
});
export type BackupRefused = InstanceType<typeof BackupRefused>;

/**
 * Refused with HTTP 503 because a deploy, backup, restore, write job, or
 * upgrade freeze is currently in progress.
 */
export const LedgerBusy = ControlRefusal.extend({
  name: "BAY_LEDGER_BUSY",
  default: { status: 503 },
  message: "Bay is busy",
});
export type LedgerBusy = InstanceType<typeof LedgerBusy>;

/**
 * Refused with HTTP 503 because this Bay is leaving, for a new version or a
 * restart, and nothing of the request was done: the one refusal that is safe
 * to send again, and worth it, since a Bay is back within a minute or so
 * (#Q6586). The control socket answers its name as `code`.
 */
export const BayLeaving = LedgerBusy.extend({
  name: "BAY_LEAVING",
  default: { status: 503 },
  message: "Bay is leaving",
});
export type BayLeaving = InstanceType<typeof BayLeaving>;

/**
 * Control socket client error surfaced to CLI users. `code` is the refusal's
 * own when it has one (`BAY_LEAVING`), or `BAY_UNREACHABLE`: no Bay answers.
 */
export const ControlError = CommandError.extend({
  name: "BAY_CONTROL_ERROR",
  schema: z.object({ status: z.number(), code: z.string().optional() }),
  default: { status: 500 },
  message: "Control request failed",
});
export type ControlError = InstanceType<typeof ControlError>;

/** Docker Engine API returned a non-2xx response. */
export const DockerError = $error({
  name: "BAY_DOCKER_ERROR",
  schema: z.object({ status: z.number(), detail: z.string() }),
  message: (data) => `docker: ${data.status} ${data.detail}`,
});
export type DockerError = InstanceType<typeof DockerError>;

/** A deploy that did not land, and what it left serving. */
export const DeployFailure = $error({
  name: "BAY_DEPLOY_FAILURE",
  schema: z.object({
    release: z.string().optional(),
    rolledBackTo: z.string().optional(),
    running: z.boolean().optional(),
  }),
  default: {},
  message: "Deploy failed",
});
export type DeployFailure = InstanceType<typeof DeployFailure>;

/** Restore failed and could not roll back the previous database files. */
export const NotRolledBackError = $error({
  name: "BAY_NOT_ROLLED_BACK",
  message: "Restore failed and could not roll back",
});
export type NotRolledBackError = InstanceType<typeof NotRolledBackError>;

/** Agent job input stream already closed. */
export const JobInputClosed = $error({
  name: "BAY_JOB_INPUT_CLOSED",
  message:
    "the job is finishing: its agent has ended its last turn and reads no more messages",
});
export type JobInputClosed = InstanceType<typeof JobInputClosed>;

/** Agent CLI does not accept live messages. */
export const JobInputNone = $error({
  name: "BAY_JOB_INPUT_NONE",
  message: "this job takes no messages: its agent CLI reads none while it runs",
});
export type JobInputNone = InstanceType<typeof JobInputNone>;

/** Agent job produced no output past its idle timeout and poke window. */
export const IdleError = $error({
  name: "BAY_JOB_IDLE",
  message: "Job went idle",
});
export type IdleError = InstanceType<typeof IdleError>;

/** Workspace slot is already held by another running job. */
export const BusyError = $error({
  name: "BAY_WORKSPACE_BUSY",
  message: "Workspace is busy",
});
export type BusyError = InstanceType<typeof BusyError>;

/** Job specification from Lore failed validation. */
export const JobSpecError = $error({
  name: "BAY_JOB_SPEC",
  message: "Invalid job specification",
});
export type JobSpecError = InstanceType<typeof JobSpecError>;

/** Compose file rejected by Bay's security/isolation checks. */
export const ComposeRefusal = $error({
  name: "BAY_COMPOSE_REFUSAL",
  message: "Compose file refused",
});
export type ComposeRefusal = InstanceType<typeof ComposeRefusal>;

/** `x-lore` extension block failed validation. */
export const XLoreError = $error({
  name: "BAY_XLORE",
  message: "Invalid x-lore configuration",
});
export type XLoreError = InstanceType<typeof XLoreError>;
