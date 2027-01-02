import { type Infer, z } from "alepha";

import { appBackupStateSchema } from "./stateSchema.ts";

// ------------------------------------------------------------------- common

const emptyRequest = z.union([z.undefined(), z.object({}).loose()]).optional();
const okResponse = z.object({ ok: z.boolean() });
const appKeyBody = z.object({
  key: z.string().min(1, "name the app: name/env"),
});
const stackKeyBody = z.object({
  key: z.string().min(1, "a stack environment is named <stack>/<env>"),
});

// --------------------------------------------------------------------- core

export const statusResponseSchema = z.object({
  version: z.string(),
  bun: z.string(),
  pid: z.number(),
  mode: z.enum(["system", "user"]).optional(),
  startedAt: z.string().optional(),
  machineId: z.string().optional(),
  lore: z.object({
    connected: z.boolean(),
    lastConnectedAt: z.string().optional(),
    lastConfigSyncAt: z.string().optional(),
    configRevision: z.number(),
    config: z.record(z.string(), z.any()).optional(),
  }),
});

// ------------------------------------------------------------------ upgrade

export const upgradeRequestSchema = z.object({
  version: z.string().min(1, "version is required"),
});

export const upgradeResponseSchema = z.object({
  outcome: z.enum(["current", "handed-over", "restarting"]),
  /** What did not go as it should in an upgrade that went through. */
  warning: z.string().optional(),
});

export const handoffReadyRequestSchema = z.object({
  pid: z.number().int().positive(),
});

// ------------------------------------------------------------------ runners

export const jobWorkspaceSchema = z.object({
  project: z.string(),
  name: z.string(),
  kind: z.enum(["workspace", "mirror", "tree", "kept", "worktree"]),
  modified: z.string(),
});

export const runnersWorkspacesResponseSchema = z.object({
  workspaces: z.array(jobWorkspaceSchema),
});

export const runnersWorkspaceRemoveRequestSchema = z.object({
  project: z.string().min(1, "project is required"),
  workspace: z.string().optional(),
});

export const runnersWorkspaceRemoveResponseSchema = z.object({
  removed: z.number(),
});

// --------------------------------------------------------------------- apps

export const appStatusReplicaSchema = z.object({
  index: z.number(),
  port: z.number(),
  state: z.string(),
  healthy: z.boolean(),
  restarts: z.number(),
});

export const appStatusRowSchema = z.object({
  key: z.string(),
  name: z.string(),
  env: z.string(),
  stack: z.string().optional(),
  service: z.string().optional(),
  serviceKind: z.enum(["app", "service"]).optional(),
  stackApp: z.string().optional(),
  stackReplicas: z.number().optional(),
  domains: z.array(z.string()),
  release: z.string(),
  runtime: z.enum(["node", "bun", "static", "image"]),
  image: z.string().optional(),
  volumes: z
    .array(
      z.object({
        name: z.string(),
        target: z.string(),
        readOnly: z.boolean().optional(),
      }),
    )
    .optional(),
  state: z.string(),
  port: z.number(),
  replicaCount: z.number().optional(),
  replicas: z.array(appStatusReplicaSchema),
  memoryBytes: z.number().optional(),
  pidsLimit: z.number().optional(),
  relaxed: z.array(z.string()),
  deployedAt: z.string().optional(),
  lastRequestAt: z.string().optional(),
});

export const appsListResponseSchema = z.object({
  apps: z.array(appStatusRowSchema),
});

export const imageDeployRequestSchema = z.object({
  image: z.string().min(1),
  name: z.string().min(1),
  env: z.string().min(1),
  port: z.number().int().optional(),
  healthPath: z.string().optional(),
  volumes: z
    .array(
      z.union([
        z.string(),
        z.object({
          name: z.string(),
          target: z.string(),
          readOnly: z.boolean().optional(),
        }),
      ]),
    )
    .optional(),
  domains: z.array(z.string()).optional(),
  secretsText: z.string().optional(),
  replicas: z.number().int().min(1).max(32).optional(),
});

export const archiveDeployRequestSchema = z.object({
  artifact: z.string().min(1),
  env: z.string().min(1),
  name: z.string().optional(),
  domains: z.array(z.string()).optional(),
  slice: z.string().optional(),
  secretsText: z.string().optional(),
  backupPolicy: z.record(z.string(), z.any()).optional(),
  replicas: z.number().int().min(1).max(32).optional(),
});

