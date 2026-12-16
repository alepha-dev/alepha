import { type Infer, z } from "alepha";

/**
 * How a machine takes public traffic (#Q4952): Cloudflare Tunnel through an
 * Account, a managed Caddy on :80/:443, or nothing public at all.
 */
export const machineIngressModeSchema = z.enum(["cloudflare", "caddy", "none"]);

export type MachineIngressMode = Infer<typeof machineIngressModeSchema>;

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
  ingress: machineIngressModeSchema.optional(),
  /** The Account a `cloudflare` ingress runs through (#E206). */
  ingressAccountId: z.uuid().optional(),
  /** The Bay version this Lore installs, when it knows one. */
  targetVersion: z.string().optional(),
  /** Whether the machine runs an older Bay than {@link targetVersion}. */
  upgradable: z.boolean(),
  configRevision: z.integer().optional(),
  configAckRevision: z.integer().optional(),
  configError: z.string().optional(),
  /** What the caller may do with it, so a page offers only that. */
  can: z.object({
    update: z.boolean(),
    delete: z.boolean(),
    lend: z.boolean(),
  }),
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

/** One gauge over a bucket or a range: its lowest, mean and highest value. */
export const machineGaugeSpreadSchema = z.object({
  min: z.number(),
  avg: z.number(),
  max: z.number(),
});

export type MachineGaugeSpread = Infer<typeof machineGaugeSpreadSchema>;

/**
 * A machine's gauges over a range, in buckets (#Q5212): one point per
 * bucket, each gauge's spread in it, and each gauge's spread over the whole
 * range, beside the last frame the machine sent.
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
  last: z
    .object({ at: z.string(), gauges: z.record(z.string(), z.number()) })
    .optional(),
});

export type MachineMetricsResource = Infer<typeof machineMetricsSchema>;

/** The answer to "upgrade every machine": who was sent it, who was not. */
export const machineUpgradeAllSchema = z.object({
  queued: z.array(z.object({ slug: z.string(), version: z.string() })),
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
