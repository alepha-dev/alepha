import { type Infer, z } from "alepha";

import { upgradeChannelSchema } from "../../machine/schemas/machineConfigSchema.ts";
import { machineNewRunsSchema } from "./machineNewRunsSchema.ts";

/**
 * How a machine takes public traffic (#Q4952): Cloudflare Tunnel through an
 * Account, a managed Caddy on :80/:443, or nothing public at all.
 */
export const machineIngressModeSchema = z.enum(["cloudflare", "caddy", "none"]);

export type MachineIngressMode = Infer<typeof machineIngressModeSchema>;

/** One `bay doctor` check at warn or fail, as Bay reports it (#Q5280). */
export const machineDoctorCheckSchema = z.object({
  check: z.string(),
  module: z.string(),
  level: z.enum(["warn", "fail"]),
  line: z.string(),
});

export type MachineDoctorCheck = Infer<typeof machineDoctorCheckSchema>;

export const machineLaneValues = ["write", "read", "chat"] as const;

const laneCounts = z.object({
  write: z.integer(),
  read: z.integer(),
  chat: z.integer(),
});

/**
 * What the Machines page reads of each machine (#Q5272): how strong, how
 * busy, who uses it. Built by the project list only.
 */
export const machineSummarySchema = z.object({
  /** From the inventory's host part, whatever the modules. */
  hardware: z
    .object({
      cpus: z.integer().optional(),
      cpuModel: z.string().optional(),
      memoryTotal: z.number().optional(),
    })
    .optional(),
  /**
   * The latest gauges, null without the metrics module or any reading.
   * `cpu` is a percent: `cpu.percent` where the machine reports it (Linux),
   * else `load.1 / cpu.count` as a percent (`cpuFrom: "load"`).
   */
  load: z
    .object({
      at: z.string(),
      cpu: z.number().optional(),
      cpuFrom: z.enum(["percent", "load"]).optional(),
      memory: z.number().optional(),
      disk: z.number().optional(),
    })
    .nullable(),
  /**
   * Lane widths from the inventory, running and queued from the job queue;
   * null on a machine that runs no jobs.
   */
  jobs: z
    .object({
      width: laneCounts,
      running: laneCounts,
      queued: z.integer(),
      lastMemoryKillAt: z.string().optional(),
      /**
       * `runners:memoryMax` as the machine's configuration gives it (`85%`,
       * `9.7 GB`), when set.
       */
      memoryMax: z.string().optional(),
    })
    .nullable(),
  /** The doctor part; `unknown` from a Bay that sends none. */
  health: z.object({
    state: z.enum(["healthy", "warn", "fail", "unknown"]),
    checks: z.array(machineDoctorCheckSchema),
  }),
  /**
   * The projects that can use it and the caller can read, home included,
   * and whether it is that project's effective default Agent host.
   */
  lends: z.array(
    z.object({
      id: z.integer(),
      slug: z.string(),
      title: z.string(),
      /** The project's icon file, for its avatar. */
      icon: z.string().optional(),
      home: z.boolean(),
      defaultAgentHost: z.boolean(),
    }),
  ),
  /**
   * Against the Bay this Lore installs: `custom` for a pre-release or build
   * suffix (`1.2.3-q5218`); absent when either is unknown.
   */
  version: z.enum(["current", "behind", "custom"]).optional(),
  /**
   * The host's name, as its inventory reports it (#Q5275).
   */
  hostname: z.string().optional(),
  /**
   * The agent CLIs its inventory found (#Q5275), by registry name.
   */
  agents: z.array(z.string()),
});

export type MachineSummary = Infer<typeof machineSummarySchema>;

/**
 * A machine as a member reads it: never its bearer, its enrolment token or
 * a sealed configuration secret.
 */