/** Polymorphic request: container image deploy vs packed archive deploy. */
export const appDeployRequestSchema = z.union([
  imageDeployRequestSchema,
  archiveDeployRequestSchema,
]);

export const imageDeployResponseSchema = z.object({
  key: z.string(),
  release: z.string(),
  url: z.string().optional(),
  image: z.string().optional(),
  healthCheck: z.string().optional(),
});

export const archiveDeployResponseSchema = z.object({
  key: z.string(),
  replicas: z.number(),
  release: z.string(),
  previous: z.string().optional(),
  url: z.string().optional(),
  image: z.string().optional(),
  warning: z.string().optional(),
  secretSource: z.string().optional(),
  pruned: z.array(z.string()),
  preDeployBackup: z.string().optional(),
  database: z.record(z.string(), z.any()).optional(),
});

/** Polymorphic response for `POST /v1/apps/deploy` (image vs archive). */
export const appDeployResponseSchema = z.union([
  archiveDeployResponseSchema,
  imageDeployResponseSchema,
]);

export const appLogsRequestSchema = appKeyBody.extend({
  lines: z.number().int().min(1).max(5000).optional(),
  replica: z.union([z.literal("all"), z.number().int().min(1)]).optional(),
});

export const appLogsResponseSchema = z.object({
  lines: z.array(
    z.object({
      stream: z.enum(["stdout", "stderr"]),
      text: z.string(),
      at: z.string().optional(),
      replica: z.number().optional(),
    }),
  ),
});

export const appScaleRequestSchema = appKeyBody.extend({
  replicas: z.number().int(),
});

export const appScaleResponseSchema = z.object({
  key: z.string(),
  from: z.number(),
  to: z.number(),
  applied: z.boolean(),
});

export const appEnvResponseSchema = z.object({
  values: z.record(z.string(), z.string()),
  owned: z.array(z.string()),
});

export const appEnvSetRequestSchema = appKeyBody.extend({
  set: z.record(z.string(), z.string()).optional(),
  unset: z.array(z.string()).optional(),
});

export const appEnvSetResponseSchema = z.object({
  changed: z.array(z.string()),
});

export const appSecretReplaceRequestSchema = appKeyBody.extend({
  value: z.string().optional(),
});

export const appHardenRequestSchema = appKeyBody.extend({
  memory: z.string().optional(),
  pids: z.string().optional(),
  relax: z.array(z.string()).optional(),
  enforce: z.array(z.string()).optional(),
});

export const appHardenResponseSchema = z.object({
  memoryBytes: z.number().optional(),
  pidsLimit: z.number().optional(),
  relaxed: z.array(z.string()),
});

export const runtimesListResponseSchema = z.object({
  runtimes: z.array(
    z.object({
      runtime: z.string(),
      major: z.string(),
      tag: z.string(),
      ref: z.string(),
      locked: z.boolean(),
    }),
  ),
});

export const runtimesPullResponseSchema = z.object({
  pulled: z.array(
    z.object({
      tag: z.string(),
      ref: z.string(),
    }),
  ),
});

// ------------------------------------------------------------------ backups

export const targetHealthSchema = z.object({
  status: z.enum(["unknown", "ok", "degraded", "down", "unconfigured"]),
  label: z.string().optional(),
  since: z.string().optional(),
  lastProbeAt: z.string().optional(),
  lastError: z.string().optional(),
  failures: z.number(),
});

export const appBackupRequestSchema = appKeyBody.extend({
  tag: z.string().optional(),
});

export const appBackupResponseSchema = z.object({
  key: z.string(),
  files: z.array(z.string()),
  rawBytes: z.number(),
  storedBytes: z.number(),
  tables: z.number(),
  manifest: z.record(z.string(), z.any()),
  pruned: z.array(z.string()),
  pruneSuspended: z.string().optional(),
});

export const appBackupStatusResponseSchema = appBackupStateSchema.extend({
  app: z.string(),
  target: targetHealthSchema,
  policy: z.string(),
  effective: z.record(z.string(), z.any()),
  notBackedUp: z.array(z.string()),
});

