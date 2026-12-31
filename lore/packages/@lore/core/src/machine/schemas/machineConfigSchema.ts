import { type Infer, z } from "alepha";

/**
 * A machine's configuration as Lore holds it and Bay runs it (#Q5299): the
 * `metrics`, `apps`, `runners` and `upgrade` sections of Bay's
 * `config.json`. Bay's own
 * schema is this one plus its `lore` section (the link and the machine's
 * bearer), which never leaves the machine, so it is not here.
 *
 * One schema for three readers: Bay validates `config.json` with it, Lore's
 * API validates what `configureMachine` and `patchMachineConfig` store, and
 * the machine console's Settings tab reads its defaults. A rule changed here
 * changes on all three.
 *
 * Every object is loose: a key a newer Bay wrote is kept, not refused, so a
 * rollback never breaks on it. A string that may be long (a token, a key) is
 * `z.string()`, not `z.text()`: `z.text()` stops at 255 characters, and a
 * Cloudflare tunnel token is longer.
 */

/**
 * A duration as `config.json` writes it: a number and a unit, `30s`, `1m`,
 * `30m`, `2h`, `1d`. Plain numbers are not accepted: `"interval": 60` reads
 * as seconds to one person and milliseconds to the next.
 */
export const DURATION_PATTERN = /^(\d+)(ms|s|m|h|d)$/;

const duration = z
  .string()
  .regex(DURATION_PATTERN, "a duration is a number and a unit: 30s, 1m, 2h");

export const metricsConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    interval: duration.default("1m"),
    /** systemd units to watch, reported when they fail or recover. */
    units: z.array(z.string()).default([]),
  })
  .loose();

export const ingressModeSchema = z.enum(["cloudflare", "caddy", "none"]);

const backupScheduleSchema = z.object({
  /** Five-field cron, in the machine's local time. */
  cron: z.string().optional(),
  /** A duration instead of a cron: `6h`. */
  every: z.string().optional(),
});

/**
 * A backup policy, as one layer states it. Every field is optional: a
 * layer says only what it changes, and the layers resolve in order,
 * built-in < global (`apps:backup`) < app (what the deploy declares) <
 * operator (`bay apps backup <app> --policy`), each field taking the last
 * layer that sets it.
 */
export const backupPolicySchema = z
  .object({
    enabled: z.boolean().optional(),
    schedule: backupScheduleSchema.optional(),
    /** A backup tagged `pre-deploy` before every deploy of a running app. */
    onDeploy: z.boolean().optional(),
    retention: z
      .object({
        keep: z.number().int().min(0).max(100000).optional(),
        hourly: z.number().int().min(0).max(100000).optional(),
        daily: z.number().int().min(0).max(100000).optional(),
        weekly: z.number().int().min(0).max(100000).optional(),
        monthly: z.number().int().min(0).max(100000).optional(),
        yearly: z.number().int().min(0).max(100000).optional(),
        maxAge: z.string().optional(),
        keepPreDeploy: z.number().int().min(0).max(1000).optional(),
        keepTagged: z.boolean().optional(),
        /** The timezone hours, days and weeks are counted in. */
        timezone: z.string().optional(),
      })
      .optional(),
    /** `lifecycle`: the bucket's own rules prune, Bay deletes nothing. */
    prune: z.enum(["bay", "lifecycle"]).optional(),
    /** How often a restore test runs on the newest backup, or `off`. */
    verify: z.string().optional(),
  })
  .strict();

export const appsConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    dataDir: z.string().optional(),
    /** Apps with no domain of their own answer on `<name>[-<env>].<baseDomain>`. */
    baseDomain: z.string().optional(),
    proxy: z
      .object({
        bind: z.string().default("127.0.0.1"),
        port: z.number().int().min(1).max(65535).default(8080),
      })
      .loose()
      .prefault({}),
    ingress: z
      .object({
        mode: ingressModeSchema.default("none"),
        cloudflare: z
          .object({
            tunnelToken: z.string().optional(),
            replicas: z.number().int().min(1).max(4).default(2),
          })
          .loose()
          .prefault({}),
        caddy: z
          .object({
            acmeEmail: z.email().optional(),
            acmeCa: z.url().optional(),
            httpPort: z.number().int().min(1).max(65535).default(80),
            httpsPort: z.number().int().min(1).max(65535).default(443),
          })
          .loose()
          .prefault({}),
      })
      .loose()
      .prefault({}),
    backup: z
      .object({
        enabled: z.boolean().default(false),
        target: z.enum(["s3", "dir"]).default("s3"),
        /** The folder of a `dir` target, on another disk than `dataDir`. */
        path: z.string().optional(),
        endpoint: z.url().optional(),
        bucket: z.string().optional(),
        prefix: z.string().default("apps"),
        region: z.string().default("auto"),
        accessKeyId: z.string().optional(),
        secretAccessKey: z.string().optional(),
        /**
         * Dedicated 64-character hex signing key for backup manifests. When
         * set, S3 targets sign and verify manifests with it instead of
         * deriving one from `secretAccessKey`, so the bucket key can rotate
         * without orphaning existing backups.
         */
        signingKey: z
          .string()
          .regex(/^[0-9a-f]{64}$/i, "a 64-character hex signing key")
          .optional(),
        /**
         * age public recipient for encrypted host configuration and secret
         * backups (`config.json`, `state.json`, apps' `.env`, stack
         * directories, `ingress/`): an X25519 one (`age1...`) or a
         * post-quantum hybrid one (`age1pq1...`, what `age-keygen` makes
         * since age 1.4). Public key only; never a secret.
         */
        hostRecipient: z
          .string()
          .regex(
            /^age1(?:pq1)?[023456789acdefghjklmnpqrstuvwxyz]{58,}$/,
            "an age public key as age-keygen prints it (age1pq1... or age1...): hardware and plugin keys (age1tag1..., age1yubikey1...) are not supported",
          )
          .optional(),
        schedule: z.string().default("0 3 * * *"),
        /**
         * The rest of the global backup policy (retention, onDeploy,
         * verify); `enabled` and `schedule` above win over its own.
         */
        policy: backupPolicySchema.optional(),
      })
      .loose()
      .prefault({}),
    /**
     * The bucket apps keep their uploads in once `bay apps storage migrate`
     * moved them there. Never the backup credentials: an app holding them
     * could delete every backup.
     */
    storage: z
      .object({
        endpoint: z.url().optional(),
        bucket: z.string().optional(),
        prefix: z.string().default("uploads"),
        region: z.string().default("auto"),
        accessKeyId: z.string().optional(),
        secretAccessKey: z.string().optional(),
      })
      .loose()
      .prefault({}),
  })
  .loose();

