import { type Infer, z } from "alepha";

import {
  machineRunningVersionSchema,
  machineVersionSchema,
} from "./machineVersionSchema.ts";

/**
 * What a machine says when its link opens, and again after every reconnect.
 */
export const machineHelloFrameSchema = z.object({
  type: z.literal("hello"),
  version: machineRunningVersionSchema,
  platform: z.string().max(32),
  arch: z.string().max(32),
  modules: z.array(z.string().max(32)).max(16),
  /** The revision of the remote config the machine runs, 0 when none. */
  configRevision: z.integer().min(0),
  /**
   * What the machine's `config.json` holds, as written: without its own
   * `lore` section, the keys that are facts of the host (`runners:user`,
   * `runners:path`, `runners:workDir`) and any secret. Lore takes it as its
   * copy while the two agree on `configRevision`, so a later push from Lore
   * starts from what the machine has rather than from nothing. Sent again
   * after every local change (`bay set`). Absent from a Bay older than it.
   */
  config: z.record(z.string(), z.any()).optional(),
});

/**
 * Where a command stands on the machine. `running` may repeat with a new
 * `step`; `done` and `failed` are terminal, and a terminal ack for an id the
 * machine already settled is sent again rather than dropped.
 */
export const machineAckFrameSchema = z.object({
  type: z.literal("ack"),
  id: z.uuid(),
  status: z.enum(["running", "done", "failed"]),
  step: z.string().max(32).optional(),
  reason: z.string().max(2000).optional(),
  /**
   * What ended a `job-run`, beside its reason (#Q5280): `memory` when the
   * kernel killed the job's cgroup over `runners:memoryMax`. Absent from a
   * Bay older than it, and from any other end.
   */
  killedBy: z.enum(["memory"]).optional(),
  /**
   * Resolved source commit SHA reported on a `running` ack once Bay finishes
   * preparing a job's workspace (#E223, #Q5416). Absent from an older Bay.
   */
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  /**
   * Resolved source branch or ref name reported alongside `commit` on a
   * `running` ack (#E223, #Q5416). Absent from an older Bay.
   */
  ref: z.string().max(200).optional(),
});

/**
 * Something that happened on the machine. `id` is the machine's own, so the
 * replay of a spooled event after a reconnect is recorded once.
 */
export const machineEventFrameSchema = z.object({
  type: z.literal("event"),
  id: z.string().min(1).max(64),
  kind: z.string().min(1).max(64),
  at: z.string().max(40),
  data: z.record(z.string(), z.any()).optional(),
});

/**
 * The machine's gauges, every `metrics:interval`.
 */
export const machineStatsFrameSchema = z.object({
  type: z.literal("stats"),
  at: z.string().max(40),
  gauges: z.record(z.string().max(64), z.number()),
});

/**
 * What the machine runs, whole, after any change.
 */
export const machineInventoryFrameSchema = z.object({
  type: z.literal("inventory"),
  at: z.string().max(40),
  data: z.record(z.string(), z.any()),
});

/**
 * The answer to a `config` frame: the revision applied, or why not.
 */
export const machineConfigAckFrameSchema = z.object({
  type: z.literal("config-ack"),
  revision: z.integer().min(1),
  status: z.enum(["applied", "refused"]),
  reason: z.string().max(2000).optional(),
});

/**
 * A slice of a running job's output. `id` is the `job-run` command's id,
 * `stream` is `stdout` or `stderr`, and `offset` is where `data` starts in
 * that stream, in bytes from the job's first: after a reconnect the machine
 * sends again from a little before where it stopped, and only the bytes past
 * what is held count. `truncated` is set once, on the first frame past the
 * job's spool cap; from there each stream's latest part comes with `head`,
 * where its spooled part ends.
 */
export const machineLogFrameSchema = z.object({
  type: z.literal("log"),
  id: z.uuid(),
  stream: z.enum(["stdout", "stderr"]),
  offset: z.integer().min(0),
  data: z.string().max(64 * 1024),
  truncated: z.boolean().optional(),
  head: z.integer().min(0).optional(),
});

export type MachineLogFrame = Infer<typeof machineLogFrameSchema>;

/**
 * Every frame a machine sends over `/ws/machines`.
 */
export const machineClientFrameSchema = z.union([
  machineHelloFrameSchema,
  machineAckFrameSchema,
  machineEventFrameSchema,
  machineStatsFrameSchema,
  machineInventoryFrameSchema,
  machineConfigAckFrameSchema,
  machineLogFrameSchema,
]);