export const appBackupListResponseSchema = z.array(
  z.object({
    key: z.string(),
    at: z.string(),
    storedBytes: z.number(),
    files: z.number(),
    tag: z.string().optional(),
  }),
);

export const appBackupPlanResponseSchema = z.object({
  policy: z.string(),
  prunes: z.boolean(),
  backups: z.array(
    z.object({
      key: z.string(),
      at: z.string(),
      keep: z.boolean(),
      reasons: z.array(z.string()),
      incomplete: z.boolean().optional(),
    }),
  ),
});

export const appBackupVerifyResponseSchema = z.object({
  key: z.string(),
  ok: z.boolean(),
});

export const appBackupPolicyRequestSchema = appKeyBody.extend({
  policy: z.any(),
});

export const appBackupPolicyResponseSchema = z.string();

export const appRestoreDismissRequestSchema = appKeyBody.extend({
  dismiss: z.literal(true),
  dryRun: z.boolean().optional(),
  at: z.string().optional(),
  backup: z.string().optional(),
  withKey: z.boolean().optional(),
  reason: z.string().optional(),
});

export const appRestoreRunRequestSchema = appKeyBody.extend({
  dismiss: z.literal(false).optional(),
  dryRun: z.boolean().optional(),
  at: z.string().optional(),
  backup: z.string().optional(),
  withKey: z.boolean().optional(),
  reason: z.string().optional(),
});

/** Polymorphic request for `POST /v1/apps/restore` (dismiss vs dryRun vs restore). */
export const appRestoreRequestSchema = z.union([
  appRestoreDismissRequestSchema,
  appRestoreRunRequestSchema,
]);

export const appRestoreDismissResponseSchema = z.object({
  dismissed: z.boolean(),
});

export const appRestoreDryRunResponseSchema = z.object({
  dryRun: z.literal(true),
  key: z.string(),
  createdAt: z.string(),
  files: z.array(
    z.object({
      path: z.string(),
      integrity: z.string(),
      tables: z.number(),
    }),
  ),
  appSecret: z.enum(["carried", "absent", "missing"]),
  from: z.string().optional(),
});

export const appRestoreAppliedResponseSchema = z.object({
  dryRun: z.literal(false).optional(),
  key: z.string(),
  createdAt: z.string(),
  files: z.array(z.string()),
  untouched: z.array(z.string()),
  preRestoreKey: z.string().optional(),
  appSecret: z.string(),
  note: z.string().optional(),
  warning: z.string().optional(),
  notRestored: z.array(z.string()),
});

/** Polymorphic response for `POST /v1/apps/restore` (dismiss vs dryRun vs restore). */
export const appRestoreResponseSchema = z.union([
  appRestoreDismissResponseSchema,
  appRestoreDryRunResponseSchema,
  appRestoreAppliedResponseSchema,
]);

// ------------------------------------------------------------------ storage

export const appStorageMigrateRequestSchema = appKeyBody.extend({
  dryRun: z.boolean().optional(),
});

export const appStorageMigrateResponseSchema = z.union([
  z.object({
    dryRun: z.literal(true),
    files: z.number(),
    bytes: z.number(),
    to: z.string(),
  }),
  z.object({
    dryRun: z.literal(false).optional(),
    files: z.number(),
    bytes: z.number(),
    copiedWhileStopped: z.number(),
    to: z.string(),
    kept: z.string(),
  }),
]);

// ------------------------------------------------------------------- stacks

export const stackStatusRowSchema = z.object({
  key: z.string(),
  revision: z.number(),
  stopped: z.boolean(),
  tcp: z.array(z.number()),
  services: z.array(
    z.object({
      service: z.string(),
      kind: z.string(),
      state: z.string(),
      domains: z.array(z.string()),
      replicas: z
        .array(
          z.object({
            index: z.number(),
            healthy: z.boolean(),
            restarts: z.number(),
          }),
        )
        .optional(),
      replicaCount: z.number().optional(),
    }),
  ),
});

export const stacksListResponseSchema = z.object({
  stacks: z.array(stackStatusRowSchema),
});