export const machineResourceSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  label: z.string().optional(),
  createdAt: z.string(),
  /** The project the machine belongs to, whose ranks manage it. */
  homeProjectId: z.integer(),
  homeProjectSlug: z.string().optional(),
  /** Whether this project is its home, rather than a borrower. */
  home: z.boolean(),
  /** The projects it is lent to, the home included. */
  projectIds: z.array(z.integer()),
  online: z.boolean(),
  /** Enrolled: its Bay traded the one-time token for its own bearer. */
  enrolled: z.boolean(),
  enrolmentExpiresAt: z.string().optional(),
  lastSeenAt: z.string().optional(),
  offlineSince: z.string().optional(),
  publicIp: z.string().optional(),
  version: z.string().optional(),
  platform: z.string().optional(),
  arch: z.string().optional(),
  modules: z.array(z.string()),
  /**
   * How much of the listed project's unnamed work the machine takes there
   * (#E274): `auto`, `spare` or `named`. Read by a project's list only.
   */
  newRuns: machineNewRunsSchema.optional(),
  /**
   * The project's default machine, the one a run naming none takes: set by
   * hand, else the oldest that runs jobs. Absent when it is not.
   */
  default: z.boolean().optional(),
  /**
   * The project's default CI machine, the one its pipelines try first
   * (#Q6644): set by hand, absent when it is not. With none set, a pipeline
   * falls back to `default`, then to the oldest that runs jobs.
   */
  defaultCi: z.boolean().optional(),
  ingress: machineIngressModeSchema.optional(),
  /** The Account a `cloudflare` ingress runs through (#E206). */
  ingressAccountId: z.uuid().optional(),
  /**
   * The Bay version this Lore installs on the machine, its channel's, when
   * it knows one.
   */
  targetVersion: z.string().optional(),
  /** Whether the machine runs an older Bay than {@link targetVersion}. */
  upgradable: z.boolean(),
  /**
   * Deferred Bay upgrade target version waiting for running write jobs to
   * finish (#Q5687).
   */
  pendingUpgradeVersion: z.string().optional(),
  /**
   * When the deferred upgrade was requested (#Q5687).
   */
  pendingUpgradeAt: z.string().optional(),
  /** The deferred upgrade is an automatic one: it waits for every job. */
  pendingUpgradeAuto: z.boolean().optional(),
  /**
   * Whether the machine's Bay upgrades itself, as it reports it (#E267);
   * left out by a Bay too old to say.
   */
  upgradeAuto: z.boolean().optional(),
  upgradeChannel: upgradeChannelSchema.optional(),
  /** The version not sent again automatically, and why. */
  upgradeSkipped: z
    .object({
      version: z.string(),
      reason: z.enum(["handoff", "restart", "install", "rolled-back"]),
      at: z.string(),
    })
    .optional(),
  configRevision: z.integer().optional(),
  configAckRevision: z.integer().optional(),
  configError: z.string().optional(),
  /**
   * Disk use, in percent, at which `machine.resource_high` is raised.
   */
  alertDiskPercent: z.integer().optional(),
  /**
   * Memory use, in percent, at which `machine.resource_high` is raised.
   */
  alertMemoryPercent: z.integer().optional(),
  /** What the caller may do with it, so a page offers only that. */
  can: z.object({
    update: z.boolean(),
    delete: z.boolean(),
    lend: z.boolean(),
  }),
  /** The project list's summary (#Q5272); absent elsewhere. */
  summary: machineSummarySchema.optional(),
});

export type MachineResource = Infer<typeof machineResourceSchema>;

/** A machine just created: its one-time enrolment token, shown this once. */
export const mintedMachineSchema = z.object({
  machine: machineResourceSchema,
  enrolmentToken: z.string(),
  enrolmentExpiresAt: z.string(),
});

export type MintedMachine = Infer<typeof mintedMachineSchema>;

/** One command a machine was sent, as its console lists them. */
export const machineCommandResourceSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  status: z.string(),
  createdAt: z.string(),
  sentAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  step: z.string().optional(),
});

export type MachineCommandResource = Infer<typeof machineCommandResourceSchema>;

/** What the console's tabs read: the machine and what it reported. */
export const machineDetailSchema = machineResourceSchema.extend({
  config: z.record(z.string(), z.any()).optional(),
  /** The configuration secrets Lore holds, by key, never their values. */
  configSecretKeys: z.array(z.string()),
  inventory: z.record(z.string(), z.any()).optional(),
  inventoryAt: z.string().optional(),
  /**
   * The machine's current reading, alone (#Q5310): one entry once it sent
   * a `stats` frame, none before. Its history is `getMachineMetrics`.
   */
  stats: z.array(
    z.object({ at: z.string(), gauges: z.record(z.string(), z.any()) }),
  ),
  events: z.array(
    z.object({
      at: z.string(),
      kind: z.string(),
      data: z.record(z.string(), z.any()).optional(),
    }),
  ),
  commands: z.array(machineCommandResourceSchema),
});