export type MachineClientFrame = Infer<typeof machineClientFrameSchema>;

/**
 * Lore's answer to `hello`.
 */
export const machineWelcomeFrameSchema = z.object({
  type: z.literal("welcome"),
  machineId: z.uuid(),
});

/**
 * One command. The id is the contract: a redelivered command carries the
 * same id, and the machine runs it once.
 */
export const machineCommandFrameSchema = z.object({
  type: z.literal("command"),
  id: z.uuid(),
  kind: z.string().min(1).max(32),
  payload: z.record(z.string(), z.any()),
});

export type MachineCommandFrame = Infer<typeof machineCommandFrameSchema>;

/**
 * The configuration Lore holds for this machine, whole: the machine writes
 * it into its `config.json` in one rename and answers `config-ack`. Keys the
 * machine owns locally (`lore`) are never in it.
 */
export const machineConfigFrameSchema = z.object({
  type: z.literal("config"),
  revision: z.integer().min(1),
  config: z.record(z.string(), z.any()),
});

export type MachineConfigFrame = Infer<typeof machineConfigFrameSchema>;

/**
 * Every frame Lore sends over `/ws/machines`.
 */
export const machineServerFrameSchema = z.union([
  machineWelcomeFrameSchema,
  machineCommandFrameSchema,
  machineConfigFrameSchema,
]);

export type MachineServerFrame = Infer<typeof machineServerFrameSchema>;

/**
 * The payload of an `upgrade` command: one exact version, never a range, so
 * what a machine installs is what Lore asked for.
 */
export const machineUpgradePayloadSchema = z.object({
  version: machineVersionSchema,
  /**
   * Refuse, rather than upgrade, while any job of any lane runs: set on an
   * upgrade nobody asked for (#Q6578). Without it an upgrade stops the read
   * and chat jobs still running.
   */
  onlyIdle: z.boolean().optional(),
});

export type MachineUpgradePayload = Infer<typeof machineUpgradePayloadSchema>;

export type MachineAckFrame = Infer<typeof machineAckFrameSchema>;
export type MachineHelloFrame = Infer<typeof machineHelloFrameSchema>;
export type MachineEventFrame = Infer<typeof machineEventFrameSchema>;
export type MachineStatsFrame = Infer<typeof machineStatsFrameSchema>;
export type MachineInventoryFrame = Infer<typeof machineInventoryFrameSchema>;
export type MachineConfigAckFrame = Infer<typeof machineConfigAckFrameSchema>;

/**
 * One step's summary in a `kind: "ci"` job outcome (#Q5505).
 */
export const machineJobCiStepSchema = z.object({
  index: z.integer().min(0),
  name: z.string().max(200),
  status: z.enum([
    "pending",
    "running",
    "succeeded",
    "failed",
    "timed_out",
    "cancelled",
    "skipped",
  ]),
  exitCode: z.integer().optional(),
  startedAt: z.string().max(40).optional(),
  endedAt: z.string().max(40).optional(),
  durationMs: z.integer().min(0).optional(),
});

export type MachineJobCiStep = Infer<typeof machineJobCiStepSchema>;

/**
 * How a `job-run` ended, uploaded as the command's answer (one multipart
 * file, at most 1 MB) before its terminal ack, which stays `done` or
 * `failed`. `status` tells a timeout and a cancel apart; `result` is the
 * agent's final reply, `commit` what its source resolved, `warning` a write
 * worktree kept with work not pushed.
 */