export const stackOutcomeSchema = z.object({
  stack: z.string(),
  env: z.string(),
  revision: z.number(),
  dryRun: z.boolean().optional(),
  plan: z.object({
    created: z.array(z.string()),
    changed: z.array(z.string()),
    removed: z.array(z.string()),
    fields: z.record(z.string(), z.array(z.string())),
  }),
  members: z.array(
    z.object({
      service: z.string(),
      kind: z.enum(["app", "service"]),
      domains: z.array(z.string()).optional(),
      port: z.number().optional(),
    }),
  ),
  pending: z.array(z.string()),
  warnings: z.array(z.string()),
  digests: z.record(z.string(), z.string()).optional(),
});

export const stackDeployRequestSchema = stackKeyBody.extend({
  bundle: z.string().optional(),
  revision: z.number().int().optional(),
  dryRun: z.boolean().optional(),
});

export const stackOutcomeResponseSchema = z.object({
  outcome: stackOutcomeSchema,
});

export const stackRollbackRequestSchema = stackKeyBody.extend({
  revision: z.number().int().optional(),
});

export const stackScaleRequestSchema = stackKeyBody.extend({
  service: z.string().min(1),
  replicas: z.number().int(),
});

export const stackDestroyRequestSchema = stackKeyBody.extend({
  purge: z.boolean().optional(),
});

export const stackDestroyResponseSchema = z.object({
  removed: z.array(z.string()),
});

export const stackLogsRequestSchema = stackKeyBody.extend({
  service: z.string().optional(),
  lines: z.number().int().optional(),
});

export const stackLogsResponseSchema = z.object({
  text: z.string(),
});

export const stackEnvRequestSchema = stackKeyBody.extend({
  set: z.record(z.string(), z.string()).optional(),
  unset: z.array(z.string()).optional(),
});

export const stackEnvResponseSchema = z.object({
  changed: z.array(z.string()),
  removed: z.array(z.string()),
  keys: z.array(z.string()),
});

export const stackRoutesRequestSchema = stackKeyBody.extend({
  routes: z
    .array(
      z.object({
        service: z.string(),
        domain: z.string(),
      }),
    )
    .optional(),
  baseDomain: z.string().optional(),
});

export const stackRoutesResponseSchema = z.object({
  routes: z.array(
    z.object({
      service: z.string(),
      domain: z.string(),
    }),
  ),
  baseDomain: z.string().optional(),
});

export const stackServiceRequestSchema = stackKeyBody.extend({
  service: z.string().min(1),
});

export const stackBackupRequestSchema = stackServiceRequestSchema.extend({
  tag: z.string().optional(),
});

export const stackBackupResponseSchema = z.object({
  backup: z.object({
    key: z.string(),
    bytes: z.number(),
    storedBytes: z.number(),
    pruned: z.number(),
    tag: z.string().optional(),
  }),
});

export const stackBackupPolicyRequestSchema = stackServiceRequestSchema.extend({
  policy: z.any(),
});

export const stackBackupPolicyResponseSchema = z.object({
  policy: z.string(),
});

export const stackBackupVerifyRequestSchema = stackServiceRequestSchema.extend({
  backup: z.string().optional(),
});

export const stackVerifyCountsSchema = z.object({
  tables: z.number(),
  foreignKeys: z.number().optional(),
  indexes: z.number().optional(),
  sequences: z.number().optional(),
});

export const stackBackupVerifyResponseSchema = z.object({
  verify: z.object({
    key: z.string(),
    ok: z.boolean(),
    durationMs: z.number(),
    counts: stackVerifyCountsSchema.optional(),
  }),
});

export const stackBackupsRequestSchema = stackServiceRequestSchema.extend({
  plan: z.boolean().optional(),
});

export const stackBackupsResponseSchema = z
  .object({
    plan: z
      .object({
        policy: z.string(),
        prunes: z.boolean(),
        backups: z.array(
          z.object({
            key: z.string(),
            at: z.string(),
            tag: z.string().optional(),
            keep: z.boolean(),
            reasons: z.array(z.string()),
          }),
        ),
      })
      .optional(),
    policy: z.string().optional(),
    lastVerify: z
      .object({
        at: z.string(),
        key: z.string(),
        ok: z.boolean(),
        error: z.string().optional(),
        durationMs: z.number().optional(),
        counts: stackVerifyCountsSchema.optional(),
      })
      .optional(),
    backups: z
      .array(
        z.object({
          key: z.string(),
          at: z.string(),
          storedBytes: z.number(),
          tag: z.string().optional(),
        }),
      )
      .optional(),
  })
  .loose();