/**
 * What `runners:memoryMax` takes: `off`, a share of the host's memory from
 * `1%` to `100%`, or a size of 64 MB or more (`16G`, `512M`, a number of
 * bytes). Less would kill every job as it starts.
 */
export const MEMORY_MAX_PATTERN =
  /^(?:off|(?:100(?:\.0+)?|[1-9]\d?(?:\.\d+)?)%|\d+(?:\.\d+)?\s*[KMGT]?)$/i;

/** The smallest size `runners:memoryMax` takes, in bytes. */
export const MEMORY_MAX_FLOOR = 64 * 1024 * 1024;

const memoryMaxBytes = (value: string): number | undefined => {
  const size = /^(\d+(?:\.\d+)?)\s*([KMGT]?)$/i.exec(value.trim());
  if (!size) return undefined;
  const power = size[2] ? "KMGT".indexOf(size[2].toUpperCase()) + 1 : 0;
  return Number(size[1]) * 1024 ** power;
};

/** Whether `runners:memoryMax` takes this value. */
export const isMemoryMax = (value: string): boolean =>
  MEMORY_MAX_PATTERN.test(value) &&
  (memoryMaxBytes(value) ?? MEMORY_MAX_FLOOR) >= MEMORY_MAX_FLOOR;

export const runnersConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    /**
     * The unprivileged user agent jobs run as. Required when Bay runs as root:
     * a job never runs as uid 0.
     */
    user: z.string().optional(),
    workDir: z.string().optional(),
    /** The PATH jobs see, captured by `bay runners setup`. */
    path: z.string().optional(),
    /**
     * Whether every job of this machine, AI and CI, may use its Docker
     * (#Q6702). Whoever may can become root there, so it is off by default.
     */
    docker: z.boolean().default(false),
    /** A GitHub Enterprise host for Copilot (data residency). */
    copilotHost: z.string().nullable().default(null),
    fetchTtlSeconds: z.number().int().min(0).default(300),
    concurrency: z
      .object({
        write: z.number().int().min(0).default(1),
        read: z.number().int().min(0).default(8),
        chat: z.number().int().min(0).default(4),
      })
      .loose()
      .prefault({}),
    idleTimeout: duration.default("30m"),
    /**
     * How long a kept `job-*` write worktree or idle `chat-*` read workspace
     * stays on disk before Bay's periodic garbage collector removes it
     * (#Q5425).
     */
    workspaceTtl: duration.default("7d"),
    /**
     * The most memory one agent job may use (#Q5210), its processes
     * together: a share of the host's memory (`50%`), a size (`16G`, `512M`)
     * or `off`. A job past it is killed alone by the kernel and fails
     * saying so. Applies on Linux when Bay's cgroup is delegated to it
     * (`Delegate=yes`, which `bay install` writes).
     */
    memoryMax: z
      .string()
      .regex(
        MEMORY_MAX_PATTERN,
        "a share of the host's memory (50%), a size (16G, 512M) or off",
      )
      .refine(
        (value) =>
          (memoryMaxBytes(value) ?? MEMORY_MAX_FLOOR) >= MEMORY_MAX_FLOOR,
        "a job needs at least 64M",
      )
      .default("50%"),
  })
  .loose();

/**
 * Which versions a machine's Bay follows: `stable`, the releases, or
 * `latest`, the build every verified push to Bay's main branch publishes.
 */
export const upgradeChannelSchema = z.enum(["stable", "latest"]);

export type UpgradeChannel = Infer<typeof upgradeChannelSchema>;

/**
 * How this machine's Bay is upgraded (#Q6578): by itself, unless `auto` is
 * false, to the newest version of its channel.
 */
export const upgradeConfigSchema = z
  .object({
    auto: z.boolean().default(true),
    channel: upgradeChannelSchema.default("stable"),
  })
  .loose();

/**
 * The `upgrade` part of a machine's inventory: what applies there now. A Bay
 * that does not run from its install folder reports `auto` as false, whatever
 * its configuration says.
 */
export const machineUpgradePolicySchema = z.object({
  auto: z.boolean(),
  channel: upgradeChannelSchema,
});

/**
 * The configuration Lore holds and pushes: every section but the machine's
 * own `lore` one.
 */
export const machineConfigSchema = z
  .object({
    metrics: metricsConfigSchema.prefault({}),
    apps: appsConfigSchema.prefault({}),
    runners: runnersConfigSchema.prefault({}),
    upgrade: upgradeConfigSchema.prefault({}),
  })
  .loose();

export type MachineConfig = Infer<typeof machineConfigSchema>;