export const machineJobOutcomeSchema = z.object({
  status: z.enum(["done", "failed", "timed_out", "cancelled"]),
  step: z.string().max(32).optional(),
  reason: z.string().max(2000).optional(),
  /** `memory` when the kernel killed the job over its cap (#Q5280). */
  killedBy: z.enum(["memory"]).optional(),
  exitCode: z.integer().optional(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  warning: z.string().max(2000).optional(),
  result: z
    .string()
    .max(512 * 1024)
    .optional(),
  resultTruncated: z.boolean().optional(),
  /** Per-step outcomes for a `kind: "ci"` job (#Q5505). */
  ciSteps: z.array(machineJobCiStepSchema).max(64).optional(),
  /**
   * What the run cost, as its agent said (#Q4293). `inputTokens` counts the
   * cache's reads and writes; `cacheReadTokens` and `cacheWriteTokens` say
   * how much of it they were, `models` splits it per model (Claude's
   * `modelUsage`, fresh input apart), `agent` is the adapter that ran and
   * `accountEnv` the variable its account signed in with (#Q5135), and
   * `timeline` a Claude job's usage per model and minute, from its
   * transcript (#Q5165). An older
   * Bay sends none of these.
   */
  totals: z
    .object({
      turns: z.integer().optional(),
      inputTokens: z.integer().optional(),
      outputTokens: z.integer().optional(),
      cacheReadTokens: z.integer().optional(),
      cacheWriteTokens: z.integer().optional(),
      costUsd: z.number().optional(),
      models: z
        .array(
          z.object({
            model: z.string().max(128),
            inputTokens: z.integer().optional(),
            outputTokens: z.integer().optional(),
            cacheReadTokens: z.integer().optional(),
            cacheWriteTokens: z.integer().optional(),
            costUsd: z.number().optional(),
          }),
        )
        .max(16)
        .optional(),
      agent: z.string().max(32).optional(),
      accountEnv: z.string().max(64).optional(),
      timeline: z
        .array(
          z.object({
            at: z.string().max(40),
            model: z.string().max(128).optional(),
            inputTokens: z.integer(),
            outputTokens: z.integer(),
            cacheReadTokens: z.integer(),
            cacheWriteTokens: z.integer(),
          }),
        )
        .max(720)
        .optional(),
    })
    .optional(),
});

export type MachineJobOutcome = Infer<typeof machineJobOutcomeSchema>;

/** The payload of a `job-cancel`: the `job-run` it stops. */
export const machineJobCancelPayloadSchema = z.object({
  jobCommandId: z.uuid(),
});

/** The payload of a `job-message`: one more user message to a running job. */
export const machineJobMessagePayloadSchema = z.object({
  jobCommandId: z.uuid(),
  message: z
    .string()
    .min(1)
    .max(32 * 1024),
});

/**
 * The payload of a `job-workspace-remove`: one workspace, or every one of a
 * project when `workspace` is left out.
 */
export const machineJobWorkspaceRemovePayloadSchema = z.object({
  project: z.string().min(1).max(63),
  workspace: z.string().min(1).max(63).optional(),
});

/**
 * The app commands' payloads (Bay's `apps` module). An instance is named
 * `<project>-<app>` in `environment`, or `<app>` with no project: one path
 * segment on the machine, so two projects' `api` never meet.
 */
const appName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);

/** A compose service's name, as a stack file may spell it. */
const serviceName = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9_.-]{0,98}[a-z0-9])?$/);

/**
 * An app, or a stack's member `<stack>.<service>`: what the stack verbs
 * (`logs`, `start`, `stop`, `restart`) name a service by.
 */
const appOrMember = z
  .string()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9_.-]{0,98}[a-z0-9])?)?$/,
  );

export const machineAppPayloadSchema = z.object({
  app: appOrMember,
  environment: appName,
  project: appName.optional(),
  /** A deploy into a stack's app service: the member `<stack>.<service>`. */
  stack: appName.optional(),
  service: serviceName.optional(),
  /** The Lore copy a member deploy is for. */
  instanceId: z.uuid().optional(),
});

export type MachineAppPayload = Infer<typeof machineAppPayloadSchema>;

/**
 * `deploy`: the artifact is pulled through `machineArtifact` and checked
 * against `sha256`; the secret set and the APP_SECRET through their own
 * endpoints, never in the frame.
 */