export const stackRestoreRequestSchema = stackKeyBody.extend({
  service: z.string().min(1),
  backup: z.string().optional(),
});

export const stackRestoreResponseSchema = z.object({
  restored: z.object({
    key: z.string(),
    bytes: z.number(),
  }),
});

export const hostBackupRequestSchema = z
  .object({
    now: z.boolean().optional(),
  })
  .loose();

export const hostBackupResponseSchema = z
  .object({
    backup: z.record(z.string(), z.any()).optional(),
    status: z.record(z.string(), z.any()).optional(),
  })
  .loose();

export const hostBackupsResponseSchema = z.object({
  backups: z.array(
    z.object({
      key: z.string(),
      at: z.string(),
      storedBytes: z.number(),
    }),
  ),
});

// ----------------------------------------------------------------- registry

/**
 * Shared contract registry for all 44 Bay control-socket JSON RPC routes:
 * CoreParts (3), Upgrader (1), Handoff (1), Runners (2), Apps/Runtimes (15),
 * Backups (8), StorageMigrator (1), StackCommands (13).
 */
export const CONTROL_ROUTES = {
  // CoreParts (3)
  "GET /v1/status": {
    request: emptyRequest,
    response: statusResponseSchema,
  },
  "POST /v1/reload": {
    request: emptyRequest,
    response: okResponse,
  },
  "POST /v1/stop": {
    request: emptyRequest,
    response: okResponse,
  },

  // Upgrader (1) & Handoff (1)
  "POST /v1/upgrade": {
    request: upgradeRequestSchema,
    response: upgradeResponseSchema,
  },
  "POST /v1/handoff/ready": {
    request: handoffReadyRequestSchema,
    response: okResponse,
  },

  // Runners (2)
  "GET /v1/runners/workspaces": {
    request: emptyRequest,
    response: runnersWorkspacesResponseSchema,
  },
  "POST /v1/runners/workspaces/remove": {
    request: runnersWorkspaceRemoveRequestSchema,
    response: runnersWorkspaceRemoveResponseSchema,
  },

  // Apps & Runtimes (15)
  "GET /v1/apps": {
    request: emptyRequest,
    response: appsListResponseSchema,
  },
  "POST /v1/apps/status": {
    request: appKeyBody,
    response: appsListResponseSchema,
  },
  "POST /v1/apps/deploy": {
    request: appDeployRequestSchema,
    response: appDeployResponseSchema,
  },
  "POST /v1/apps/start": {
    request: appKeyBody,
    response: okResponse,
  },
  "POST /v1/apps/stop": {
    request: appKeyBody,
    response: okResponse,
  },
  "POST /v1/apps/restart": {
    request: appKeyBody,
    response: okResponse,
  },
  "POST /v1/apps/remove": {
    request: appKeyBody,
    response: okResponse,
  },
  "POST /v1/apps/logs": {
    request: appLogsRequestSchema,
    response: appLogsResponseSchema,
  },
  "POST /v1/apps/scale": {
    request: appScaleRequestSchema,
    response: appScaleResponseSchema,
  },
  "POST /v1/apps/env": {
    request: appKeyBody,
    response: appEnvResponseSchema,
  },
  "POST /v1/apps/env/set": {
    request: appEnvSetRequestSchema,
    response: appEnvSetResponseSchema,
  },
  "POST /v1/apps/secret/replace": {
    request: appSecretReplaceRequestSchema,
    response: okResponse,
  },
  "POST /v1/apps/harden": {
    request: appHardenRequestSchema,
    response: appHardenResponseSchema,
  },
  "GET /v1/runtimes": {
    request: emptyRequest,
    response: runtimesListResponseSchema,
  },
  "POST /v1/runtimes/pull": {
    request: emptyRequest,
    response: runtimesPullResponseSchema,
  },

  // Backups (8)
  "POST /v1/apps/backup": {
    request: appBackupRequestSchema,
    response: appBackupResponseSchema,
  },
  "POST /v1/apps/backup/status": {
    request: appKeyBody,
    response: appBackupStatusResponseSchema,
  },
  "POST /v1/apps/backup/list": {
    request: appKeyBody,
    response: appBackupListResponseSchema,
  },
  "POST /v1/apps/backup/plan": {
    request: appKeyBody,
    response: appBackupPlanResponseSchema,
  },
  "POST /v1/apps/backup/verify": {
    request: appKeyBody,
    response: appBackupVerifyResponseSchema,
  },
  "POST /v1/apps/backup/policy": {
    request: appBackupPolicyRequestSchema,
    response: appBackupPolicyResponseSchema,
  },
  "POST /v1/apps/restore": {
    request: appRestoreRequestSchema,
    response: appRestoreResponseSchema,
  },
  "GET /v1/backups/target": {
    request: emptyRequest,
    response: targetHealthSchema,
  },

  // StorageMigrator (1)
  "POST /v1/apps/storage/migrate": {
    request: appStorageMigrateRequestSchema,
    response: appStorageMigrateResponseSchema,
  },

  // StackCommands (13)
  "GET /v1/stacks": {
    request: emptyRequest,
    response: stacksListResponseSchema,
  },
  "POST /v1/stacks/deploy": {
    request: stackDeployRequestSchema,
    response: stackOutcomeResponseSchema,
  },
  "POST /v1/stacks/rollback": {
    request: stackRollbackRequestSchema,
    response: stackOutcomeResponseSchema,
  },
  "POST /v1/stacks/start": {
    request: stackKeyBody,
    response: okResponse,
  },
  "POST /v1/stacks/stop": {
    request: stackKeyBody,
    response: okResponse,
  },
  "POST /v1/stacks/scale": {
    request: stackScaleRequestSchema,
    response: appScaleResponseSchema,
  },
  "POST /v1/stacks/destroy": {
    request: stackDestroyRequestSchema,
    response: stackDestroyResponseSchema,
  },
  "POST /v1/stacks/logs": {
    request: stackLogsRequestSchema,
    response: stackLogsResponseSchema,
  },
  "POST /v1/stacks/env": {
    request: stackEnvRequestSchema,
    response: stackEnvResponseSchema,
  },
  "POST /v1/stacks/routes": {
    request: stackRoutesRequestSchema,
    response: stackRoutesResponseSchema,
  },
  "POST /v1/stacks/backup": {
    request: stackBackupRequestSchema,
    response: stackBackupResponseSchema,
  },
  "POST /v1/stacks/backup/policy": {
    request: stackBackupPolicyRequestSchema,
    response: stackBackupPolicyResponseSchema,
  },
  "POST /v1/stacks/backup/verify": {
    request: stackBackupVerifyRequestSchema,
    response: stackBackupVerifyResponseSchema,
  },
  "POST /v1/stacks/backups": {
    request: stackBackupsRequestSchema,
    response: stackBackupsResponseSchema,
  },
  "POST /v1/stacks/restore": {
    request: stackRestoreRequestSchema,
    response: stackRestoreResponseSchema,
  },

  // HostBackups (2)
  "POST /v1/host/backup": {
    request: hostBackupRequestSchema,
    response: hostBackupResponseSchema,
  },
  "POST /v1/host/backups": {
    request: emptyRequest,
    response: hostBackupsResponseSchema,
  },
} as const;

export type ControlRouteKey = keyof typeof CONTROL_ROUTES;

export type ControlMethod = "GET" | "POST" | "PUT" | "DELETE";

export type ControlPathFor<M extends ControlMethod> = {
  [K in ControlRouteKey]: K extends `${M} ${infer P}` ? P : never;
}[ControlRouteKey];

export type ControlRequest<K extends ControlRouteKey> = Infer<
  (typeof CONTROL_ROUTES)[K]["request"]
>;

export type ControlResponse<K extends ControlRouteKey> = Infer<
  (typeof CONTROL_ROUTES)[K]["response"]
>;

export type AppStatusRow = Infer<typeof appStatusRowSchema>;
export type StackStatusRow = Infer<typeof stackStatusRowSchema>;
export type StackDeployOutcome = Infer<typeof stackOutcomeSchema>;