export type MachineDetail = Infer<typeof machineDetailSchema>;

/**
 * The ranges a machine's Metrics tab draws (#Q5212): the last hour, day,
 * seven days and thirty days.
 */
export const machineMetricsRangeSchema = z.enum(["1h", "24h", "7d", "30d"]);

export type MachineMetricsRange = Infer<typeof machineMetricsRangeSchema>;

/**
 * One gauge over a bucket or a range: its mean, lowest, and highest value
 * (#Q5311).
 */
export const machineGaugeSpreadSchema = z.object({
  min: z.number().optional(),
  avg: z.number(),
  max: z.number().optional(),
});

export type MachineGaugeSpread = Infer<typeof machineGaugeSpreadSchema>;

/**
 * A machine's gauges over a range, in buckets (#Q5212, #Q5310, #Q5311): one
 * point per bucket, each gauge's spread in it, and each gauge's spread over
 * the whole range, beside the machine's current reading.
 */
export const machineMetricsSchema = z.object({
  range: machineMetricsRangeSchema,
  from: z.string(),
  to: z.string(),
  bucketSeconds: z.integer(),
  points: z.array(
    z.object({
      at: z.string(),
      gauges: z.record(z.string(), machineGaugeSpreadSchema),
    }),
  ),
  summary: z.record(z.string(), machineGaugeSpreadSchema),
  estimated: z.boolean(),
  sampleInterval: z.number().optional(),
  last: z
    .object({ at: z.string(), gauges: z.record(z.string(), z.number()) })
    .optional(),
});

export type MachineMetricsResource = Infer<typeof machineMetricsSchema>;

/**
 * The answer to "upgrade every machine": who was sent it, who waits, who was not.
 */
export const machineUpgradeAllSchema = z.object({
  queued: z.array(z.object({ slug: z.string(), version: z.string() })),
  pending: z
    .array(z.object({ slug: z.string(), version: z.string() }))
    .default([]),
  cancelled: z
    .array(z.object({ slug: z.string(), version: z.string() }))
    .optional(),
  skipped: z.array(z.object({ slug: z.string(), reason: z.string() })),
});

export type MachineUpgradeAll = Infer<typeof machineUpgradeAllSchema>;

/** A machine's ingress, as `machine_ingress_get` and the Ingress tab read it. */
export const machineIngressSchema = z.object({
  mode: machineIngressModeSchema,
  accountId: z.uuid().optional(),
  /** The name of the account `accountId` names, while it exists. */
  accountName: z.string().optional(),
  replicas: z.integer().optional(),
  acmeEmail: z.string().optional(),
  httpPort: z.integer().optional(),
  httpsPort: z.integer().optional(),
  /** Whether the tunnel token is held (sealed); never the token. */
  tunnelTokenSet: z.boolean(),
  /** What the machine last reported of its ingress, when it did. */
  reported: z.record(z.string(), z.any()).optional(),
});

export type MachineIngress = Infer<typeof machineIngressSchema>;

export const machineIngressBodySchema = z.object({
  mode: machineIngressModeSchema,
  accountId: z.uuid().optional(),
  tunnelToken: z.string().min(1).max(4096).optional(),
  replicas: z.integer().min(1).max(4).optional(),
  acmeEmail: z.email().optional(),
  httpPort: z.integer().min(1).max(65535).optional(),
  httpsPort: z.integer().min(1).max(65535).optional(),
});

export type MachineIngressBody = Infer<typeof machineIngressBodySchema>;

/**
 * Some keys of a machine's configuration (#Q5283), by Bay's colon path
 * (`runners:concurrency:write`); `null` removes a key. `expectedRevision`,
 * when given, refuses the patch if the configuration moved since.
 */
export const machineConfigPatchSchema = z.object({
  set: z.record(z.string().max(200), z.any()),
  expectedRevision: z.integer().min(0).optional(),
});

export type MachineConfigPatch = Infer<typeof machineConfigPatchSchema>;