export const machineAppDeployPayloadSchema = machineAppPayloadSchema.extend({
  artifact: z.object({
    id: z.union([z.string().max(64), z.integer()]),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  runtime: z.enum(["node", "bun", "static"]).optional(),
  domains: z.array(z.string().min(1).max(253)).max(20).optional(),
  /** The backup policy the app declares: Bay's `app` layer, checked there. */
  backupPolicy: z.record(z.string(), z.any()).optional(),
  /** How many replicas it runs from this deploy on; absent, the count it ran at. */
  replicas: z.integer().min(1).max(32).optional(),
});

export type MachineAppDeployPayload = Infer<
  typeof machineAppDeployPayloadSchema
>;

export const machineAppLogsPayloadSchema = machineAppPayloadSchema.extend({
  lines: z.integer().min(1).max(2000).optional(),
  /** The host queue's spelling of `lines`, which the stack console sends. */
  logs: z
    .object({
      lines: z.integer().min(1).max(2000).optional(),
      /** One replica's lines, by its index; absent, every replica's. */
      replica: z.integer().min(1).max(32).optional(),
      /** Only the lines of the tail matching this regular expression. */
      grep: z.string().max(500).optional(),
      /** Only the lines of the tail from the last this many seconds. */
      sinceSeconds: z.integer().min(0).optional(),
    })
    .optional(),
});

/** `scale`: run the app at `replicas` containers, live. */
export const machineAppScalePayloadSchema = machineAppPayloadSchema.extend({
  replicas: z.integer().min(1).max(32),
});

export type MachineAppScalePayload = Infer<typeof machineAppScalePayloadSchema>;

/** `backup`: one backup now, optionally tagged. */
export const machineAppBackupPayloadSchema = machineAppPayloadSchema.extend({
  tag: z.string().max(40).optional(),
});

/**
 * `restore`: a backup put back in place of the live databases, by key or
 * the newest at or before `at`. A dry run downloads and checks it and
 * changes nothing; a real one says why.
 */
export const machineAppRestorePayloadSchema = machineAppPayloadSchema.extend({
  key: z.string().max(300).optional(),
  at: z.string().max(40).optional(),
  dryRun: z.boolean().optional(),
  withKey: z.boolean().optional(),
  reason: z.string().max(500).optional(),
});

/** `backup-policy`: the operator layer of an app's backup policy; null clears it. */
export const machineAppBackupPolicyPayloadSchema =
  machineAppPayloadSchema.extend({
    policy: z.record(z.string(), z.any()).nullable(),
  });

/**
 * `stack-deploy`: a stack environment's revision. The bundle is pulled
 * through `machineArtifact` and checked against `sha256`, its variables
 * through `machineSecrets`, its registry logins through
 * `machineRegistries`; what the deploy did goes back through
 * `machineOutcome`. A bundle Bay already holds as a revision is that
 * revision again, with the image digests it recorded: a rollback.
 */
export const machineStackDeployPayloadSchema = z.object({
  app: z.literal("").optional(),
  environment: appName,
  project: appName.optional(),
  stack: appName,
  artifact: z.object({
    id: z.union([z.string().max(64), z.integer()]),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.integer().optional(),
  }),
  /** Full-domain routes. Present (even empty) replaces the environment's. */
  routes: z
    .array(
      z.object({
        service: serviceName,
        domain: z.string().min(1).max(253),
      }),
    )
    .max(200)
    .optional(),
  /** What route labels resolve against. */
  baseDomain: z.string().max(253).optional(),
});

export type MachineStackDeployPayload = Infer<
  typeof machineStackDeployPayloadSchema
>;

/**
 * `stack-remove`: a stack environment taken down and forgotten. Its
 * volumes and variables stay: there is no purge on the wire.
 */
export const machineStackRemovePayloadSchema = z.object({
  app: z.literal("").optional(),
  environment: appName,
  stack: appName,
});

/**
 * What an app command did, uploaded as `outcome.json` through
 * `machineResult` before its ack: the release now serving, the one it
 * rolled back to, the URL, and a warning to show whoever deployed.
 */
export const machineAppOutcomeSchema = z.object({
  status: z.enum(["done", "failed"]),
  reason: z.string().max(2000).optional(),
  release: z.string().max(64).optional(),
  previous: z.string().max(64).optional(),
  rolledBackTo: z.string().max(64).optional(),
  running: z.boolean().optional(),
  url: z.string().max(300).optional(),
  warning: z.string().max(2000).optional(),
  appSecretSource: z.string().max(16).optional(),
  image: z.string().max(300).optional(),
  logs: z
    .array(
      z.object({
        stream: z.enum(["stdout", "stderr"]),
        text: z.string().max(8192),
      }),
    )
    .max(2000)
    .optional(),
  /** How many of the oldest `logs` lines were dropped to fit 1 MiB. */
  truncated: z.integer().min(0).optional(),
  /** What a `scale` changed: the replica count before and after. */
  scale: z
    .object({
      from: z.integer().min(0).max(32),
      to: z.integer().min(1).max(32),
    })
    .optional(),
  /** What a backup verb reports: the backup taken, the list, the restore. */
  backup: z.record(z.string(), z.any()).optional(),
});

export type MachineAppOutcome = Infer<typeof machineAppOutcomeSchema>;
