import { type Infer, z } from "alepha";

/**
 * One container serving an app: its index from 1, its loopback port, its name.
 * Every nested schema uses `.loose()` so fields written by a newer Bay survive
 * a rollback (`StateStore.load()` wipes `state.json` on any parse failure).
 */
export const replicaRecordSchema = z
  .object({
    index: z.number(),
    port: z.number(),
    container: z.string(),
  })
  .loose();

export const backupDatabaseRecordSchema = z
  .object({
    path: z.string(),
    rawBytes: z.number(),
    integrity: z.string(),
    tables: z.number(),
    topTables: z
      .array(
        z
          .object({
            table: z.string(),
            rows: z.number(),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();

export const backupRecordSchema = z
  .object({
    at: z.string(),
    key: z.string(),
    trigger: z.string(),
    tag: z.string().optional(),
    release: z.string().optional(),
    rawBytes: z.number(),
    storedBytes: z.number(),
    durationMs: z.number(),
    databases: z.array(backupDatabaseRecordSchema).default([]),
    anomalies: z.array(z.string()).optional(),
  })
  .loose();

export const appBackupStateSchema = z
  .object({
    last: backupRecordSchema.optional(),
    failure: z
      .object({
        at: z.string(),
        stage: z.string(),
        error: z.string(),
        consecutive: z.number(),
      })
      .loose()
      .optional(),
    restorePending: z
      .object({
        since: z.string(),
        reason: z.string(),
      })
      .loose()
      .optional(),
    lastRestore: z
      .object({
        at: z.string(),
        key: z.string(),
        trigger: z.string(),
        reason: z.string().optional(),
        preRestoreKey: z.string().optional(),
        appSecret: z.string().optional(),
      })
      .loose()
      .optional(),
    lastVerify: z
      .object({
        at: z.string(),
        key: z.string(),
        ok: z.boolean(),
        error: z.string().optional(),
        durationMs: z.number().optional(),
        counts: z
          .object({
            tables: z.number(),
            foreignKeys: z.number().optional(),
            indexes: z.number().optional(),
            sequences: z.number().optional(),
          })
          .loose()
          .optional(),
      })
      .loose()
      .optional(),
    catalog: z
      .object({
        listedAt: z.string(),
        count: z.number(),
        totalBytes: z.number(),
        oldestAt: z.string().optional(),
        newestAt: z.string().optional(),
      })
      .loose()
      .optional(),
    declared: z.record(z.string(), z.any()).optional(),
    operator: z.record(z.string(), z.any()).optional(),
    adopted: z.boolean().optional(),
  })
  .loose();

export const appRecordSchema = z
  .object({
    name: z.string(),
    env: z.string(),
    domains: z.array(z.string()).default([]),
    release: z.string(),
    port: z.number(),
    hostPort: z.number().optional(),
    /** Optional so legacy pre-replica records remain valid for `migrateReplicas`. */
    replicas: z.array(replicaRecordSchema).optional(),
    replicaCount: z.number().optional(),
    slot: z.enum(["blue", "green"]).optional(),
    runtime: z.enum(["node", "bun", "static", "image"]),
    runtimeVersion: z.string().optional(),
    entry: z.string().optional(),
    static: z.boolean(),
    image: z.string().optional(),
    /** Images an image app was deployed on and the host still holds, newest first. */
    images: z.array(z.string()).optional(),
    containerPort: z.number().optional(),
    /** Persistent Docker named volumes mounted into an image app across replicas. */
    volumes: z
      .array(
        z.object({
          name: z.string(),
          target: z.string(),
          readOnly: z.boolean().optional(),
        }),
      )
      .optional(),
    healthCheck: z.string().optional(),
    stopped: z.boolean().optional(),
    memoryBytes: z.number().optional(),
    pidsLimit: z.number().optional(),
    relaxed: z.array(z.string()).optional(),
    uid: z.number().optional(),
    healthPath: z.string().optional(),
    secretSource: z.string().optional(),
    databasePath: z.string().optional(),
    crons: z.number().optional(),
    deployedAt: z.string().optional(),
    lastRequestAt: z.string().optional(),
    storageBackend: z.literal("s3").optional(),
    backup: appBackupStateSchema.optional(),
    stack: z.string().optional(),
    service: z.string().optional(),
    serviceKind: z.enum(["app", "service"]).optional(),
    stackApp: z.string().optional(),
    stackReplicas: z.number().optional(),
    runtimeImage: z.string().optional(),
    stackBackup: z.record(z.string(), z.any()).optional(),
  })
  .loose();

export const stackRevisionSchema = z
  .object({
    number: z.number(),
    sha256: z.string().optional(),
    digests: z.record(z.string(), z.string()).default({}),
    appliedAt: z.string().optional(),
  })
  .loose();

export const stackEnvRecordSchema = z
  .object({
    stack: z.string(),
    env: z.string(),
    baseDomain: z.string().optional(),
    revision: z.number().default(0),
    revisions: z.array(stackRevisionSchema).default([]),
    routes: z
      .array(
        z
          .object({
            service: z.string(),
            domain: z.string(),
          })
          .loose(),
      )
      .default([]),
    hostPorts: z.record(z.string(), z.number()).default({}),
    tcp: z.record(z.string(), z.number()).default({}),
    tcpTls: z.array(z.number()).default([]),
    volumes: z.record(z.string(), z.array(z.string())).default({}),
    stopped: z.boolean().optional(),
    backups: z
      .record(
        z.string(),
        z
          .object({
            at: z.string(),
            key: z.string(),
            bytes: z.number(),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();

export const ingressCertExpirySchema = z
  .object({
    domain: z.string(),
    issuer: z.string(),
    notAfter: z.string(),
  })
  .loose();

/**
 * Last reported ingress state. All fields are optional so fresh/pre-reconcile
 * `{}` states parse cleanly.
 */
export const ingressReportSchema = z
  .object({
    mode: z.enum(["cloudflare", "caddy", "none"]).optional(),
    ok: z.boolean().optional(),
    error: z.string().optional(),
    at: z.string().optional(),
    replicas: z
      .array(
        z
          .object({
            key: z.string(),
            ready: z.boolean(),
            connections: z.number(),
          })
          .loose(),
      )
      .optional(),
    certs: z.array(ingressCertExpirySchema).optional(),
    domains: z.number().optional(),
  })
  .loose();

/**
 * Last probed runner state. All fields are optional so fresh/pre-probe `{}`
 * states parse cleanly.
 */
export const runnersStateSchema = z
  .object({
    user: z.string().optional(),
    tools: z.array(z.any()).optional(),
    probedAt: z.string().optional(),
  })
  .loose();

/**
 * `state.json`: what this machine is, as opposed to what it is meant to do.
 * Written by the daemon only; `bay get` never edits it.
 */
export const stateSchema = z
  .object({
    /** This machine's id in Lore, a UUID given at enrolment. */
    machineId: z.uuid().optional(),
    version: z.string().optional(),
    startedAt: z.string().optional(),
    lore: z
      .object({
        connected: z.boolean().default(false),
        lastConnectedAt: z.string().optional(),
        lastConfigSyncAt: z.string().optional(),
        /** The revision of Lore's config this machine last applied. */
        configRevision: z.integer().min(0).default(0),
        /**
         * That config as applied, secrets as digests: what a later push is
         * compared with, to tell a key set here from one Lore changed.
         */
        config: z.record(z.string(), z.any()).optional(),
      })
      .loose()
      .prefault({}),
    /**
     * The upgrade under way, written before the handoff starts: the Bay that
     * comes up at `to` acknowledges Lore's command, one that comes up at
     * any other version reports the upgrade failed.
     */
    upgrade: z
      .object({
        from: z.string(),
        to: z.string(),
        at: z.string(),
        commandId: z.string().optional(),
        /** What this Bay leaves by: a handoff, or a restart (launchd). */
        step: z.enum(["handoff", "restart"]).optional(),
      })
      .loose()
      .optional(),
    /** What an automatic upgrade has to remember (`UpgradeMemory`). */
    autoUpgrade: z
      .object({
        /** The version this machine last ran, to notice a rollback. */
        ran: z.string().optional(),
        /** The one version not installed again unless somebody asks. */
        skipped: z
          .object({
            version: z.string(),
            reason: z.enum(["failed", "rolled-back"]),
          })
          .loose()
          .optional(),
        /** Installs of one version that failed in a row. */
        installFailures: z
          .object({ version: z.string(), count: z.number() })
          .loose()
          .optional(),
        /** When the registry was last read, by a Bay with no Lore link. */
        checkedAt: z.string().optional(),
      })
      .loose()
      .prefault({}),
    /**
     * A restart Lore asked for (#Q5284), written before the supervisor is
     * told: the Bay that comes up in another process acknowledges Lore's
     * command.
     */
    restart: z
      .object({
        commandId: z.string(),
        at: z.string(),
        pid: z.number(),
      })
      .loose()
      .optional(),
    metrics: z
      .object({
        /** The last state seen of each watched unit, by name. */
        units: z.record(z.string(), z.string()).default({}),
        /** When the last inventory was sent. */
        inventoryAt: z.string().optional(),
      })
      .loose()
      .prefault({}),
    apps: z.record(z.string(), appRecordSchema).default({}),
    /** Runtime image tag to the digest `bay runtimes pull` last resolved. */
    runtimes: z
      .object({ locks: z.record(z.string(), z.string()).default({}) })
      .loose()
      .prefault({}),
    stacks: z.record(z.string(), stackEnvRecordSchema).default({}),
    ingress: ingressReportSchema.prefault({}),
    runners: runnersStateSchema.prefault({}),
    hostBackup: z
      .object({
        last: z
          .object({
            at: z.string(),
            key: z.string(),
            trigger: z.string(),
            bytes: z.number(),
            storedBytes: z.number(),
            files: z.number(),
          })
          .loose()
          .optional(),
        failure: z
          .object({
            at: z.string(),
            error: z.string(),
            consecutive: z.number(),
          })
          .loose()
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

export type BayState = Infer<typeof stateSchema>;
export type StateReplicaRecord = Infer<typeof replicaRecordSchema>;
export type StateBackupRecord = Infer<typeof backupRecordSchema>;
export type StateAppBackupState = Infer<typeof appBackupStateSchema>;
export type StateAppRecord = Infer<typeof appRecordSchema>;
export type StateStackEnvRecord = Infer<typeof stackEnvRecordSchema>;
export type StateIngressReport = Infer<typeof ingressReportSchema>;
export type StateRunnersState = Infer<typeof runnersStateSchema>;
